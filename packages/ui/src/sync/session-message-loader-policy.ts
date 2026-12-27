import type { SessionMessageLoadState } from "./session-message-loader-types"
import { OpencodeApiError } from '@/lib/opencode/client';
import { isVSCodeRuntime } from "@/lib/desktop"
import { isMobileSurfaceRuntime } from "@/lib/runtimeSurface"
import { NativeAgentsRequestError } from "@/lib/native-agents/errors"

// One agent turn can span well over a hundred tool steps, so the first
// request is sized to hold a long last turn without a follow-up read.
const INITIAL_MESSAGE_PAGE_SIZE = 100
const CONSTRAINED_INITIAL_MESSAGE_PAGE_SIZE = 50
// Cold navigation extends the first page backward through the cursor until
// INITIAL_USER_TURNS prompts are present or this many records are held. The
// ceiling never stops it before the newest prompt. Nothing already downloaded
// is requested again.
const INITIAL_WINDOW_MAX_RECORDS = 300
const CONSTRAINED_INITIAL_WINDOW_MAX_RECORDS = 200
const STALE_HISTORY_RETRY_BASE_MS = 2_000
const STALE_HISTORY_RETRY_MAX_MS = 30_000
const STALE_HISTORY_RETRY_PERMANENT_MS = 60_000

export const isConstrainedRuntime = () => isVSCodeRuntime() || isMobileSurfaceRuntime()
export const getInitialPageSize = () => isConstrainedRuntime()
  ? CONSTRAINED_INITIAL_MESSAGE_PAGE_SIZE
  : INITIAL_MESSAGE_PAGE_SIZE
export const getInitialWindowMaxRecords = () => isConstrainedRuntime()
  ? CONSTRAINED_INITIAL_WINDOW_MAX_RECORDS
  : INITIAL_WINDOW_MAX_RECORDS

export const computeStaleRefreshRetryDelayMs = (error: Error, failures: number): number => {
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

export const createDefaultState = (generation = 0): SessionMessageLoadState => ({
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
