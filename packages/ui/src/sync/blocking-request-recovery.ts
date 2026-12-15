import type { StoreApi } from "zustand"
import type { FormRequest, PermissionRequest } from "@/lib/opencode/model"
import { isVSCodeRuntime } from "@/lib/desktop"
import { ChildStoreManager, type DirectoryStore } from "./child-store"
import { readDirectoryFormSnapshot, watchDirectoryPermissionReplies } from "./directory-recovery-snapshots"
import { mergeNativeFormSnapshot, readNativeForms } from "./native-directory-snapshots"
import { isNativeSessionId } from "@/lib/native-agents/ids"
import { captureRuntimeInstance } from "@/lib/runtime-switch"
import { applyGlobalBlockingRequestEvents, indexedBlockingRequestSessionIds, settleAbsentBlockingRequests, useGlobalBlockingRequestsStore } from "./global-blocking-requests"
import { noteQuestionFormSnapshot, readLiveForms } from "./recoverable-questions"
import { opencodeClient } from "@/lib/opencode/client"
import { processVSCodeReconciledPermissionAutoAccept } from "./vscode-permission-auto-accept"
import { toast } from "@/components/ui"
import { showPermissionNeededToast } from "./permission-toast"
import { isViewedInCurrentSession } from "./viewed-sessions"
import { detachedChildDirectory } from "./detached-child"
import { sessionReadDirectory } from "./session-read-directory"
import {
  getFormToastKey,
  pendingFormToastIds,
  FORM_TOAST_DESCRIPTION,
  formToastAction,
  pendingPermissionToastIds,
  openRequestFromToast,
} from "./sync-request-notifications"

