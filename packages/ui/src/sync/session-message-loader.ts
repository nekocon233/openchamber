import type { Message, Part, Session } from '@/lib/opencode/model';
import { OpencodeApiError, type MessagePage, type OpenCodeClient, type PendingInboxMessage } from '@/lib/opencode/client';
import { findCompletedReplyIds } from '@/lib/messages/latestReply';
import { olderMessagesCursor } from '@/lib/opencode/messageCursor';
import type { ChildStoreManager, DirectoryStore } from "./child-store"
import { retry } from "./retry"
import {
  createOptimisticItem,
  dropShadowsOutsidePage,
  idsOutsideInbox,
  inboxCandidateIDs,
  isUndelivered,
  retireDeliveredShadows,
  withoutEchoedOptimisticRecords,
  withoutHistoryOutsideWindow,
  withoutUndeliveredOutsidePage,
  type OptimisticItem,
} from "./optimistic"
import { findMessageIndex, insertMessageInEventOrder, sortMessagesChronologically } from "./message-ordering"
import { getSessionMaterializationStatus, materializeFetchedSessionPage } from "./materialization"
import {
  clearDirectorySessionPrefetch,
  clearRuntimeSessionPrefetch,
  clearSessionPrefetch,
  getSessionPrefetch,
  setSessionPrefetch,
} from "./session-prefetch-cache"
import { isVSCodeRuntime } from "@/lib/desktop"
import { isMobileSurfaceRuntime } from "@/lib/runtimeSurface"
import { normalizePath } from "@/lib/pathNormalization"
import { nodeIdOfLocation } from "@/lib/locations/location"
import { startSessionLoadPerformanceEvent } from "./session-load-performance"
import { dropSessionCaches } from "./session-cache"
import { SessionCacheRetention } from "./session-cache-retention"
import { readOpeningInbox, type OpeningInboxRead } from "./session-opening-inbox"
import { SESSION_CACHE_LIMIT } from "./types"
import { fitPageToCachedWindow, isCachedTranscriptRecord } from "./transcript-cache"
import {
  findHistoryTrimIndex,
  hasInitialTurns,
  hasUserMessage,
  INITIAL_USER_TURNS,
  isUserMessage,
  MAX_MESSAGE_PAGE_SIZE,
  refreshWindowGoal,
  trimToColdWindow,
} from "./session-cold-window"
import { getRuntimeKey, RuntimeContextChangedError } from "@/lib/runtime-switch"
import { getRegisteredRuntimeAPIs } from "@/contexts/runtimeAPIRegistry"
import type { NativeMessagePage } from "@/lib/api/types"
import { NativeAgentsRequestError, NativeAgentsUnsupportedError } from "@/lib/native-agents/errors"
import { isNativeSessionId } from "@/lib/native-agents/ids"
import type { FetchedPage } from "./session-message-window"

// One agent turn can span well over a hundred tool steps, so the first
// request is sized to hold a long last turn without a follow-up read.
const INITIAL_MESSAGE_PAGE_SIZE = 100
const CONSTRAINED_INITIAL_MESSAGE_PAGE_SIZE = 50
const HISTORY_MESSAGE_PAGE_SIZE = 100
// Extra pages one interactive history action may read to reach a user prompt.
const HISTORY_TURN_ALIGNMENT_EXTRA_PAGES = 2
const CONSTRAINED_SESSION_CACHE_LIMIT = 6
// Cold navigation extends the first page backward through the cursor until
// INITIAL_USER_TURNS prompts are present or this many records are held. The
// ceiling never stops it before the newest prompt. Nothing already downloaded
// is requested again.
const INITIAL_WINDOW_MAX_RECORDS = 300
const CONSTRAINED_INITIAL_WINDOW_MAX_RECORDS = 200
// An extension page is sized from the turn density already fetched, with this
// headroom so uneven turns rarely need one more round trip.
const EXTENSION_ESTIMATE_HEADROOM = 1.2
// Tail read that confirms a cached transcript after a stream gap. It usually
// overlaps the cache; when it does not, the window is read back further.
const STALE_HISTORY_TAIL_LIMIT = 30
const STALE_HISTORY_RETRY_BASE_MS = 2_000
const STALE_HISTORY_RETRY_MAX_MS = 30_000
const STALE_HISTORY_RETRY_PERMANENT_MS = 60_000
export type SessionMessageTarget = {
  directory: string
  sessionID: string
}

export type SessionMessageLoadKind = "initial" | "older" | "refresh" | "prefetch"
export type SessionMessageLoadStatus = "idle" | "loading" | "ready" | "error"
type SessionMessageEnsureOptions = {
  force?: boolean
  reason?: "navigation" | "reactive" | "prefetch"
  opening?: boolean
}

export type SessionMessageLoadState = {
  status: SessionMessageLoadStatus
  loadingKind: SessionMessageLoadKind | null
  error: Error | null
  resolved: boolean
  limit: number
  cursor: string | undefined
  complete: boolean
  generation: number
  updatedAt: number | undefined
  olderCompletedReplyIds: ReadonlySet<string>
}

type LoaderEntry = {
  target: SessionMessageTarget
  snapshot: SessionMessageLoadState
  listeners: Set<() => void>
  inflight: Promise<void> | null
  queuedForce: Promise<void> | null
  queuedForceReason: SessionMessageEnsureOptions["reason"]
  queuedRefresh: Promise<void> | null
  queuedRefreshLimit: number
  needsFreshInbox?: boolean
  fillingWindow?: symbol
  optimistic: Map<string, OptimisticItem>
  /** History was dropped by retention; events since then are not coverage. */
  evicted: boolean
  /**
   * The loader's history epoch at the start of the last authoritative read
   * that confirmed this transcript. Older than the current epoch means a
   * stream gap may have hidden changes from it.
   */
  verifiedEpoch: number
  /**
   * The newest cached record when the first stream gap after the last
   * confirmation happened. Records before it are known contiguous; records
   * after it may have arrived by live events with a hole behind them, so a
   * stale tail refresh joins the cache only through this record.
   */
  historyEpoch: number
  gapAnchorID: string | null
  inboxSeeded: boolean
  openingInbox?: OpeningInboxRead
  nativeHistoryRevision: number | null
  staleRetryFailures: number
  staleRetryAfter: number
}

type LoadPerformanceDetails = {
  retryCount: number
  recordCount: number
}

/**
 * The loader only needs one page call. Narrowing the dependency to that call
 * keeps the adapter (`opencodeClient`) the single place that knows how the
 * server encodes messages, and keeps tests free of a whole SDK double.
 */
export type SessionMessagePageSource = {
  getSessionMessages(
    id: string,
    options?: { limit?: number; cursor?: string; order?: "asc" | "desc"; partShells?: boolean; coldWindow?: boolean },
    directory?: string | null,
  ): Promise<MessagePage>
  getSessionInbox?(id: string, directory?: string | null): Promise<readonly PendingInboxMessage[]>
}

type LoaderConfiguration = {
  sdk: SessionMessagePageSource
  runtimeKey: string
  authority?: OpenCodeClient
}

type LoadNativeMessages = (params: {
  sessionID: string
  directory: string
  limit: number
  before?: string
  expectedRuntimeKey: string
}) => Promise<NativeMessagePage>

// Native CLI sessions read their history from the OpenChamber server, which
// projects the CLI's own transcript; OpenCode has never heard of them.
const loadNativeMessagesFromRuntime: LoadNativeMessages = (params) => {
  if (getRuntimeKey() !== params.expectedRuntimeKey) throw new RuntimeContextChangedError()
  const nativeAgents = getRegisteredRuntimeAPIs()?.nativeAgents
  if (!nativeAgents?.supported) throw new NativeAgentsUnsupportedError()
  return nativeAgents.loadMessages(params.sessionID, params.directory, { limit: params.limit, before: params.before })
}

/** OpenCode's first connection of the page (`openCodeStartupSignal`). */
type OpenCodeStartupSignal = {
  isStarting(): boolean
  /** Resolves on the first connection; rejects when OpenCode does not come up. */
  waitForConnection(): Promise<void>
}

