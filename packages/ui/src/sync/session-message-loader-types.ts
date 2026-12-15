import type { MessagePage, OpenCodeClient, PendingInboxMessage } from '@/lib/opencode/client';
import type { DirectoryStore } from "./child-store"
import type { OptimisticItem } from "./optimistic"
import type { OpeningInboxRead } from "./session-opening-inbox"
import type { NativeMessagePage } from "@/lib/api/types"

export type SessionMessageTarget = {
  directory: string
  sessionID: string
}

export type SessionMessageLoadKind = "initial" | "older" | "refresh" | "prefetch"
export type SessionMessageLoadStatus = "idle" | "loading" | "ready" | "error"
export type SessionMessageEnsureOptions = {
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

export type LoaderEntry = {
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

export type LoadPerformanceDetails = {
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

export type LoaderConfiguration = {
  sdk: SessionMessagePageSource
  runtimeKey: string
  authority?: OpenCodeClient
}

export type LoadNativeMessages = (params: {
  sessionID: string
  directory: string
  limit: number
  before?: string
  expectedRuntimeKey: string
}) => Promise<NativeMessagePage>

/** OpenCode's first connection of the page (`openCodeStartupSignal`). */
export type OpenCodeStartupSignal = {
  isStarting(): boolean
  /** Resolves on the first connection; rejects when OpenCode does not come up. */
  waitForConnection(): Promise<void>
}

export type DirectoryStoreSetter = (
  partial: Partial<DirectoryStore> | ((state: DirectoryStore) => Partial<DirectoryStore> | DirectoryStore),
) => void
