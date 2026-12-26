import type { StoreApi } from "zustand"
import type { Session } from "@/lib/opencode/model"
import type { SessionMaterializationReason } from "./event-reducer"
import { ChildStoreManager, type DirectoryStore } from "./child-store"
import { runBackgroundNetworkTask } from "@/lib/background-network"
import { retry } from "./retry"
import { stripSessionDiffSnapshots } from "./sanitize"
import { getSessionRemovalRevision, wasSessionRemovedSince } from "./session-event-freshness"
import { upsertSessionRecord } from "./session-records"
import { syncDebug } from "./debug"
import { readNativeSession } from "./native-directory-snapshots"
import { isNativeSessionId } from "@/lib/native-agents/ids"
import { opencodeClient } from "@/lib/opencode/client"
import { serverCapabilities } from "@/lib/opencode/server-capabilities"
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { isDirectoryOffline } from "@/lib/locations/liveness"
import { upstreamKeyOf, upstreamRootDirectory, type UpstreamKey } from "@/lib/locations/location"
import { applyGlobalSessionStatusEvents, buildActiveListReconcileEvents, watchGlobalSessionStatusWrites } from "./global-session-status"
import { getRuntimeKey } from "@/lib/runtime-switch"
import { getImperativeSessionMessageLoader, type SessionMessageLoader } from "./session-message-loader"
import {
  type EventRoutingIndex,
  ingestDirectoryStateIntoRoutingIndex,
  setIndexedSessionDirectory,
  setIndexedSessionMessages,
} from "./event-routing-index"
import { retireStatusPolls, resyncDirectorySessionStatuses, getActiveSessionCandidateIds, recoverInterruptedTurnAfterMessageLoad } from "./session-status-recovery"
import { resyncBlockingRequestsForDirectory } from "./blocking-request-recovery"
import { hasPromptInFlight } from "./prompts-in-flight"
import { indexedBlockingRequestDirectories, indexedBlockingRequestSessionIds } from "./global-blocking-requests"
import { getReconnectRequestSessionIds } from "./reconnect-recovery"
import { isCatalogRuntimeCurrent } from "./sync-catalog-refresh"
import { followUpstreamStream } from "./upstream-stream-follow"
import type { UpstreamStream } from "./upstream-stream"

const RECONNECT_MESSAGE_LIMIT = 30

export const createUpstreamStreamHandler = (
  runtimeKey: string,
  childStores: ChildStoreManager,
  messageLoader: Pick<SessionMessageLoader, "markHistoryStale">,
  resync: (directory: string, reason: SessionMaterializationReason) => void,
) => (stream: UpstreamStream): void => {
  followUpstreamStream(stream, runtimeKey)
  const owner: UpstreamKey = stream.kind === "node" ? `node:${stream.nodeId}` : `space:${stream.spaceId}`
  if (stream.status === "connected" || stream.status === "gap" || stream.status === "disconnected") {
    const capabilityDirectory = upstreamRootDirectory(owner)
    if (capabilityDirectory) serverCapabilities.invalidateLocation(capabilityDirectory)
  }
  if (stream.status !== "gap" && !(stream.status === "connected" && stream.wasReady)) return
  retireStatusPolls(owner)
  void reconcileActivityAfterGap(childStores, owner)
  messageLoader.markHistoryStale(dir => upstreamKeyOf(dir) === owner)
  for (const dir of childStores.children.keys()) {
    if (upstreamKeyOf(dir) === owner) resync(dir, "stream-reconnect")
  }
}