const NO_OPENCODE_STARTUP: OpenCodeStartupSignal = {
  isStarting: () => false,
  waitForConnection: () => Promise.resolve(),
}

const isConstrainedRuntime = () => isVSCodeRuntime() || isMobileSurfaceRuntime()
export const getInitialPageSize = () => isConstrainedRuntime()
  ? CONSTRAINED_INITIAL_MESSAGE_PAGE_SIZE
  : INITIAL_MESSAGE_PAGE_SIZE
const getInitialWindowMaxRecords = () => isConstrainedRuntime()
  ? CONSTRAINED_INITIAL_WINDOW_MAX_RECORDS
  : INITIAL_WINDOW_MAX_RECORDS

const countUserMessages = (messages: Message[]): number => {
  let turns = 0
  for (const message of messages) if (isUserMessage(message)) turns += 1
  return turns
}
const toLoadError = (error: unknown): Error =>
  error instanceof Error ? error : new Error("Session messages could not be loaded")

const entryCoversHistory = (entry: LoaderEntry): boolean => entry.snapshot.resolved && !entry.evicted

const computeStaleRefreshRetryDelayMs = (error: Error, failures: number): number => {
  const status = error instanceof NativeAgentsRequestError
    ? error.status
    : error instanceof OpencodeApiError
      ? error.status
      : undefined
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return STALE_HISTORY_RETRY_PERMANENT_MS
  }
  const exponent = Math.min(Math.max(0, failures - 1), 4)
  return Math.min(STALE_HISTORY_RETRY_MAX_MS, STALE_HISTORY_RETRY_BASE_MS * 2 ** exponent)
}

const filterIdentifiedParts = (parts: Part[]): Part[] => parts
  .filter((part) => Boolean(part?.id))

const createDefaultState = (generation = 0): SessionMessageLoadState => ({
  status: "idle",
  loadingKind: null,
  error: null,
  resolved: false,
  limit: getInitialPageSize(),
  cursor: undefined,
  complete: false,
  generation,
  updatedAt: undefined,
  olderCompletedReplyIds: new Set(),
})

export const EMPTY_SESSION_MESSAGE_LOAD_STATE = createDefaultState()

export class SessionMessageLoader {
  private sdk: SessionMessagePageSource
  private runtimeKey: string
  private authorityEpoch = 0
  private authority: OpenCodeClient | undefined
  private disposed = false
  private readonly entries = new Map<string, LoaderEntry>()
  private readonly staleRetryEntries = new Set<LoaderEntry>()
  private retention: SessionCacheRetention | null = null
  private releaseDerivedCache: (target: SessionMessageTarget) => void = () => undefined
  private readonly historyReaders = new Map<string, number>()
  private readonly renderedSessions = new Map<string, number>()
  private readonly historyBrowsers = new Map<string, number>()

  constructor(
    private readonly childStores: ChildStoreManager,
    configuration: LoaderConfiguration,
    private readonly openCodeStartup: OpenCodeStartupSignal = NO_OPENCODE_STARTUP,
    private readonly loadNativeMessages: LoadNativeMessages = loadNativeMessagesFromRuntime,
  ) {
    this.sdk = configuration.sdk
    this.runtimeKey = configuration.runtimeKey
    this.authority = configuration.authority
  }

  configure(configuration: LoaderConfiguration): void {
    if (this.sdk === configuration.sdk && this.runtimeKey === configuration.runtimeKey && this.authority === configuration.authority) return
    const runtimeChanged = this.runtimeKey !== configuration.runtimeKey
    const previousRuntimeKey = this.runtimeKey
    this.sdk = configuration.sdk
    this.runtimeKey = configuration.runtimeKey
    this.authority = configuration.authority
    this.authorityEpoch += 1
    for (const entry of this.entries.values()) {
      entry.snapshot = {
        ...entry.snapshot,
        status: entry.snapshot.resolved ? "ready" : "idle",
        loadingKind: null,
        error: null,
        generation: entry.snapshot.generation + 1,
      }
      entry.inflight = null
      if (entry.snapshot.resolved && !entry.evicted && entry.verifiedEpoch < entry.historyEpoch) {
        entry.staleRetryAfter = 0
        this.staleRetryEntries.add(entry)
      }
      this.notify(entry)
    }
    if (runtimeChanged) {
      this.entries.clear()
      this.staleRetryEntries.clear()
      clearRuntimeSessionPrefetch(previousRuntimeKey)
    }
  }

  /**
   * Re-enable a loader which was disposed by a transient React effect cleanup.
   *
   * React Strict Mode runs effect setup, cleanup, then setup again in
   * development. The provider owns one ref-stable loader across that sequence,
   * so the second setup must be able to accept new work after the first cleanup
   * invalidated its in-flight requests.
   */
  activate(): void {
    this.disposed = false
  }

  getAuthorityEpoch(): number {
    return this.authorityEpoch
  }

  startCacheRetention(options: {
    idleTtlMs?: number
    isCurrent: () => boolean
    isViewed: (target: SessionMessageTarget) => boolean
    isActive: (target: SessionMessageTarget) => boolean
    releaseDerivedCache: (target: SessionMessageTarget) => void
  }): () => void {
    this.retention?.dispose()
    this.releaseDerivedCache = options.releaseDerivedCache
    const retention = new SessionCacheRetention(this.childStores, {
      limit: isConstrainedRuntime() ? CONSTRAINED_SESSION_CACHE_LIMIT : SESSION_CACHE_LIMIT,
      idleTtlMs: options.idleTtlMs,
      isCurrent: options.isCurrent,
      isViewed: options.isViewed,
      isProtected: (target) => {
        const key = this.keyFor(target)
        const entry = this.entries.get(key)
        return options.isActive(target) || Boolean(this.historyReaders.get(key))
          || Boolean(this.renderedSessions.get(key))
          || Boolean(entry?.inflight) || Boolean(entry?.optimistic.size)
      },
      evict: (target) => this.evictSessionHistory(target),
    })
    this.retention = retention
    return () => {
      retention.dispose()
      if (this.retention === retention) this.retention = null
    }
  }

  touchSessionCache(target: SessionMessageTarget): void {
    const normalized = this.normalizeTarget(target)
    if (normalized) this.retention?.touch(normalized)
  }

  scheduleCacheRetention(directory: string): void {
    const normalized = normalizePath(directory)
    if (normalized) this.retention?.schedule(normalized)
  }

  /** Hold history for an imperative reader, browser, or a transcript still on screen. */
  retainSessionHistory(target: SessionMessageTarget, reason: "read" | "rendered" | "browsing" = "read"): () => void {
    const normalized = this.normalizeTarget(target)
    if (!normalized) return () => undefined
    const key = this.keyFor(normalized)
    const holders = reason === "rendered"
      ? this.renderedSessions
      : reason === "browsing" ? this.historyBrowsers : this.historyReaders
    holders.set(key, (holders.get(key) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      const remaining = (holders.get(key) ?? 1) - 1
      if (remaining > 0) holders.set(key, remaining)
      else holders.delete(key)
      this.scheduleCacheRetention(normalized.directory)
    }
  }

  trimHistory(target: SessionMessageTarget): boolean {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed || isNativeSessionId(normalized.sessionID)) return false
    const key = this.keyFor(normalized)
    const entry = this.entries.get(key)
    if (!entry || entry.snapshot.status !== "ready" || !entry.snapshot.resolved || entry.inflight || entry.evicted) return false
    if (this.historyReaders.get(key) || this.historyBrowsers.get(key) || entry.verifiedEpoch < entry.historyEpoch) return false
    const store = this.childStores.getChild(normalized.directory)
    if (!store) return false
    const current = store.getState()
    const messages = current.message[normalized.sessionID]
    if (!messages) return false
    if (current.session.find((session) => session.id === normalized.sessionID)?.revert) return false
    const cut = findHistoryTrimIndex(messages, getInitialWindowMaxRecords())
    if (cut < 0 || isUndelivered(messages[cut], entry.optimistic)) return false
    const undelivered = messages.slice(0, cut).filter((message) => isUndelivered(message, entry.optimistic))
    if (undelivered.length === cut) return false
    retireDeliveredShadows(messages, entry.optimistic)
    const kept = [...undelivered, ...messages.slice(cut)]
    const keptIDs = new Set(undelivered.map((message) => message.id))
    const part = { ...current.part }
    for (let index = 0; index < cut; index += 1) if (!keptIDs.has(messages[index].id)) delete part[messages[index].id]
    store.setState({ message: { ...current.message, [normalized.sessionID]: kept }, part })
    this.patchEntry(entry, {
      limit: kept.length,
      cursor: olderMessagesCursor(messages[cut].id),
      complete: false,
      updatedAt: Date.now(),
    })
    this.persistCoverage(normalized, entry.snapshot)
    return true
  }
  private evictSessionHistory(target: SessionMessageTarget): void {
    const store = this.childStores.getChild(target.directory)
    if (!store) return
    const current = store.getState()
    const draft = {
      message: { ...current.message }, part: { ...current.part },
      session_status: { ...current.session_status }, permission: { ...current.permission },
      form: { ...current.form },
    }
    this.invalidateSession(target)
    const entry = this.getEntry(target)
    entry.evicted = true
    this.clearStaleRetry(entry)
    clearSessionPrefetch(target.directory, [target.sessionID], this.runtimeKey)
    dropSessionCaches(draft, [target.sessionID])
    this.releaseDerivedCache(target)
    store.setState(draft)
  }