const requestSignature = (items: Array<{ id: string }> | undefined): string => {
  if (!items || items.length === 0) return ""
  return items
    .map((item) => item.id)
    .sort(cmp)
    .join("|")
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

type ResyncOptions = { includePermissions?: boolean; quiet?: boolean; isCurrent?: () => boolean }

export async function resyncBlockingRequestsForDirectory(
  directory: string,
  store: StoreApi<DirectoryStore>,
  candidateSessionIds?: string[],
  options?: ResyncOptions,
) {
  if (options?.isCurrent && !options.isCurrent()) return false
  const before = store.getState()
  const indexed = useGlobalBlockingRequestsStore.getState().bySession
  const candidateIds = new Set<string>(candidateSessionIds ?? [
    ...before.session.map((session) => session.id),
    ...Object.keys(before.message ?? {}),
    ...Object.keys(before.session_status ?? {}),
    ...Object.keys(before.form ?? {}),
    ...Object.keys(before.permission ?? {}),
  ])
  const byListing = new Map<string, string[]>()
  for (const id of candidateIds) {
    if (!isNativeSessionId(id) && sessionReadDirectory(id, directory) !== directory) continue
    const ownDirectory = isNativeSessionId(id) ? null : detachedChildDirectory(id, directory)
    const active = (before.session_status?.[id]?.type ?? "idle") !== "idle"
      || Boolean(before.permission?.[id]?.length || before.form?.[id]?.length) || indexed.has(id)
    if (ownDirectory && !active) continue
    const listing = ownDirectory ?? directory
    const ids = byListing.get(listing)
    if (ids) ids.push(id)
    else byListing.set(listing, [id])
  }
  const results = await Promise.all([...byListing].map(async ([listing, ids]) => (
    await resyncListedRequests(listing, directory, store, ids, options) || listing !== directory
  )))
  return results.every(Boolean)
}

export function resyncDetachedChildRequests(directory: string, store: StoreApi<DirectoryStore>) {
  const ids = new Set([...store.getState().session.map((session) => session.id), ...indexedBlockingRequestSessionIds(directory)])
  return resyncBlockingRequestsForDirectory(directory, store, [...ids].filter((id) => detachedChildDirectory(id, directory)), { quiet: true })
}

async function resyncListedRequests(
  listing: string,
  directory: string,
  store: StoreApi<DirectoryStore>,
  candidates: string[],
  options?: ResyncOptions,
) {
  const isCurrentRuntime = captureRuntimeInstance()
  const isCurrent = () => isCurrentRuntime() && (options?.isCurrent ? options.isCurrent() : true)
  const before = store.getState()
  const indexedBefore = useGlobalBlockingRequestsStore.getState().bySession
  const candidateIds = new Set(candidates)
  const needsOpenCode = candidates.some((sessionId) => !isNativeSessionId(sessionId))
  const needsNative = listing === directory && candidates.some((sessionId) => isNativeSessionId(sessionId))
  let succeeded = true

  try {
    let openCodeOk = true
    let nativeOk = true
    const applied = await readLiveForms(async () => {
      const snapshot = await readDirectoryFormSnapshot(store, async () => {
        const [pendingForms, nativeForms] = await Promise.all([
          needsOpenCode
            ? opencodeClient.listPendingForms({ directories: [listing] }).catch(() => { openCodeOk = false; return null })
            : Promise.resolve<FormRequest[]>([]),
          needsNative ? readNativeForms(directory) : Promise.resolve(null),
        ])
        nativeOk = !needsNative || nativeForms !== null
        if (nativeForms && candidates.some((id) => nativeForms.unavailableSessionIds.has(id))) succeeded = false
        return [
          ...(pendingForms ?? Object.values(before.form).flat().filter((form) => !isNativeSessionId(form.sessionID))),
          ...(needsNative ? mergeNativeFormSnapshot(nativeForms, store.getState().form) : []),
        ]
      })
      return Object.values(snapshot).flat()
    }, (liveForms) => {
      if (!isCurrent()) return false
      if (!openCodeOk || !nativeOk) succeeded = false
      noteQuestionFormSnapshot(listing, liveForms)
      // A failed backend read leaves that backend's sessions' questions as they are.
      const settledCandidates = candidates.filter((sessionId) => (
        isNativeSessionId(sessionId) ? nativeOk : openCodeOk
      ))
      const settledSet = new Set(settledCandidates)
      const grouped: Record<string, FormRequest[]> = {}
      for (const form of liveForms) {
        if (!form?.id || !form.sessionID) continue
        if (!settledSet.has(form.sessionID)) continue
        const list = grouped[form.sessionID]
        if (list) list.push(form)
        else grouped[form.sessionID] = [form]
      }
      for (const sessionId of Object.keys(grouped)) {
        grouped[sessionId].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      }

      for (const [sessionId, forms] of Object.entries(grouped)) {
        const knownIds = new Set((before.form[sessionId] ?? []).map((item) => item.id))
        const isViewed = options?.quiet || isViewedInCurrentSession(directory, sessionId)
        if (isViewed) continue
        for (const form of forms) {
          if (knownIds.has(form.id)) continue
          const toastKey = getFormToastKey(sessionId, form.id)
          if (!toastKey || pendingFormToastIds.has(toastKey)) continue
          pendingFormToastIds.add(toastKey)
          toast.info(form.title, {
            id: `form-${toastKey}`,
            description: FORM_TOAST_DESCRIPTION,
            action: formToastAction(sessionId, directory, form.id),
          })
        }
      }

      store.setState((state: DirectoryStore) => {
        let merged: Record<string, FormRequest[]> | null = null
        const draft = () => (merged ??= { ...state.form })
        for (const sessionId of settledCandidates) {
          const next = grouped[sessionId]
          const existing = state.form[sessionId]
          if (next && next.length > 0) {
            if (existing && JSON.stringify(existing) === JSON.stringify(next)) continue
            draft()[sessionId] = next
          } else if (sessionId in state.form) {
            delete draft()[sessionId]
          }
        }
        return merged ? { form: merged } : state
      })
      settleAbsentBlockingRequests(listing, "forms", settledCandidates, indexedBefore, grouped)
      if (listing !== directory) {
        applyGlobalBlockingRequestEvents(listing, Object.values(grouped).flat().map((form) => ({ type: "form.created", properties: { form } })))
      }
      return true
    })
    if (!applied) return false
  } catch {
    succeeded = false
  }

  if (options?.includePermissions === false || !needsOpenCode) return succeeded

  const replies = watchDirectoryPermissionReplies(store)
  try {
    const beforeSignatures = new Map(
      candidates.map((sessionId) => [sessionId, requestSignature(before.permission[sessionId])]),
    )
    const pendingPermissions = await opencodeClient.listPendingPermissions({ directories: [listing] })
    if (!isCurrent()) return false
    const grouped: Record<string, PermissionRequest[]> = {}
    for (const permission of pendingPermissions) {
      if (!permission?.id || !permission.sessionID) continue
      if (!candidateIds.has(permission.sessionID) || replies.has(permission)) continue
      const list = grouped[permission.sessionID]
      if (list) list.push(permission)
      else grouped[permission.sessionID] = [permission]
    }
    for (const sessionId of Object.keys(grouped)) {
      grouped[sessionId].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    }

    if (isVSCodeRuntime()) {
      const acceptedIdsBySession = new Map<string, Set<string>>()
      await Promise.all(Object.entries(grouped).flatMap(([sessionId, permissions]) =>
        permissions.map(async (permission) => {
          if (!(await processVSCodeReconciledPermissionAutoAccept(permission, directory))) return
          const accepted = acceptedIdsBySession.get(sessionId) ?? new Set<string>()
          accepted.add(permission.id)
          acceptedIdsBySession.set(sessionId, accepted)
        }),
      ))
      if (!isCurrent()) return false
      for (const [sessionId, permissions] of Object.entries(grouped)) {
        const acceptedIds = acceptedIdsBySession.get(sessionId)
        const remaining = permissions.filter((permission) => !acceptedIds?.has(permission.id) && !replies.has(permission))
        if (remaining.length > 0) grouped[sessionId] = remaining
        else delete grouped[sessionId]
      }
    }

    for (const [sessionId, permissions] of Object.entries(grouped)) {
      const knownIds = new Set((before.permission[sessionId] ?? []).map((item) => item.id))
      const isViewed = options?.quiet || isViewedInCurrentSession(directory, sessionId)
      if (isViewed) continue
      for (const permission of permissions) {
        if (knownIds.has(permission.id)) continue
        showPermissionNeededToast({
          permission,
          directory,
          isViewed,
          pendingIds: pendingPermissionToastIds,
          show: (title, options) => toast.info(title, options),
          openSession: openRequestFromToast,
        })
      }
    }

    store.setState((state: DirectoryStore) => {
      const merged = { ...state.permission }
      for (const [sessionId, permissions] of Object.entries(grouped)) {
        merged[sessionId] = permissions
      }
      for (const sessionId of candidates) {
        if (grouped[sessionId]) continue
        const beforeSignature = beforeSignatures.get(sessionId) ?? ""
        const currentSignature = requestSignature(state.permission[sessionId])
        if (currentSignature !== beforeSignature) continue
        delete merged[sessionId]
      }
      return { permission: merged }
    })
    settleAbsentBlockingRequests(listing, "permissions", candidates, indexedBefore, grouped)
    if (listing !== directory) {
      applyGlobalBlockingRequestEvents(listing, Object.values(grouped).flat().map((properties) => ({ type: "permission.asked", properties })))
    }
  } catch {
    succeeded = false
  } finally {
    replies.stop()
  }
  return succeeded
}

export async function resyncBlockingRequestsForActiveDirectory(
  directory: string,
  childStores: ChildStoreManager,
) {
  const store = childStores.getChild(directory)
  if (!store) return
  await resyncBlockingRequestsForDirectory(directory, store)
}