export async function resyncDirectoryAfterReconnect(
  directory: string,
  store: StoreApi<DirectoryStore>,
  routingIndex: EventRoutingIndex,
  reason: SessionMaterializationReason,
  isStale: () => boolean = () => false,
) {
  const isCurrent = () => !isStale()
  if (!isCurrent()) return
  const removalBaseline = getSessionRemovalRevision()
  const removals = trackRemovedSessionIds(store)
  try {
    const current = store.getState()
    const activeCandidateSessionIds = getActiveSessionCandidateIds(directory, current)
    const knownSessionIds = current.session.map((session) => session.id)
    const indexedRequestIds = isDirectoryOffline(directory)
      ? []
      : getReconnectRequestSessionIds(current, activeCandidateSessionIds, indexedBlockingRequestSessionIds(directory))
    const statusCandidateSessionIds = Array.from(new Set([
      ...activeCandidateSessionIds,
      ...knownSessionIds,
    ]))
    if (statusCandidateSessionIds.length === 0 && indexedRequestIds.length === 0) return true

    const statusSnapshot = statusCandidateSessionIds.length === 0
      ? null
      : await resyncDirectorySessionStatuses(
          directory,
          store,
          statusCandidateSessionIds,
          "authoritative",
          () => !isCurrent(),
        )
    if (!isCurrent()) return

    let succeeded = statusCandidateSessionIds.length === 0 || statusSnapshot !== null
    const postStatusState = store.getState()
    const currentSessionById = new Map(postStatusState.session.map((session) => [session.id, session] as const))
    const snapshotActiveSessionIds = Object.entries(statusSnapshot?.statuses ?? {})
      .filter(([sessionId, status]) => (status.type === "busy" || status.type === "retry") && currentSessionById.has(sessionId))
      .map(([sessionId]) => sessionId)
    const isLiveSession = (sessionId: string) => (
      !removals.removed.has(sessionId)
      && !wasSessionRemovedSince(sessionId, removalBaseline)
      && !currentSessionById.get(sessionId)?.time?.archived
    )
    const candidateSessionIds = Array.from(new Set([
      ...activeCandidateSessionIds,
      ...snapshotActiveSessionIds,
    ])).filter(isLiveSession)
    const storedRequestSessionIds = [
      ...Object.keys(postStatusState.form),
      ...Object.keys(postStatusState.permission),
    ]
    const requestCandidateSessionIds = Array.from(new Set([
      ...candidateSessionIds,
      ...indexedRequestIds,
      ...statusCandidateSessionIds,
      ...storedRequestSessionIds,
    ])).filter(isLiveSession)
    if (candidateSessionIds.length === 0 && storedRequestSessionIds.length === 0 && indexedRequestIds.length === 0) {
      const idleNativeRequestSessionIds = requestCandidateSessionIds.filter(isNativeSessionId)
      if (idleNativeRequestSessionIds.length === 0) return succeeded
      const requestsSucceeded = await resyncBlockingRequestsForDirectory(
        directory,
        store,
        idleNativeRequestSessionIds,
        { includePermissions: false, isCurrent },
      )
      if (!isCurrent()) return
      return succeeded && (requestsSucceeded.succeeded)
    }
    const baselineSessionById = new Map(
      postStatusState.session.map((session) => [session.id, session] as const),
    )

    if (reason !== "stream-replayed") await Promise.all(candidateSessionIds.map(async (sessionId) => {
      syncDebug.recovery.materializing({ reason, directory, sessionID: sessionId })
      const loader = getImperativeSessionMessageLoader()
      const [session] = await Promise.all([
        readRecoverySession(directory, sessionId),
        loader?.refreshTail({ directory, sessionID: sessionId }, RECONNECT_MESSAGE_LIMIT) ?? Promise.resolve(),
      ])
      if (!isCurrent()) return
      await recoverInterruptedTurnAfterMessageLoad(directory, store, sessionId, () => !isCurrent())
      if (!isCurrent()) return
      if (!session || loader?.getSnapshot({ directory, sessionID: sessionId }).status === "error") succeeded = false
      if (!session) return

      const nextSession = stripSessionDiffSnapshots(session)
      let applied = false
      store.setState((state: DirectoryStore) => {
        if (
          nextSession.time?.archived
          ||
          removals.removed.has(sessionId)
          || wasSessionRemovedSince(sessionId, removalBaseline)
        ) return state
        const sessionIndex = state.session.findIndex((item) => item.id === nextSession.id)
        const currentSession = sessionIndex >= 0 ? state.session[sessionIndex] : undefined
        if (currentSession !== baselineSessionById.get(sessionId)) return state
        const sessions = upsertSessionRecord(state.session, nextSession)
        let sessionTotal = state.sessionTotal

        if (sessions === state.session) {
          return state
        }
        applied = true
        if (!state.session.some((item) => item.id === nextSession.id) && !nextSession.parentID) sessionTotal += 1

        return {
          session: sessions,
          sessionTotal,
        }
      })
      if (!applied) return

      setIndexedSessionDirectory(routingIndex, nextSession.id, directory)
      setIndexedSessionMessages(routingIndex, sessionId, directory, store.getState().message[sessionId] ?? [])
    }))
    if (!isCurrent()) return

    const requestsSucceeded = requestCandidateSessionIds.length === 0
      ? true
      : (await resyncBlockingRequestsForDirectory(directory, store, requestCandidateSessionIds, { isCurrent })).succeeded
    if (!isCurrent()) return

    ingestDirectoryStateIntoRoutingIndex(routingIndex, directory, store.getState())
    return succeeded && requestsSucceeded
  } finally {
    removals.unsubscribe()
  }
}