  initializeCreatedSession(target: SessionMessageTarget): void {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return
    const store = this.childStores.ensureChild(normalized.directory, { bootstrap: false })
    const current = store.getState()
    // The create response establishes an empty transcript, but events or a
    // prompt may already have materialized a newer snapshot while it travelled.
    const entry = this.getEntry(normalized)
    if (entryCoversHistory(entry)) return
    this.bumpGeneration(entry)
    entry.inflight = null
    entry.verifiedEpoch = entry.historyEpoch
    this.clearStaleRetry(entry)
    if (current.message[normalized.sessionID] === undefined) {
      store.setState({ message: { ...current.message, [normalized.sessionID]: [] } })
    }
    this.patchEntry(entry, {
      status: "ready",
      loadingKind: null,
      error: null,
      resolved: true,
      cursor: undefined,
      complete: true,
      updatedAt: Date.now(),
    })
    this.persistCoverage(normalized, entry.snapshot)
  }

  ensure(
    target: SessionMessageTarget,
    options?: SessionMessageEnsureOptions,
  ): Promise<void> {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return Promise.resolve()
    const entry = this.getEntry(normalized)
    const store = this.childStores.ensureChild(normalized.directory, { bootstrap: false })
    const materialization = getSessionMaterializationStatus(store.getState(), normalized.sessionID, {
      historyCovered: entryCoversHistory(entry),
    })
    if (options?.reason !== "prefetch") this.touchSessionCache(normalized)
    if (!options?.force && materialization.renderable) {
      const reconciling = options?.reason !== "prefetch" && !entry.inboxSeeded && !entry.openingInbox
        ? this.reconcilePrefetchedInbox(normalized, entry, store)
        : undefined
      if (options?.reason !== "prefetch" && this.revalidateIfStale(normalized)) return reconciling ?? Promise.resolve()
      return Promise.all([entry.inflight, reconciling, entry.openingInbox?.read]).then(() => undefined)
    }
    if (entry.inflight) {
      const loadingKind = entry.snapshot.loadingKind
      const promoting = options?.reason !== "prefetch" && loadingKind === "prefetch"
      if (promoting) {
        this.patchEntry(entry, { loadingKind: "initial" })
      }
      if (options?.force) {
        if (options.reason !== "prefetch" || !entry.queuedForceReason) {
          entry.queuedForceReason = options.reason
        }
        if (entry.queuedForce) return entry.queuedForce
        const inflight = entry.inflight
        const entryKey = this.keyFor(normalized)
        const generation = entry.snapshot.generation
        const authorityEpoch = this.authorityEpoch
        const clearQueuedForce = () => {
          if (entry.queuedForce !== queuedForce) return
          entry.queuedForce = null
          entry.queuedForceReason = undefined
        }
        const queuedForce = inflight.then(() => {
          if (!this.isEntryCurrent(entryKey, entry, generation, authorityEpoch)) {
            clearQueuedForce()
            return
          }
          const reason = entry.queuedForceReason
          clearQueuedForce()
          return this.ensure(normalized, { force: true, reason })
        })
        entry.queuedForce = queuedForce
        return queuedForce
      }
      if (!entry.snapshot.resolved && (loadingKind === "older" || loadingKind === "refresh")) {
        const inflight = entry.inflight
        const entryKey = this.keyFor(normalized)
        const generation = entry.snapshot.generation
        const authorityEpoch = this.authorityEpoch
        return inflight.then(() => {
          if (!this.isEntryCurrent(entryKey, entry, generation, authorityEpoch)) {
            return
          }
          return this.ensure(normalized, options)
        })
      }
      if (promoting) {
        const generation = entry.snapshot.generation
        const authorityEpoch = this.authorityEpoch
        const inflight = entry.inflight
        return inflight.then(async () => {
          if (this.disposed || this.authorityEpoch !== authorityEpoch || entry.snapshot.generation !== generation) return
          if (this.childStores.getChild(normalized.directory) !== store || entry.inboxSeeded) return
          await this.reconcilePrefetchedInbox(normalized, entry, store)
        })
      }
      return entry.inflight
    }
    if (options?.force) this.bumpGeneration(entry)
    const kind: SessionMessageLoadKind = options?.reason === "prefetch" ? "prefetch" : "initial"
    // A session opened before OpenCode is ready (the launch reopening the
    // last session, a link) reads at once: OpenCode may already answer. If
    // that read fails, the failure says nothing about the session, so the
    // load stays loading and reads once more when OpenCode connects. Only a
    // failure after that, or OpenCode not starting at all, becomes an error.
    // A prefetch does not wait, unless a foreground caller joined it since.
    const startedBeforeOpenCode = this.openCodeStartup.isStarting()
    const opening = kind !== "prefetch" || options?.opening === true
    const candidates = kind === "initial" ? inboxCandidateIDs(store.getState().message[normalized.sessionID] ?? [], entry.optimistic) : []
    const generation = entry.snapshot.generation
    const epoch = this.authorityEpoch
    const history = this.startLoad(normalized, entry, store, kind, async (isCurrent, performance) => {
      try {
        await this.loadInitial(normalized, entry, store, isCurrent, performance, kind !== "prefetch", opening)
      } catch (error) {
        if (!startedBeforeOpenCode || entry.snapshot.loadingKind === "prefetch" || !isCurrent()) throw error
        await this.openCodeStartup.waitForConnection()
        if (!isCurrent()) return
        await this.loadInitial(normalized, entry, store, isCurrent, performance, kind !== "prefetch", opening)
      }
    })
    return Promise.all([history, entry.openingInbox?.read]).then(([, inbox]) => {
      const settled = idsOutsideInbox(candidates, inbox ?? null)
      if (settled.length && !this.disposed && this.authorityEpoch === epoch && entry.snapshot.generation === generation && entry.snapshot.resolved
        && this.childStores.getChild(normalized.directory) === store) return this.refreshTail(normalized, STALE_HISTORY_TAIL_LIMIT, settled)
    })
  }

