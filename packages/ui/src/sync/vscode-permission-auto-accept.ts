import type { PermissionRequest, Session } from "@/lib/opencode/model"
import { isOpencodeNotFound, opencodeClient } from "@/lib/opencode/client"
import { usePermissionStore } from "@/stores/permissionStore"
import { useEnterprisePolicyStore } from "@/stores/useEnterprisePolicyStore"
import { getDirectoryState } from "./sync-refs"
import { getKnownSessionMap } from "./known-session"
import * as sessionActions from "./session-actions"

const RETRY_DELAYS_MS = [0, 250, 1000]

type Dependencies = {
  /**
   * The authoritative policy, or null while none has arrived. An answer
   * outside the policy comes from `defaultEnabled`, so a missing policy must
   * stay distinguishable from a policy that answers nothing.
   */
  getPolicy: () => { sessions: Record<string, boolean>; defaultEnabled: boolean } | null
  getSessions: () => ReadonlyMap<string, Session>
  getSession: (sessionId: string, directory?: string) => Promise<Session>
  getKnownPendingPermissions?: (directory?: string) => PermissionRequest[]
  listPendingPermissions: (directory?: string) => Promise<PermissionRequest[]>
  getPermissionState: (sessionId: string, requestId: string, directory?: string) => Promise<"ok" | "resolved" | "unknown">
  reply: (sessionId: string, requestId: string, directory?: string) => Promise<void>
  wait: (delayMs: number) => Promise<void>
}

export function createVSCodePermissionAutoAcceptRuntime(dependencies: Dependencies) {
  const inFlight = new Map<string, Promise<boolean>>()
  const reconcileInFlight = new Map<string, Promise<void>>()
  const recentOutcomes = new Map<string, boolean>()

  const isEnabled = async (sessionId: string, directory?: string) => {
    if (!sessionId) return false
    const policy = dependencies.getPolicy()
    if (!policy) return false
    const syncedSessions = dependencies.getSessions()
    const seen = new Set<string>()
    let current: string | undefined = sessionId
    let currentDirectory = directory

    while (current) {
      if (seen.has(current)) return false
      if (Object.prototype.hasOwnProperty.call(policy.sessions, current)) return policy.sessions[current] === true
      seen.add(current)

      let session: Session | undefined = syncedSessions.get(current)
      if (!session) {
        try {
          session = await dependencies.getSession(current, currentDirectory)
        } catch {
          return false
        }
      }
      // A read that answered for another session cannot extend this lineage.
      if (!session || session.id !== current) return false
      current = session.parentID
      currentDirectory = session.directory || currentDirectory
    }
    return policy.defaultEnabled
  }

  const processPermission = (
    permission: PermissionRequest,
    directory?: string,
    options?: { verifyPending?: boolean },
  ) => {
    const recent = recentOutcomes.get(permission.id)
    if (recent !== undefined) return Promise.resolve(recent)
    const existing = inFlight.get(permission.id)
    if (existing) return existing

    const task = (async (): Promise<"accepted" | "settled-elsewhere" | false> => {
      if (!(await isEnabled(permission.sessionID, directory))) return false

      if (options?.verifyPending !== false) {
        const permissionState = await dependencies.getPermissionState(permission.sessionID, permission.id, directory)
        if (permissionState === "resolved") return "accepted"
      }

      for (const delay of RETRY_DELAYS_MS) {
        if (delay > 0) await dependencies.wait(delay)
        try {
          await dependencies.reply(permission.sessionID, permission.id, directory)
          return "accepted"
        } catch (error) {
          if (isOpencodeNotFound(error)) return "settled-elsewhere"
        }
      }
      return false
    })().then((outcome) => {
      if (outcome === "accepted") {
        recentOutcomes.set(permission.id, true)
        setTimeout(() => recentOutcomes.delete(permission.id), 5000)
      }
      return outcome !== false
    }).finally(() => inFlight.delete(permission.id))

    inFlight.set(permission.id, task)
    return task
  }

  const reconcilePending = (directory?: string) => {
    const key = directory?.trim() || "all"
    const existing = reconcileInFlight.get(key)
    if (existing) return existing

    const task = (async () => {
      const processed = new Set<string>()
      const processAll = async (permissions: PermissionRequest[], verifyPending: boolean) => {
        const pending = permissions.filter((permission) => {
          if (!permission?.id || processed.has(permission.id)) return false
          processed.add(permission.id)
          return true
        })
        await Promise.all(pending.map((permission) => processPermission(permission, directory, { verifyPending })))
      }

      await processAll(dependencies.getKnownPendingPermissions?.(directory) ?? [], false)
      await processAll(await dependencies.listPendingPermissions(directory), false)
    })()
      .finally(() => reconcileInFlight.delete(key))

    reconcileInFlight.set(key, task)
    return task
  }

  return { processPermission, reconcilePending }
}

const runtime = createVSCodePermissionAutoAcceptRuntime({
  getPolicy: () => {
    const state = usePermissionStore.getState()
    if (!state.loaded) return null
    const allowed = useEnterprisePolicyStore.getState().permissionModes
    const acceptsAll = !allowed || allowed.includes("auto")
    return {
      sessions: Object.fromEntries(
        Object.entries(state.modes).map(([sessionId, mode]) => [sessionId, acceptsAll && mode !== "ask"]),
      ),
      defaultEnabled: acceptsAll && state.defaultEnabled,
    }
  },
  getSessions: getKnownSessionMap,
  getSession: (sessionId, directory) => opencodeClient.getSession(sessionId, directory),
  getKnownPendingPermissions: (directory) => Object.values(getDirectoryState(directory)?.permission ?? {}).flat(),
  listPendingPermissions: (directory) => opencodeClient.listPendingPermissions({ directories: [directory] }),
  getPermissionState: async (sessionId, requestId, directory) => (await opencodeClient.fetchPermission(sessionId, requestId, directory)).state,
  reply: (sessionId, requestId, directory) => sessionActions.respondToPermission(sessionId, requestId, "once", directory),
  wait: (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
})

export const processVSCodePermissionAutoAccept = (
  permission: PermissionRequest,
  directory?: string,
) => runtime.processPermission(permission, directory, { verifyPending: false })
// external: #3259 List-derived permissions and the V2 preflight use separate pending authorities on Stable/V1.
export const processVSCodeReconciledPermissionAutoAccept = (
  permission: PermissionRequest,
  directory?: string,
) => runtime.processPermission(permission, directory, { verifyPending: false })
export const reconcileVSCodePendingPermissions = runtime.reconcilePending