export function recoverDirectoriesAfterGap(childStores: ChildStoreManager, resync: (directory: string) => void): void {
  for (const directory of indexedBlockingRequestDirectories()) childStores.ensureChild(directory, { bootstrap: false })
  for (const directory of childStores.children.keys()) resync(directory)
  void reconcileActivityAfterGap(childStores)
}

export async function reconcileActivityAfterGap(childStores: ChildStoreManager, owner: UpstreamKey = "host"): Promise<void> {
  const runtime = { key: getRuntimeKey(), sdk: opencodeClient.getSdkClient() }
  const writes = watchGlobalSessionStatusWrites()
  try {
    const active = await opencodeClient.getActiveSessionStatuses(upstreamRootDirectory(owner))
    if (!active || !isCatalogRuntimeCurrent(runtime)) return
    const activeSessionIds = new Set(Object.keys(active))
    const events = buildActiveListReconcileEvents(activeSessionIds, {
      skip: (sessionId) => isNativeSessionId(sessionId) || writes.touched.has(sessionId) || hasPromptInFlight(sessionId),
      covers: (directory) => upstreamKeyOf(directory) === owner,
      resolveDirectory: (sessionId) => {
        const session = useGlobalSessionsStore.getState().entityById.get(sessionId)
        return session ? resolveGlobalSessionDirectory(session) : null
      },
    })
    for (const [directory, payloads] of events) applyGlobalSessionStatusEvents(directory, payloads)
    if (owner !== "host") return
    const refreshing = childStores.refreshStaleDirectoriesWithActiveSessions(activeSessionIds)
    await Promise.all([...childStores.children].map(async ([directory, store]) => {
      if (refreshing.has(directory) || store.getState().status !== "complete") return
      const recovering = new Set(getActiveSessionCandidateIds(directory, store.getState()))
      const sessionIds = store.getState().session
        .map((session) => session.id)
        .filter((sessionId) => activeSessionIds.has(sessionId) && !recovering.has(sessionId))
      if (sessionIds.length === 0) return
      await runBackgroundNetworkTask(() => resyncBlockingRequestsForDirectory(directory, store, sessionIds), "active-session")
    }))
  } finally {
    writes.stop()
  }
}

async function readRecoverySession(directory: string, sessionId: string): Promise<Session | null> {
  if (isNativeSessionId(sessionId)) return readNativeSession(sessionId, directory).catch(() => null)
  return retry(() => opencodeClient.getSession(sessionId, directory)).catch(() => null)
}

function trackRemovedSessionIds(store: StoreApi<DirectoryStore>): {
  removed: Set<string>
  unsubscribe: () => void
} {
  const removed = new Set<string>()
  const unsubscribe = store.subscribe((state, previous) => {
    const currentIds = new Set(state.session.map((session) => session.id))
    for (const session of previous.session) {
      if (!currentIds.has(session.id)) removed.add(session.id)
    }
  })
  return { removed, unsubscribe }
}