  /**
   * The event stream had a gap: any cached transcript may have missed
   * changes. Mounted transcripts refresh their tails now; the rest refresh
   * when they are next opened.
   */
  markHistoryStale(belongs?: (directory: string) => boolean): void {
    const marked: LoaderEntry[] = []
    for (const entry of this.entries.values()) {
      if (belongs && !belongs(entry.target.directory)) continue
      const previous = entry.historyEpoch++
      // An entry already stale keeps the anchor of its first gap: an older
      // anchor only makes the tail read back further.
      if (!entry.snapshot.resolved || entry.verifiedEpoch < previous) continue
      const messages = this.childStores.getChild(entry.target.directory)?.getState().message[entry.target.sessionID] ?? []
      const confirmed = messages.filter((message) => !isUndelivered(message, entry.optimistic))
      entry.gapAnchorID = confirmed.at(-1)?.id ?? null
      marked.push(entry)
    }
    for (const entry of marked) this.notify(entry)
    // A mounted transcript revalidates now; an unopened one stays lazy and
    // refreshes through revalidateIfStale when it is next visited.
    for (const entry of this.entries.values()) {
      if (belongs && !belongs(entry.target.directory)) continue
      if (!entry.snapshot.resolved || entry.evicted || entry.listeners.size === 0) continue
      if (entry.verifiedEpoch >= entry.historyEpoch) continue
      entry.staleRetryAfter = 0
      this.staleRetryEntries.delete(entry)
      void this.refreshTail(entry.target, STALE_HISTORY_TAIL_LIMIT)
    }
  }

  /**
   * Refreshes a cached transcript in the background when a stream gap
   * happened after it was last confirmed. Returns whether a refresh started.
   * A failed refresh keeps the cached records and the stale mark.
   */
  revalidateIfStale(target: SessionMessageTarget): boolean {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return false
    const entry = this.entries.get(this.keyFor(normalized))
    if (!entry?.snapshot.resolved || entry.inflight || entry.verifiedEpoch >= entry.historyEpoch) return false
    this.staleRetryEntries.delete(entry)
    void this.refreshTail(normalized, STALE_HISTORY_TAIL_LIMIT)
    return true
  }

  /**
   * Retries mounted transcripts whose earlier gap tail refresh failed, once
   * their per-entry backoff has elapsed. O(1) when no refresh is pending retry.
   */
  revalidateMountedStale(now = Date.now()): boolean {
    if (this.staleRetryEntries.size === 0 || this.disposed) return false
    let started = false
    for (const entry of Array.from(this.staleRetryEntries)) {
      if (!entry.snapshot.resolved || entry.evicted || entry.verifiedEpoch >= entry.historyEpoch) {
        this.clearStaleRetry(entry)
        continue
      }
      if (entry.listeners.size === 0 || entry.inflight || now < entry.staleRetryAfter) continue
      this.staleRetryEntries.delete(entry)
      void this.refreshTail(entry.target, STALE_HISTORY_TAIL_LIMIT)
      started = true
    }
    return started
  }

  prefetch(target: SessionMessageTarget, options?: { opening?: boolean }): Promise<void> {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return Promise.resolve()
    this.childStores.ensureChild(normalized.directory, { bootstrap: false })
    if (this.retention && !this.retention.admitPrefetch(normalized)) return Promise.resolve()
    return this.ensure(normalized, { reason: "prefetch", opening: options?.opening })
  }

  loadOlder(target: SessionMessageTarget): Promise<void> {
    return this.loadOlderPage(target, "interactive")
  }

  private loadOlderPage(target: SessionMessageTarget, mode: "interactive" | "opening" | "complete"): Promise<void> {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return Promise.resolve()
    const entry = this.getEntry(normalized)
    if (entry.inflight) {
      if (entry.snapshot.loadingKind === "older") return entry.inflight
      return entry.inflight.then(() => this.loadOlderPage(normalized, mode))
    }
    if (entry.snapshot.complete || !entry.snapshot.cursor) return Promise.resolve()
    const store = this.childStores.ensureChild(normalized.directory, { bootstrap: false })
    const cursor = entry.snapshot.cursor
    return this.startLoad(normalized, entry, store, "older", async (isCurrent, performance) => {
      const settled = mode === "opening" ? [] : await this.readSettledIDs(normalized, inboxCandidateIDs([], entry.optimistic))
      let page = await this.fetchPage(normalized, HISTORY_MESSAGE_PAGE_SIZE, cursor, "older", performance)
      if (!isCurrent()) return
      if (page.historyRevision !== undefined && page.historyRevision !== (entry.nativeHistoryRevision ?? 0)) {
        page = await this.fetchPage(normalized, getInitialPageSize(), undefined, 'refresh', performance)
        if (!isCurrent()) return
      }
      const visited = new Set([cursor])
      // An interactive or opening batch tries to start on a user prompt so the
      // oldest visible turn is whole. Every fetched record is kept, and the
      // server cursor stays authoritative. Alignment reads are bounded, except
      // that a batch holding no prompt at all would add nothing visible: it
      // keeps reading until the turn's prompt arrives.
      for (let extra = 0; mode !== "complete"; extra += 1) {
        if (page.complete || !page.session[0] || isUserMessage(page.session[0])) break
        if (extra >= HISTORY_TURN_ALIGNMENT_EXTRA_PAGES && hasUserMessage(page.session)) break
        if (!page.cursor || visited.has(page.cursor)) throw new Error("Session history pagination made no progress")
        visited.add(page.cursor)
        const older = await this.fetchPage(normalized, HISTORY_MESSAGE_PAGE_SIZE, page.cursor, "older", performance)
        if (!isCurrent()) return
        if (older.session.length === 0 && !older.complete) throw new Error("Session history pagination made no progress")
        if (page.historyRevision !== undefined && older.historyRevision !== page.historyRevision) {
          page = await this.fetchPage(normalized, getInitialPageSize(), undefined, 'refresh', performance)
          if (!isCurrent()) return
          break
        }
        page = {
          session: [...older.session, ...page.session],
          partsByMessageID: new Map([...page.partsByMessageID, ...older.partsByMessageID]),
          cursor: older.cursor,
          complete: older.complete,
          historyRevision: page.historyRevision,
          historyUnavailable: older.historyUnavailable,
          metadataComplete: page.metadataComplete === false || older.metadataComplete === false ? false : undefined,
        }
      }
      // Commit the whole batch atomically. A failed follow-up read keeps the
      // previous visible history and its retry cursor intact.
      dropShadowsOutsidePage(entry.optimistic, settled, page, store.getState().message[normalized.sessionID])
      const committed = this.commitPage(normalized, entry, store, page, "prepend", isCurrent)
      if (!committed || !isCurrent()) return
      this.patchEntry(entry, {
        olderCompletedReplyIds: new Set([
          ...entry.snapshot.olderCompletedReplyIds,
          ...findCompletedReplyIds(page.session.map((info) => ({ info, parts: page.partsByMessageID.get(info.id) ?? [] }))),
        ]),
        status: "ready",
        loadingKind: null,
        error: null,
        resolved: true,
        limit: Math.max(entry.snapshot.limit, committed.messages.length),
        cursor: page.cursor,
        complete: page.complete,
        updatedAt: Date.now(),
      })
      this.persistCoverage(normalized, entry.snapshot)
    })
  }

  async loadComplete(target: SessionMessageTarget): Promise<void> {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) throw new Error("Session message loader is unavailable")
    const release = this.retainSessionHistory(normalized)
    try {
      const initial = this.getSnapshot(normalized)
      await this.ensure(normalized, { force: !initial.resolved })

      const visitedCursors = new Set<string>()
      while (true) {
        const snapshot = this.getSnapshot(normalized)
        if (snapshot.status === "error") throw snapshot.error ?? new Error("Session history could not be loaded")
        if (snapshot.complete) return
        if (!snapshot.cursor) throw new Error("Session history coverage is unresolved")
        if (visitedCursors.has(snapshot.cursor)) {
          throw new Error("Session history pagination made no progress")
        }
        visitedCursors.add(snapshot.cursor)

        await this.loadOlderPage(normalized, "complete")
      }
    } finally {
      release()
    }
  }

  refreshTail(target: SessionMessageTarget, limit: number, settledOnOpen?: readonly string[]): Promise<void> {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return Promise.resolve()
    const entry = this.getEntry(normalized)
    if (entry.inflight) {
      entry.queuedRefreshLimit = Math.max(entry.queuedRefreshLimit, limit)
      if (!settledOnOpen) entry.needsFreshInbox = true
      if (entry.queuedRefresh) return entry.queuedRefresh
      const inflight = entry.inflight
      const entryKey = this.keyFor(normalized)
      const generation = entry.snapshot.generation
      const authorityEpoch = this.authorityEpoch
      const clearQueuedRefresh = () => {
        if (entry.queuedRefresh !== queuedRefresh) return
        entry.queuedRefresh = null
        entry.queuedRefreshLimit = 0
        entry.needsFreshInbox = false
      }
      const queuedRefresh = inflight.then(() => {
        if (!this.isEntryCurrent(entryKey, entry, generation, authorityEpoch)) {
          clearQueuedRefresh()
          return
        }
        const refreshLimit = entry.queuedRefreshLimit
        const settled = entry.needsFreshInbox ? undefined : settledOnOpen
        clearQueuedRefresh()
        return this.refreshTail(normalized, refreshLimit, settled)
      })
      entry.queuedRefresh = queuedRefresh
      return queuedRefresh
    }
    const store = this.childStores.ensureChild(normalized.directory, { bootstrap: false })
    this.bumpGeneration(entry, true)
    return this.startLoad(normalized, entry, store, "refresh", async (isCurrent, performance) => {
      const epoch = entry.historyEpoch
      const previousCoverage = entry.snapshot.resolved
        ? { cursor: entry.snapshot.cursor, complete: entry.snapshot.complete }
        : null
      // The tail must join the cached history. When more records arrived
      // than the tail holds, merging it would leave a hole behind it: read
      // back until it joins, or replace the cache with a fresh window.
      // Without a gap the cache is contiguous, so any record cached before
      // this read is a join point. After a gap, records that arrived by live
      // events may sit past a hole, so only the gap anchor is; a stale entry
      // without one cannot prove a join and takes a fresh window.
      const held = store.getState().message[normalized.sessionID] ?? []
      const heldBeforeRead = new Map(held.map((message) => [message.id, message.time.created] as const))
      const joinIDs = entry.verifiedEpoch < epoch
        ? new Set(entry.gapAnchorID ? [entry.gapAnchorID] : [])
        : new Set(held.filter((message) => !isUndelivered(message, entry.optimistic)).map((message) => message.id))
      retireDeliveredShadows(held, entry.optimistic)
      const candidates = inboxCandidateIDs(held, entry.optimistic)
      const settled = settledOnOpen ?? await this.readSettledIDs(normalized, candidates)
      let page = await this.fetchPage(normalized, Math.max(1, limit), undefined, "refresh", performance)
      if (!isCurrent()) return
      const branchChanged = page.historyRevision !== undefined && page.historyRevision !== (entry.nativeHistoryRevision ?? 0)
      if (!branchChanged) {
        const firstCachedID = previousCoverage ? undefined : (store.getState().message[normalized.sessionID] ?? []).find(isCachedTranscriptRecord)?.id
        const window = await this.extendWindow(normalized, page, refreshWindowGoal(previousCoverage, joinIDs, firstCachedID), isCurrent, performance)
        if (!window) return
        page = previousCoverage ? window : fitPageToCachedWindow(store.getState(), normalized.sessionID, window)
      }
      const replacesCache = branchChanged || (Boolean(previousCoverage) && !page.complete && !page.session.some((message) => joinIDs.has(message.id)))
      dropShadowsOutsidePage(entry.optimistic, settled, page)
      const committed = this.commitPage(normalized, entry, store, page, !previousCoverage ? "initial" : replacesCache ? "replace" : "merge", isCurrent, heldBeforeRead, settled)
      if (!committed || !isCurrent()) return
      entry.verifiedEpoch = Math.max(entry.verifiedEpoch, epoch)
      if (entry.verifiedEpoch >= entry.historyEpoch) this.clearStaleRetry(entry)
      const coverage = replacesCache || page.complete || !previousCoverage ? page : previousCoverage
      this.patchEntry(entry, {
        status: "ready",
        loadingKind: null,
        error: null,
        resolved: true,
        limit: replacesCache ? committed.messages.length : Math.max(entry.snapshot.limit, committed.messages.length),
        cursor: coverage.cursor,
        complete: coverage.complete,
        updatedAt: Date.now(),
      })
      this.persistCoverage(normalized, entry.snapshot)
      if (!settledOnOpen) await readOpeningInbox(normalized.sessionID, entry, store, isCurrent, () => this.readInbox(normalized))
    })
  }

  getSnapshot(target: SessionMessageTarget): SessionMessageLoadState {
    const normalized = this.normalizeTarget(target)
    return normalized ? this.getEntry(normalized).snapshot : EMPTY_SESSION_MESSAGE_LOAD_STATE
  }

  coversHistory(target: SessionMessageTarget): boolean {
    const normalized = this.normalizeTarget(target)
    const entry = normalized ? this.entries.get(this.keyFor(normalized)) : undefined
    return Boolean(entry && entryCoversHistory(entry))
  }

  /** Whether a loaded transcript exists, without allocating an entry for a session never opened. */
  hasLoaded(target: SessionMessageTarget): boolean {
    const normalized = this.normalizeTarget(target)
    if (!normalized || this.disposed) return false
    const entry = this.entries.get(this.keyFor(normalized))
    return Boolean(entry && entryCoversHistory(entry))
  }

  subscribe(target: SessionMessageTarget, listener: () => void): () => void {
    const normalized = this.normalizeTarget(target)
    if (!normalized) return () => undefined
    const entry = this.getEntry(normalized)
    entry.listeners.add(listener)
    // A transcript that went stale while unopened revalidates on its first
    // subscriber, without waiting for another stream gap.
    if (entry.listeners.size === 1 && entry.snapshot.resolved && !entry.evicted
      && entry.verifiedEpoch < entry.historyEpoch) {
      this.staleRetryEntries.delete(entry)
      void this.refreshTail(normalized, STALE_HISTORY_TAIL_LIMIT)
    }
    return () => entry.listeners.delete(listener)
  }

  optimisticAdd(input: SessionMessageTarget & { message: Message; parts: Part[] }): void {
    const target = this.normalizeTarget(input)
    if (!target) return
    const store = this.childStores.ensureChild(target.directory, { bootstrap: false })
    const current = store.getState()
    this.getEntry(target).optimistic.set(input.message.id, createOptimisticItem(input.message, filterIdentifiedParts(input.parts), current.session_status[target.sessionID]))
    const messages = current.message[target.sessionID] ? [...current.message[target.sessionID]] : []
    if (findMessageIndex(messages, input.message.id) < 0) {
      insertMessageInEventOrder(messages, input.message)
    }
    store.setState({
      message: { ...current.message, [target.sessionID]: messages },
      part: { ...current.part, [input.message.id]: filterIdentifiedParts(input.parts) },
    })
  }

  optimisticRemove(input: SessionMessageTarget & { messageID: string }): void {
    const target = this.normalizeTarget(input)
    if (!target) return
    const entry = this.getEntry(target)
    entry.optimistic.delete(input.messageID)
    const store = this.childStores.ensureChild(target.directory, { bootstrap: false })
    const current = store.getState()
    const existing = current.message[target.sessionID]
    const messages = existing ? existing.filter((message) => message.id !== input.messageID) : undefined
    const part = { ...current.part }
    delete part[input.messageID]
    store.setState({
      ...(messages ? { message: { ...current.message, [target.sessionID]: messages } } : {}),
      part,
    })
  }

  optimisticAdmit(input: SessionMessageTarget & { messageID: string }): void {
    const target = this.normalizeTarget(input)
    const item = target && this.getEntry(target).optimistic.get(input.messageID)
    if (target && item) this.getEntry(target).optimistic.set(input.messageID, { ...item, admitted: true })
  }

  optimisticConfirm(input: SessionMessageTarget & { messageID: string; removed?: boolean }): void {
    const target = this.normalizeTarget(input)
    if (!target) return
    const entry = this.getEntry(target)
    entry.optimistic.delete(input.messageID)
    if (input.removed) entry.openingInbox?.removed.add(input.messageID)
  }

  /**
   * Revert commits preserve only the optimistic records still in the reduced
   * transcript. A revert cuts the tail, so when a confirmed record survives
   * the cut, the window still starts where it did and its older-history
   * coverage (cursor, complete) still holds: a reset would read as "nothing
   * older" and take away the way to it. A cut that took every confirmed
   * record leaves no window to describe, and coverage starts over.
   */
  invalidateSession(target: SessionMessageTarget, preservedMessages: readonly Message[] = [], nativeRevision?: number): void {
    const normalized = this.normalizeTarget(target)
    if (!normalized) return
    clearSessionPrefetch(normalized.directory, [normalized.sessionID], this.runtimeKey)
    const entry = this.entries.get(this.keyFor(normalized))
    if (!entry) return
    this.bumpGeneration(entry)
    if (nativeRevision !== undefined) entry.nativeHistoryRevision = nativeRevision
    entry.inflight = null
    const preservedIDs = new Set(preservedMessages.map((message) => message.id))
    for (const messageID of entry.optimistic.keys()) {
      if (!preservedIDs.has(messageID)) entry.optimistic.delete(messageID)
    }
    const windowSurvives = entry.snapshot.resolved
      && preservedMessages.some((message) => !entry.optimistic.has(message.id))
    if (!windowSurvives) this.clearStaleRetry(entry)
    entry.snapshot = windowSurvives
      ? { ...entry.snapshot, status: "ready", loadingKind: null, error: null }
      : createDefaultState(entry.snapshot.generation)
    this.notify(entry)
  }

  invalidateDirectory(directory: string): void {
    const normalizedDirectory = normalizePath(directory)
    if (!normalizedDirectory) return
    const prefix = `${this.runtimeKey}\n${normalizedDirectory}\n`
    clearDirectorySessionPrefetch(normalizedDirectory, this.runtimeKey)
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(prefix)) continue
      this.bumpGeneration(entry)
      entry.inflight = null
      entry.optimistic.clear()
      this.clearStaleRetry(entry)
      this.entries.delete(key)
      this.notify(entry)
    }
  }

  dispose(): void {
    this.disposed = true
    this.retention?.dispose()
    this.retention = null
    this.authorityEpoch += 1
    for (const entry of this.entries.values()) {
      this.bumpGeneration(entry)
      entry.inflight = null
      entry.optimistic.clear()
      this.notify(entry)
    }
    this.entries.clear()
    this.staleRetryEntries.clear()
    clearRuntimeSessionPrefetch(this.runtimeKey)
  }

  private clearStaleRetry(entry: LoaderEntry): void {
    entry.staleRetryFailures = 0
    entry.staleRetryAfter = 0
    this.staleRetryEntries.delete(entry)
  }

  private normalizeTarget(target: SessionMessageTarget): SessionMessageTarget | null {
    const directory = normalizePath(target.directory)
    if (!directory || !target.sessionID) return null
    return { directory, sessionID: target.sessionID }
  }

  private keyFor(target: SessionMessageTarget): string {
    return `${this.runtimeKey}\n${target.directory}\n${target.sessionID}`
  }

  private isEntryCurrent(
    entryKey: string,
    entry: LoaderEntry,
    generation: number,
    authorityEpoch: number,
  ): boolean {
    return !this.disposed
      && this.authorityEpoch === authorityEpoch
      && entry.snapshot.generation === generation
      && this.entries.get(entryKey) === entry
  }

  private getEntry(target: SessionMessageTarget): LoaderEntry {
    const key = this.keyFor(target)
    const existing = this.entries.get(key)
    if (existing) return existing
    const prefetched = getSessionPrefetch(target.directory, target.sessionID, this.runtimeKey)
    const entry: LoaderEntry = {
      target: { directory: target.directory, sessionID: target.sessionID },
      snapshot: prefetched
        ? {
            ...createDefaultState(),
            limit: prefetched.limit,
            cursor: prefetched.cursor,
            complete: prefetched.complete,
            updatedAt: prefetched.at,
          }
        : createDefaultState(),
      listeners: new Set(),
      inflight: null,
      queuedForce: null,
      queuedForceReason: undefined,
      queuedRefresh: null,
      queuedRefreshLimit: 0,
      optimistic: new Map(),
      evicted: false,
      // Unknown provenance: confirmed only as of the loader's first epoch.
      verifiedEpoch: 0,
      historyEpoch: 0,
      gapAnchorID: null,
      inboxSeeded: false,
      nativeHistoryRevision: null,
      staleRetryFailures: 0,
      staleRetryAfter: 0,
    }
    this.entries.set(key, entry)
    return entry
  }

  private patchEntry(entry: LoaderEntry, patch: Partial<SessionMessageLoadState>): void {
    entry.snapshot = { ...entry.snapshot, ...patch }
    this.notify(entry)
  }

  private bumpGeneration(entry: LoaderEntry, keepOpeningFill = false): number {
    if (!keepOpeningFill) delete entry.fillingWindow
    const generation = entry.snapshot.generation + 1
    entry.snapshot = { ...entry.snapshot, generation }
    return generation
  }

  private notify(entry: LoaderEntry): void {
    for (const listener of entry.listeners) listener()
  }

  private startLoad(
    target: SessionMessageTarget,
    entry: LoaderEntry,
    store: { getState: () => DirectoryStore; setState: DirectoryStoreSetter },
    kind: SessionMessageLoadKind,
    run: (isCurrent: () => boolean, performance: LoadPerformanceDetails) => Promise<void>,
  ): Promise<void> {
    const generation = entry.snapshot.generation
    const authorityEpoch = this.authorityEpoch
    const finishPerformanceEvent = startSessionLoadPerformanceEvent({
      operation: kind === "prefetch" ? "session-prefetch" : `session-messages.${kind}`,
      caller: kind,
    })
    const isCurrent = () => (
      !this.disposed
      && this.authorityEpoch === authorityEpoch
      && entry.snapshot.generation === generation
      && this.childStores.getChild(target.directory) === store
    )
    const performance = { retryCount: 0, recordCount: 0 }
    this.patchEntry(entry, { status: "loading", loadingKind: kind, error: null })
    let loadPromise: Promise<void>
    try {
      loadPromise = run(isCurrent, performance)
    } catch (error) {
      loadPromise = Promise.reject(error)
    }
    const promise = loadPromise
      .then(() => finishPerformanceEvent(isCurrent() ? "complete" : "stale", performance))
      .catch((error: unknown) => {
        if (!isCurrent()) {
          finishPerformanceEvent("stale", performance)
          return
        }
        finishPerformanceEvent("error", performance)
        const loadError = toLoadError(error)
        if (kind === "refresh" && entry.snapshot.resolved && !entry.evicted && entry.verifiedEpoch < entry.historyEpoch) {
          entry.staleRetryFailures += 1
          entry.staleRetryAfter = Date.now() + computeStaleRefreshRetryDelayMs(loadError, entry.staleRetryFailures)
          this.staleRetryEntries.add(entry)
        }
        this.patchEntry(entry, {
          status: "error",
          loadingKind: null,
          error: loadError,
        })
      })
      .finally(() => {
        if (entry.inflight === promise) entry.inflight = null
        this.scheduleCacheRetention(target.directory)
      })
    entry.inflight = promise
    return promise
  }

  private async loadInitial(
    target: SessionMessageTarget,
    entry: LoaderEntry,
    store: { getState: () => DirectoryStore; setState: DirectoryStoreSetter },
    isCurrent: () => boolean,
    performance?: LoadPerformanceDetails,
    foreground = true,
    opening = foreground,
  ): Promise<void> {
    const epoch = entry.historyEpoch
    const held = store.getState().message[target.sessionID] ?? []
    const storeMessageCount = held.length
    const coldNavigation = (entry.evicted || held.every((message) => isUndelivered(message, entry.optimistic))) && !this.historyReaders.get(this.keyFor(target))
    const machineOpen = coldNavigation && opening && nodeIdOfLocation(target.directory) !== null
    const wholeWindow = coldNavigation && opening && !machineOpen && !isConstrainedRuntime() && !isNativeSessionId(target.sessionID)
    const firstLimit = machineOpen ? STALE_HISTORY_TAIL_LIMIT : wholeWindow
      ? Math.max(entry.snapshot.limit, storeMessageCount, MAX_MESSAGE_PAGE_SIZE)
      : Math.max(entry.snapshot.limit, storeMessageCount, getInitialPageSize())
    retireDeliveredShadows(held, entry.optimistic)
    if (foreground) void readOpeningInbox(target.sessionID, entry, store, isCurrent, () => this.readInbox(target))
    const firstPage = await this.fetchPage(target, firstLimit, undefined, "initial-page", performance, wholeWindow)
    if (!isCurrent()) return
    const extended = await this.extendWindow(target, firstPage, coldNavigation && !machineOpen
      ? { isSatisfied: (window) => hasInitialTurns(window.session), targetTurns: INITIAL_USER_TURNS }
      : { isSatisfied: (window) => hasUserMessage(window.session), targetTurns: 1 }, isCurrent, performance)
    if (!extended) return
    const window = wholeWindow ? trimToColdWindow(extended, getInitialPageSize()) : extended
    const acceptedPage = fitPageToCachedWindow(store.getState(), target.sessionID, window)
    const committed = this.commitPage(target, entry, store, acceptedPage, "initial", isCurrent)
    if (!committed || !isCurrent()) return
    entry.evicted = false
    entry.verifiedEpoch = Math.max(entry.verifiedEpoch, epoch)
    if (entry.verifiedEpoch >= entry.historyEpoch) this.clearStaleRetry(entry)
    this.patchEntry(entry, {
      status: "ready",
      loadingKind: null,
      error: null,
      resolved: true,
      limit: committed.messages.length,
      cursor: acceptedPage.cursor,
      complete: acceptedPage.complete,
      updatedAt: Date.now(),
    })
    this.persistCoverage(target, entry.snapshot)
    if (machineOpen && !acceptedPage.complete) {
      const fill = Symbol()
      const authorityEpoch = this.authorityEpoch
      entry.fillingWindow = fill
      void entry.inflight?.then(async () => {
        const seen = new Set<string>()
        while (!this.disposed && this.authorityEpoch === authorityEpoch && entry.fillingWindow === fill && this.childStores.getChild(target.directory) === store
          && entry.snapshot.cursor && !entry.snapshot.complete && !seen.has(entry.snapshot.cursor)) {
          const messages = (store.getState().message[target.sessionID] ?? []).filter((message) => !isUndelivered(message, entry.optimistic))
          if (messages.length >= getInitialWindowMaxRecords() || hasInitialTurns(messages)) return
          seen.add(entry.snapshot.cursor)
          await this.loadOlderPage(target, "opening")
        }
      })
    }
  }

  /**
   * Extends a newest-first window backward through the server cursor until
   * `isSatisfied` holds, history is complete, or the window reaches the record
   * ceiling. The ceiling never stops it before the newest prompt: a window
   * without one has no turn to render. Each extension page is sized from the
   * turn density fetched so far, so a long session needs one more round trip,
   * not one per hundred records. Returns null when the read went stale.
   */
  private async extendWindow(
    target: SessionMessageTarget,
    firstPage: FetchedPage,
    goal: { isSatisfied: (window: FetchedPage) => boolean; targetTurns: number },
    isCurrent: () => boolean,
    performance?: LoadPerformanceDetails,
  ): Promise<FetchedPage | null> {
    let window = firstPage
    const visited = new Set<string>()
    let branchRestarts = 0
    while (!window.complete && !window.historyUnavailable && !goal.isSatisfied(window)) {
      const held = window.session.length
      const turns = countUserMessages(window.session)
      const remaining = getInitialWindowMaxRecords() - held
      if (turns > 0 && remaining <= 0) break
      const cursor = window.cursor
      if (!cursor || visited.has(cursor)) break
      visited.add(cursor)
      const estimate = turns > 0
        ? Math.ceil((held * goal.targetTurns * EXTENSION_ESTIMATE_HEADROOM) / turns) - held
        : MAX_MESSAGE_PAGE_SIZE
      const limit = turns > 0 ? Math.max(1, Math.min(estimate, remaining)) : estimate
      const older = await this.fetchPage(target, limit, cursor, "initial-page", performance)
      if (!isCurrent()) return null
      if (older.session.length === 0 && !older.complete) break
      if (window.historyRevision !== undefined && older.historyRevision !== window.historyRevision) {
        branchRestarts += 1
        if (branchRestarts > 2) throw new NativeAgentsRequestError('Session history changed while loading. Reload and retry.', 409, 'NATIVE_HISTORY_CHANGED')
        window = await this.fetchPage(target, getInitialPageSize(), undefined, 'refresh', performance)
        if (!isCurrent()) return null
        visited.clear()
        continue
      }
      window = {
        session: [...older.session, ...window.session],
        partsByMessageID: new Map([...window.partsByMessageID, ...older.partsByMessageID]),
        cursor: older.cursor,
        complete: older.complete,
        historyRevision: window.historyRevision,
        historyUnavailable: older.historyUnavailable,
        metadataComplete: window.metadataComplete === false || older.metadataComplete === false ? false : undefined,
      }
    }
    return window
  }

  private async readSettledIDs(target: SessionMessageTarget, candidates: readonly string[]): Promise<string[]> {
    return candidates.length > 0 ? idsOutsideInbox(candidates, await this.readInbox(target)) : []
  }

  private async readInbox(target: SessionMessageTarget): Promise<readonly PendingInboxMessage[] | null> {
    if (isNativeSessionId(target.sessionID)) return null
    return this.sdk.getSessionInbox?.(target.sessionID, target.directory).catch(() => null) ?? null
  }

  private async reconcilePrefetchedInbox(
    target: SessionMessageTarget,
    entry: LoaderEntry,
    store: { getState: () => DirectoryStore; setState: DirectoryStoreSetter },
  ): Promise<void> {
    const generation = entry.snapshot.generation
    const authorityEpoch = this.authorityEpoch
    const isCurrent = () => (
      !this.disposed
      && this.authorityEpoch === authorityEpoch
      && entry.snapshot.generation === generation
      && this.childStores.getChild(target.directory) === store
    )
    const candidates = inboxCandidateIDs(store.getState().message[target.sessionID] ?? [], entry.optimistic)
    const items = await readOpeningInbox(target.sessionID, entry, store, isCurrent, () => this.readInbox(target))
    const settled = idsOutsideInbox(candidates, items)
    if (settled.length && isCurrent()) return this.refreshTail(target, STALE_HISTORY_TAIL_LIMIT, settled)
  }
  private async fetchPage(
    target: SessionMessageTarget,
    requestedLimit: number,
    cursor?: string,
    caller: "initial-page" | "older" | "refresh" = "initial-page",
    performance?: LoadPerformanceDetails, coldWindow?: boolean,
  ): Promise<FetchedPage> {
    const limit = Math.min(Math.max(1, requestedLimit), MAX_MESSAGE_PAGE_SIZE)
    if (isNativeSessionId(target.sessionID)) return this.fetchNativePage(target, limit, cursor, caller, performance)
    const requestSdk = this.sdk
    const requestRuntimeKey = this.runtimeKey
    const requestEpoch = this.authorityEpoch
    const finishPagePerformance = startSessionLoadPerformanceEvent({
      operation: "session-messages.page",
      caller,
      requestLimit: limit,
      cursorPresent: cursor !== undefined,
    })
    let attempts = 0
    let recordCount = 0
    try {
      const page = await retry(async () => {
        attempts += 1
        if (this.sdk !== requestSdk || this.runtimeKey !== requestRuntimeKey || this.authorityEpoch !== requestEpoch) {
          throw new RuntimeContextChangedError()
        }
        return requestSdk.getSessionMessages(target.sessionID, { limit, cursor, partShells: true, coldWindow }, target.directory)
      })
      const records = page.items.filter((record) => Boolean(record?.info?.id))
      recordCount = records.length
      if (performance) performance.recordCount += recordCount
      const session = records.map((record) => record.info).reverse()
      const partsByMessageID = new Map<string, Part[]>()
      for (const record of records) {
        partsByMessageID.set(record.info.id, filterIdentifiedParts(record.parts ?? []))
      }
      const nextCursor = page.cursor?.next
      finishPagePerformance("complete", { retryCount: Math.max(0, attempts - 1), recordCount })
      return { session, partsByMessageID, cursor: nextCursor, complete: !nextCursor }
    } catch (error) {
      finishPagePerformance("error", { retryCount: Math.max(0, attempts - 1), recordCount })
      throw error
    } finally {
      if (performance) performance.retryCount += Math.max(0, attempts - 1)
    }
  }

  private async fetchNativePage(
    target: SessionMessageTarget,
    limit: number,
    before: string | undefined,
    caller: "initial-page" | "older" | "refresh",
    performance?: LoadPerformanceDetails,
  ): Promise<FetchedPage> {
    const finishPagePerformance = startSessionLoadPerformanceEvent({
      operation: "session-messages.page",
      caller,
      requestLimit: limit,
      cursorPresent: before !== undefined,
    })
    const requestRuntimeKey = this.runtimeKey
    const requestEpoch = this.authorityEpoch
    let attempts = 0
    let recordCount = 0
    try {
      const page = await retry(() => {
        attempts += 1
        if (this.runtimeKey !== requestRuntimeKey) throw new Error("Session message loader runtime changed")
        return this.loadNativeMessages({
          sessionID: target.sessionID,
          directory: target.directory,
          limit,
          before,
          expectedRuntimeKey: requestRuntimeKey,
        })
      })
      if (this.runtimeKey !== requestRuntimeKey || this.authorityEpoch !== requestEpoch) throw new RuntimeContextChangedError()
      this.holdNativeChildSessions(target.directory, page.childSessions)
      const session = sortMessagesChronologically(page.records.map((record) => record.info))
      const partsByMessageID = new Map(page.records.map((record) => [record.info.id, filterIdentifiedParts(record.parts)] as const))
      recordCount = session.length
      finishPagePerformance("complete", { retryCount: Math.max(0, attempts - 1), recordCount })
      return { session, partsByMessageID, cursor: page.cursor ?? undefined, complete: page.complete, metadataComplete: page.metadataComplete, historyRevision: page.historyRevision, historyUnavailable: page.historyUnavailable }
    } catch (error) {
      finishPagePerformance("error", { retryCount: Math.max(0, attempts - 1), recordCount })
      throw error
    } finally {
      if (performance) {
        performance.retryCount += Math.max(0, attempts - 1)
        performance.recordCount += recordCount
      }
    }
  }

  // Subagent sessions of a native session are not listed by its backend; its
  // history names them. They join the directory's session list so the task
  // part can open them.
  private holdNativeChildSessions(directory: string, childSessions: Session[]): void {
    if (childSessions.length === 0) return
    const store = this.childStores.ensureChild(directory, { bootstrap: false })
    const current = store.getState().session
    const byId = new Map(current.map((session) => [session.id, session] as const))
    let changed = false
    for (const child of childSessions) {
      const existing = byId.get(child.id)
      if (existing && existing.time.updated >= child.time.updated) continue
      byId.set(child.id, child)
      changed = true
    }
    if (!changed) return
    const sessions = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    store.setState({ session: sessions, limit: Math.max(sessions.length, store.getState().limit) })
  }

  private commitPage(
    target: SessionMessageTarget,
    entry: LoaderEntry,
    store: { getState: () => DirectoryStore; setState: DirectoryStoreSetter },
    page: FetchedPage,
    mode: "merge" | "prepend" | "replace" | "initial",
    isCurrent: () => boolean,
    heldBeforeRead: ReadonlyMap<string, number> = new Map(),
    settled: readonly string[] = [],
  ): { messages: Message[] } | null {
    if (!isCurrent()) return null
    const current = store.getState()
    const echoed = withoutEchoedOptimisticRecords(current, target.sessionID, page, entry.optimistic)
    const branchChanged = page.historyRevision !== undefined && page.historyRevision !== (entry.nativeHistoryRevision ?? 0)
    if (page.historyRevision !== undefined && entry.nativeHistoryRevision !== null && page.historyRevision < entry.nativeHistoryRevision) {
      throw new NativeAgentsRequestError('Session history changed while loading. Reload and retry.', 409, 'NATIVE_HISTORY_CHANGED')
    }
    const waiting = withoutUndeliveredOutsidePage(echoed, target.sessionID, page, settled)
    let state = mode === "replace"
      ? withoutHistoryOutsideWindow(waiting, target.sessionID, page, entry.optimistic, heldBeforeRead)
      : waiting
    if (branchChanged) {
      const kept = (waiting.message[target.sessionID] ?? []).filter((message) => entry.optimistic.has(message.id))
      const part = { ...waiting.part }
      for (const message of waiting.message[target.sessionID] ?? []) if (!entry.optimistic.has(message.id)) delete part[message.id]
      state = { ...waiting, message: { ...waiting.message, [target.sessionID]: kept }, part }
    }
    if (page.historyRevision !== undefined) entry.nativeHistoryRevision = page.historyRevision
    let pageForCommit = page
    if (page.metadataComplete === false) {
      const previousByID = new Map((state.message[target.sessionID] ?? []).map((message) => [message.id, message]))
      const enrichedSession = page.session.map((incoming) => {
        let info = incoming
        const previous = previousByID.get(info.id)
        if (info.role === 'assistant' && previous?.role === 'assistant') {
          info = {
            ...info,
            tokens: info.tokens ?? previous.tokens,
            contextWindow: info.contextWindow ?? previous.contextWindow,
            contextCompaction: info.contextCompaction ?? previous.contextCompaction,
          }
          if (!info.modelID) {
            info = { ...info, modelID: previous.modelID, variant: info.variant ?? previous.variant, agent: previous.agent }
          }
        }
        return info
      })
      const enrichedPartsByMessageID = new Map<string, Part[]>()
      for (const [messageID, rawParts] of page.partsByMessageID) {
        const previousParts = new Map((state.part[messageID] ?? []).map((part) => [part.id, part]))
        enrichedPartsByMessageID.set(messageID, rawParts.map((part) => {
          const old = previousParts.get(part.id)
          if (part.type !== 'tool' || old?.type !== 'tool' || part.state.status === 'pending' || old.state.status === 'pending') return part
          const metadata = { ...part.state.metadata }
          let changed = false
          for (const key of ['questionAnswers', 'questionStatus', 'questionResponse', 'nativeQuestionKind', 'nativePlanCallID']) {
            if (metadata[key] === undefined && old.state.metadata?.[key] !== undefined) {
              metadata[key] = old.state.metadata[key]
              changed = true
            }
          }
          return changed ? { ...part, state: { ...part.state, metadata } } : part
        }))
      }
      pageForCommit = { ...page, session: enrichedSession, partsByMessageID: enrichedPartsByMessageID }
    }
    const materialized = materializeFetchedSessionPage(state, target.sessionID, pageForCommit, entry.optimistic, mode)
    if (!isCurrent()) return null
    const messagesChanged = materialized.message !== current.message
    const partsChanged = materialized.part !== current.part
    if (messagesChanged || partsChanged) {
      store.setState({
        ...(messagesChanged ? { message: materialized.message } : {}),
        ...(partsChanged ? { part: materialized.part } : {}),
      })
    }
    return { messages: materialized.messages }
  }

  private persistCoverage(target: SessionMessageTarget, state: SessionMessageLoadState): void {
    if (!state.resolved) return
    setSessionPrefetch({
      directory: target.directory,
      sessionID: target.sessionID,
      limit: state.limit,
      cursor: state.cursor,
      complete: state.complete,
      at: state.updatedAt,
      runtimeKey: this.runtimeKey,
    })
  }
}

type DirectoryStoreSetter = (
  partial: Partial<DirectoryStore> | ((state: DirectoryStore) => Partial<DirectoryStore> | DirectoryStore),
) => void

let imperativeLoader: SessionMessageLoader | null = null

export function setImperativeSessionMessageLoader(loader: SessionMessageLoader | null): void {
  imperativeLoader = loader
}

export function getImperativeSessionMessageLoader(): SessionMessageLoader | null {
  return imperativeLoader
}
