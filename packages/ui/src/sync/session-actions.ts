import { settleBlockingRequest, useGlobalBlockingRequestsStore } from './global-blocking-requests';
import { formReplacedError, watchFormReplacement } from './form-replacement';
import {
  compact,
  partIds,
  type FilePart,
  type FormRequest,
  type Message,
  type Metadata,
  type ModelSelection,
  type Part,
  type PermissionRequest,
  type Session,
  type SyntheticMessage,
  type TextPart,
  type UserMessage,
} from "@/lib/opencode/model"
import { compactHistoryFile, historyFilesForDraft } from "@/lib/opencode/history-image"
import { ascendingId } from "@/lib/opencode/ids"
import { withSessionMetadata } from "@/lib/opencode/projection"
import { assertRevertRestoresSafe, clearWithoutFileRestore, clearDescendantReverts, descendantRevertCutoff, planRevertTree, readRevertMode, revertTurns, stageDescendantReverts, stageRevertRemovingFolders, type RevertTurn } from "./revert-stage"
import { attachmentBasename, withMissingCitations } from "@/lib/attachmentIdentity"
import { isAutoModel } from "@/lib/routing/autoModel"
import { Binary } from "./binary"
import { dropSessionCaches } from "./session-cache"
import { readForkMessages, updateSessionMetadataFromCurrent } from "./session-metadata-helpers"
import { findLastCompletedTurnMessageId, forkAtTranscriptCut, readLastCompletedTurnCut, transcriptCutAfterMessage, transcriptCutForMessage } from "./transcript-cut"
import { useSessionUIStore, type SendMessageOptions, type SentMessage } from "./session-ui-store"
import { sessionReadDirectory } from "./session-read-directory"
import { useSelectionStore } from "./selection-store"
import {
  noteLocalFormCancelled,
  noteLocalFormReplied,
  submitRecoveredAnswer,
  type RecoveredQuestion,
  DEFERRED_ANSWER_LEAD_IN,
  DEFERRED_QUESTION_NOTE,
  deferredAnswerMetadata,
  formReleaseKey,
  formToolLink,
  formTurnHold,
  isWaitingQuestionCall,
  noteFormToolReleased,
  useRecoverableQuestionsStore,
} from "./recoverable-questions"
import { isSessionModelChosen, resolveCheckedSendSelection } from "./session-selection"
import { useInputStore } from "./input-store"
import type { ChildStoreManager } from "./child-store"
import { blockingRequestKey, computeSendDismissableSubtreeIds, computeSubtreeIds, createRequestAncestry, isSendDismissableChild } from "./scoped-blocking-requests"
import { findLiveSession as findLiveSessionInStates } from "./live-aggregate"
import { isSessionAdmitted } from "./session-admission"
import type { State } from "./types"
import { withUserWorkTitle } from "@/lib/sessionWorkTitle"
import { opencodeClient, type SyntheticContextInput } from "@/lib/opencode/client"
import { findMessagePageItem } from "@/lib/opencode/messagePaging"
import { toJsonRecord } from "@/lib/opencode/json"
import { mergeSessionDirectoryMetadata, resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { loadSessionChildren, loadSessionLineage } from "./session-lineage-loader"
import { readDescendantSessions, type DescendantSession } from "./session-descendants"
import { findWorktreeHoldingDirectory } from "@/lib/worktrees/worktreePaths"
import { useMessageQueueStore, createMessageQueueTarget } from "@/stores/messageQueueStore"
import { followSessionTabMove } from "@/lib/sessionTabs"
import { useSessionFoldersStore } from "@/stores/useSessionFoldersStore"
import { readGlobalSessionLineage } from "@/stores/sessionLineage"
import { isRestorableOnItsOwn } from "./session-restore-rule"
import { useConfigStore } from "@/stores/useConfigStore"
import { waitForOpenCodeStartup } from "./opencode-startup-gate"
import { registerSessionDirectory, getDirectoryState, getAllSyncSessionMap } from "./sync-refs"
import { useGlobalSessionStatusStore, setGlobalSessionStatus } from "./global-session-status"
import { recordSendFailure } from "./send-failure-log"
import { draftFromContextPayload, readContextPart, type ContextCarrierPart } from "@/lib/messages/contextParts"
import { restorePageReferences } from "./restore-page-references"
import { contextCarriersForMessage } from "./user-message-history"
import { useInlineCommentDraftStore, type InlineCommentDraftTarget } from "@/stores/useInlineCommentDraftStore"
import { getStaleRunningToolMessageID, materializeSessionSnapshots } from "./materialization"
import { sessionEvents } from "@/lib/sessionEvents"
import { fileTreeChanges } from "@/lib/fileTreeChanges"
import {
  getOriginalSessionID,
  getSessionMetadata,
  isReviewSession,
  withoutReviewSessionLink,
  type SessionMetadataRecord,
} from "@/lib/sessionReviewMetadata"
import { withContextObligatoryMessage, type ContextObligatoryMessage } from "@/lib/contextObligatoryMessages"
import { getBtwOriginalSessionID, getBtwSessionID, isBtwSession, withoutBtwSessionLink } from "@/lib/sessionBtwMetadata"
import { type LinkedIssue } from "@/lib/linkedIssues"
import { type SessionWork } from "@/lib/sessionWorkMetadata"
import { closesWorkOnPin, withSessionPinChange, withUserWorkState } from "@/lib/pinnedInWork"
import { getImperativeSessionMessageLoader } from "./session-message-loader"
import { cleanupPersistedSessionState } from "./session-deletion-cleanup"
import {
  buildMetadataMergePatch,
  requestSessionArchiveBatch,
  requestSessionLinksUpdate,
  requestSessionMetadataUpdate,
  requestSessionUnarchiveBatch,
  type SessionArchiveStamp,
} from "./session-archive-batch"
import { registerBulkArchiveEchoes, releaseBulkArchiveEchoes } from "./bulk-archive-echo"
import { markSessionUnreadSeen } from "./session-unread"
import { captureRuntimeInstance, getRuntimeEndpointGeneration, getRuntimeKey, RuntimeContextChangedError } from "@/lib/runtime-switch"
import { isCachedTranscriptRecord, openSessionMessages } from "./transcript-cache-sync"
import { markDefiniteTransportFailure } from "@/lib/relay/transport-error"
import { getErrorStatus, isAmbiguousSendFailure } from "./send-failure-classification"
import { isFormGoneError, isPermissionRequestNotFoundError, isRequestSettledError } from "./form-request-error"
import { ConnectionLostError } from "./connection-lost-error"
import { watchLiveReconnection } from "./live-reconnection"
import { noteSessionMoveEvent, requestSessionMove } from "./session-move-confirmation"
import { promoteRestoredSessionOrdering } from "./session-ordering"
import { normalizePath } from "@/lib/pathNormalization"
import { createOptimisticRollbackPatch, createOptimisticUserMessage, isUnechoedOptimistic, mergeMessages, shouldMarkBusyFromIdle } from "./optimistic"
import { trackPromptInFlight } from "./prompts-in-flight"
import { messagesBefore, messagesFrom } from "./message-ordering"
import { deleteChatDirectory } from "@/lib/chatDirectories"
import { createChatDraftIdentity, type ChatDraftIdentity } from "@/lib/chatDraftPersistence"
import { LOCATION_SCOPED_FORM_SESSION_ID } from "./location-scoped-forms"
import { cancelSessionTitleGeneration } from "./session-title-generation"
import { mapRowsWhileHidden, whileRowsHidden, writeShownMetadata, writeShownTitle } from "./session-optimistic-edits"
import { recordSessionActionFailure } from "./session-action-failures"
import { applyForkInheritance } from "@/lib/sessionForkInheritance"
import { getSessionGoal } from "@/lib/sessionGoalMetadata"
import { fetchGoalObjectiveContent, writeGoalObjectiveFile } from "@/lib/goalObjectiveFiles"
import { isVSCodeRuntime } from "@/lib/desktop"
import { nativeAgentConfigurationOf, type NativeAgentConfigurationWrite } from "@/lib/native-agents/combinations"
import { captureAgentCombinationDraft, useAgentCombinationDrafts, type AgentCombinationDraftSnapshot } from "@/lib/native-agents/combination-drafts"
import { shouldSkipStaleSessionEvent } from "./session-event-freshness"
import { clearPersistedSessionNavigation } from "./session-navigation"
import { clearSessionNativeChecklist } from "./session-native-checklist"
import { clearSessionNativePlan } from "./session-native-plan"
import { clearSessionNativeTodos } from "./session-native-todos"
import { clearSessionNativeTaskDetails } from "./session-background-tasks"
import { getRegisteredRuntimeAPIs } from "@/contexts/runtimeAPIRegistry"
import type { NativeCompactRequest, NativePromptRequest, NativeSessionSelection, NativeSessionCreate } from "@/lib/api/types"
import { traitsOf } from "@/lib/locations/traits"
import { NativeAgentsRequestError, NativeAgentsUnsupportedError } from "@/lib/native-agents/errors"
import { isNativeSessionId, nativeBackendOfSessionId, nativeBackendOfProviderId, unifiedNativeSessionState, type NativeBackend } from "@/lib/native-agents/ids"
import { supportsUnifiedNativeBackend } from "@/lib/native-agents/capabilities"
import { nativeAgentOf } from "./native-send"
import { nativeQuestionAnswers } from "@/lib/native-agents/forms"
import { insertLiveSession, mirrorSessionIntoKnownStores, mirrorSessionIntoLiveStores, sessionMutationPatch, sessionsMutationPatch, setLiveSessionStores } from "./live-session-writes"
import { fetchRecentSendConfirmationRecords as confirmOpenCodeSend, reconcileConfirmedSendStatus, watchAppBackground } from "./send-confirmation"

const MESSAGE_REFETCH_LIMIT = 100
const UNCONFIRMED_SEND_FIRST_CHECK_MS = 10_000

const UNCONFIRMED_SEND_CHECK_BACKOFF_MS = 10_000

const UNCONFIRMED_SEND_MAX_WAIT_MS = 3 * 60_000

let _childStores: ChildStoreManager | null = null
let _getDirectory: () => string = () => ""
let _actionGeneration = 0

let _enqueueSessionMaterialization: ((directory: string, sessionID: string, messageID: string) => void) | null = null
type OptimisticAddInput = { sessionID: string; directory?: string | null; message: Message; parts: Part[] }
type OptimisticRemoveInput = { sessionID: string; directory?: string | null; messageID: string }
type OptimisticConfirmInput = OptimisticRemoveInput

let _optimisticAdd: ((input: OptimisticAddInput) => void) | null = null
let _optimisticRemove: ((input: OptimisticRemoveInput) => void) | null = null
let _optimisticConfirm: ((input: OptimisticConfirmInput) => void) | null = null
let _optimisticAdmit: ((input: OptimisticConfirmInput) => void) | null = null

export type UnconfirmedSendRollback = {
  runtimeKey: string
  sessionId: string
  messageId: string
  directory: string | null
  content: string
}

export class UnconfirmedSendError extends Error {
  readonly sendMayHaveBeenAccepted = true
  readonly sessionId: string
  readonly messageId: string
  readonly directory: string | null

  constructor(sessionId: string, messageId: string, directory: string | null) {
    super("The message may still have been accepted; its send outcome could not be confirmed.")
    this.name = "UnconfirmedSendError"
    this.sessionId = sessionId
    this.messageId = messageId
    this.directory = directory
  }
}

export function isUnconfirmedSendError(error: unknown): error is UnconfirmedSendError {
  return error instanceof UnconfirmedSendError
}

export type UnconfirmedSendEntry = {
  runtimeKey: string
  sessionId: string
  messageId: string
  directory: string | null
  content: string
  startedAt: number
  attempts: number
}

const unconfirmedSendTimers = new Map<string, ReturnType<typeof setTimeout>>()

const unconfirmedSendRollbackListeners = new Set<(rollback: UnconfirmedSendRollback) => void>()

const unconfirmedSendKey = (sessionId: string, messageId: string) => `${sessionId}\u0000${messageId}`

export function onUnconfirmedSendRollback(listener: (rollback: UnconfirmedSendRollback) => void): () => void {
  unconfirmedSendRollbackListeners.add(listener)
  return () => {
    unconfirmedSendRollbackListeners.delete(listener)
  }
}

export function resetUnconfirmedSendState(): void {
  for (const timer of unconfirmedSendTimers.values()) clearTimeout(timer)
  unconfirmedSendTimers.clear()
  unconfirmedSendRollbackListeners.clear()
}

function invalidateSessionLoads(sessionId: string, directories: Iterable<string | null | undefined>): void {
  const loader = getImperativeSessionMessageLoader()
  if (!loader) return
  for (const directory of new Set(directories)) {
    if (directory) loader.invalidateSession({ directory, sessionID: sessionId })
  }
}

const wait = (ms: number) => new Promise((resolve) => globalThis.setTimeout(resolve, ms))

export function setActionRefs(
  childStores: ChildStoreManager,
  getDirectory: () => string,
  enqueueSessionMaterialization?: (directory: string, sessionID: string, messageID: string) => void,
) {
  const runtimeRefsChanged = _childStores !== childStores
  _childStores = childStores
  setLiveSessionStores(childStores)
  _getDirectory = getDirectory
  if (runtimeRefsChanged) _actionGeneration += 1
  _enqueueSessionMaterialization = enqueueSessionMaterialization ?? null
}

export function setOptimisticRefs(
  add: (input: OptimisticAddInput) => void,
  remove: (input: OptimisticRemoveInput) => void,
  confirm?: (input: OptimisticConfirmInput) => void,
  admit?: (input: OptimisticConfirmInput) => void,
) {
  _optimisticAdd = add
  _optimisticRemove = remove
  _optimisticConfirm = confirm ?? null
  _optimisticAdmit = admit ?? null
}

function dirStore() {
  if (!_childStores) throw new Error("Child stores not initialized")
  const d = _getDirectory()
  if (!d) throw new Error("No current directory")
  return _childStores.ensureChild(d)
}

function dirStoreForDirectory(directory: string) {
  if (!_childStores) throw new Error("Child stores not initialized")
  if (!directory) throw new Error("No directory")
  return _childStores.ensureChild(directory)
}

export function dirStoreForSession(sessionId: string): { store: DirectoryStoreApi; directory?: string } {
  const directory = sessionReadDirectory(sessionId, getSessionDirectory(sessionId) ?? null)
  return directory ? { store: dirStoreForDirectory(directory), directory } : { store: dirStore(), directory: dir() }
}

export function getSessionLastAssistantModel(sessionId: string): { providerID: string; modelID: string } | null {
  try {
    const { store } = dirStoreForSession(sessionId)
    const messages = store.getState().message[sessionId]
    if (!messages) return null
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const info = messages[i]
      if (info?.role === "assistant" && info.providerID && info.modelID) {
        return { providerID: info.providerID, modelID: info.modelID }
      }
    }
    return null
  } catch {
    return null
  }
}

function moveRecordEntries<T>(
  source: Record<string, T>,
  destination: Record<string, T>,
  keys: Iterable<string>,
): { source: Record<string, T>; destination: Record<string, T> } {
  let nextSource = source
  let nextDestination = destination

  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    if (nextSource === source) nextSource = { ...source }
    if (nextDestination === destination) nextDestination = { ...destination }
    nextDestination[key] = source[key]
    delete nextSource[key]
  }

  return { source: nextSource, destination: nextDestination }
}

function reconcileSessionMove(
  session: Session,
  sourceDirectory: string,
  destinationDirectory: string,
): Session {
  const stores = _childStores
  const sourceStore = stores?.getChild(sourceDirectory)
  const destinationStore = stores?.ensureChild(destinationDirectory, { bootstrap: false })
  const sourceState = sourceStore?.getState()
  const destinationState = destinationStore?.getState()
  const liveSession = sourceState?.session.find((candidate) => candidate.id === session.id)
  const adoptedSession = liveSession
    ? undefined
    : destinationState?.session.find((candidate) => candidate.id === session.id)
  const movedSession: Session = {
    ...(adoptedSession ?? mergeSessionDirectoryMetadata(session, liveSession)),
    directory: destinationDirectory,
  }

  if (!destinationStore || !destinationState || sourceStore === destinationStore) {
    return movedSession
  }

  const destinationSessionIndex = destinationState.session.findIndex((candidate) => candidate.id === session.id)
  const insertsSession = destinationSessionIndex === -1 && !movedSession.time?.archived
  const destinationSessions = [...destinationState.session]
  if (insertsSession) destinationSessions.push(movedSession)
  else if (destinationSessionIndex !== -1) destinationSessions[destinationSessionIndex] = movedSession
  const destinationTotal = insertsSession ? destinationState.sessionTotal + 1 : destinationState.sessionTotal

  if (!sourceStore || !sourceState) {
    destinationStore.setState({ session: destinationSessions, sessionTotal: destinationTotal })
    return movedSession
  }

  const sourceContainsSession = sourceState.session.some((candidate) => candidate.id === session.id)
  const status = moveRecordEntries(sourceState.session_status, destinationState.session_status, [session.id])
  const permissions = moveRecordEntries(sourceState.permission, destinationState.permission, [session.id])
  const forms = moveRecordEntries(sourceState.form, destinationState.form, [session.id])
  const messages = moveRecordEntries(sourceState.message, destinationState.message, [session.id])
  const messageIds = sourceState.message[session.id]?.map((message) => message.id) ?? []
  const parts = moveRecordEntries(sourceState.part, destinationState.part, messageIds)

  sourceStore.setState({
    session: sourceState.session.filter((candidate) => candidate.id !== session.id),
    sessionTotal: sourceContainsSession ? Math.max(0, sourceState.sessionTotal - 1) : sourceState.sessionTotal,
    session_status: status.source,
    permission: permissions.source,
    form: forms.source,
    message: messages.source,
    part: parts.source,
    ...sessionMutationPatch(sourceState, session.id, true),
  })
  destinationStore.setState({
    session: destinationSessions,
    sessionTotal: destinationTotal,
    session_status: status.destination,
    permission: permissions.destination,
    form: forms.destination,
    message: messages.destination,
    part: parts.destination,
    ...sessionMutationPatch(destinationState, session.id, false),
  })

  return movedSession
}

export async function moveSessionToDirectory(
  session: Session,
  sourceDirectory: string,
  destinationDirectory: string,
  isCurrent?: () => boolean,
): Promise<string> {
  const confirmed = await requestSessionMove(session.id, () => opencodeClient.moveSession(session.id, destinationDirectory, { fromDirectory: sourceDirectory }))

  if ((isCurrent && !isCurrent()) || confirmed) return confirmed ?? destinationDirectory

  return relocateSession(session, sourceDirectory, destinationDirectory).directory
}

export function adoptSessionMove(sessionId: string, sourceDirectory: string, destinationDirectory: string): void {
  const session = _childStores?.getChild(sourceDirectory)?.getState().session.find((candidate) => candidate.id === sessionId)
    ?? _childStores?.getChild(destinationDirectory)?.getState().session.find((candidate) => candidate.id === sessionId)
    ?? useGlobalSessionsStore.getState().entityById.get(sessionId)
  if (!session) return
  noteSessionMoveEvent(sessionId, destinationDirectory)
  relocateSession(session, sourceDirectory, destinationDirectory)
}

function withNewRequests<T extends { id: string }>(current: T[], incoming: T[] | undefined) {
  const added = incoming?.filter((request) => !current.some((existing) => existing.id === request.id)) ?? []
  return added.length > 0 ? [...current, ...added] : current
}

function dropSessionLiveStateOutside(sessionId: string, ownerDirectory: string): void {
  const stores = _childStores
  const owner = stores?.getChild(ownerDirectory)
  if (!stores || !owner) return
  let permissions = owner.getState().permission[sessionId] ?? []
  let forms = owner.getState().form[sessionId] ?? []
  for (const store of stores.children.values()) {
    if (store === owner) continue
    const state = store.getState()
    const holdsSession = [state.message, state.session_status, state.permission, state.form]
      .some((record) => Object.prototype.hasOwnProperty.call(record, sessionId))
      || Object.values(state.part).some((parts) => parts?.some((part) => part.sessionID === sessionId))
    if (!holdsSession) continue
    permissions = withNewRequests(permissions, state.permission[sessionId])
    forms = withNewRequests(forms, state.form[sessionId])
    const draft = {
      message: { ...state.message },
      part: { ...state.part },
      session_status: { ...state.session_status },
      permission: { ...state.permission },
      form: { ...state.form },
    }
    dropSessionCaches(draft, [sessionId])
    store.setState(draft)
  }
  const ownerState = owner.getState()
  if (permissions.length > 0 && permissions !== ownerState.permission[sessionId]) {
    owner.setState({ permission: { ...ownerState.permission, [sessionId]: permissions } })
  }
  if (forms.length > 0 && forms !== ownerState.form[sessionId]) {
    owner.setState({ form: { ...ownerState.form, [sessionId]: forms } })
  }
}

function relocateSession(session: Session, sourceDirectory: string, destinationDirectory: string): Session {
  invalidateSessionLoads(session.id, [sourceDirectory, destinationDirectory])
  const moved = reconcileSessionMove(session, sourceDirectory, destinationDirectory)
  dropSessionLiveStateOutside(session.id, destinationDirectory)
  registerSessionDirectory(session.id, destinationDirectory)
  const ui = useSessionUIStore.getState()
  ui.setSessionDirectory(session.id, destinationDirectory)
  const destinationWorktree = findWorktreeHoldingDirectory(
    [...ui.availableWorktreesByProject.values()].flat(),
    destinationDirectory,
  )
  ui.setWorktreeMetadata(session.id, destinationWorktree ?? null, destinationDirectory)
  useSessionFoldersStore.getState().followSessionMove(session.id, destinationDirectory, destinationWorktree?.path ?? null)
  useGlobalSessionsStore.getState().upsertSession(moved)
  const queueTarget = createMessageQueueTarget(session.id, destinationDirectory)
  if (queueTarget) useMessageQueueStore.getState().followSessionMove(queueTarget, sourceDirectory)
  followSessionTabMove(session.id, destinationDirectory)
  return moved
}

function dir() {
  return _getDirectory() || undefined
}

function connectionLostError(): ConnectionLostError {
  const { hasEverConnected, lastDisconnectReason } = useConfigStore.getState()
  return new ConnectionLostError({ reason: lastDisconnectReason || null, everConnected: hasEverConnected })
}

const CONNECTION_GRACE_MS = 3000
export async function waitForConnectionOrThrow(): Promise<void> {
  const isCurrentRuntime = captureRuntimeInstance()
  await waitForOpenCodeStartup()
  if (useConfigStore.getState().isConnected) return
  const deadline = Date.now() + CONNECTION_GRACE_MS
  const { reconnected, stop } = watchLiveReconnection(isCurrentRuntime)
  try {
    while (Date.now() < deadline) {
      const probe = useConfigStore.getState().probeConnection({ timeoutMs: deadline - Date.now() })
      if (await Promise.race([reconnected, probe])) return
      if (await Promise.race([reconnected, wait(Math.max(0, Math.min(100, deadline - Date.now()))).then(() => false)])) return
    }
  } finally {
    stop()
  }
  throw connectionLostError()
}


export { compactSession } from "./compact-session"

type SessionListSnapshot = {
  directory: string
}

type DirectoryStoreApi = ReturnType<ChildStoreManager["ensureChild"]>

export type SessionLiveActivity = "unknown" | "idle" | "active"

export function getSessionLiveActivity(sessionId: string): SessionLiveActivity {
  const stores = _childStores

  if (stores) {
    for (const [, store] of stores.children) {
      const status = store.getState().session_status?.[sessionId]
      if (status && status.type !== "idle") return "active"
    }
  }

  if (useGlobalSessionStatusStore.getState().statusById.has(sessionId)) return "active"

  if (!stores) return "unknown"
  return hasAuthoritativeIdleCoverage(sessionId, stores) ? "idle" : "unknown"
}

function hasAuthoritativeIdleCoverage(sessionId: string, stores: ChildStoreManager): boolean {
  const directory = useSessionUIStore.getState().getDirectoryForSession(sessionId)
    ?? resolveKnownSessionDirectory(sessionId)
    ?? findSessionDirectoryInChildStores(sessionId)
  if (!directory) return false
  const state = stores.getChild(directory)?.getState()
  return (state?.sessionStatusReady === true && !state.sessionStatusInvalidated?.[sessionId])
    || state?.session_status[sessionId]?.type === "idle"
}

function resolveKnownSessionDirectory(sessionId: string): string | null {
  const globalSession = getGlobalSessionSnapshot(sessionId)
  return globalSession ? resolveGlobalSessionDirectory(globalSession) : null
}

export function isSessionBusyNow(sessionId: string): boolean {
  return getSessionLiveActivity(sessionId) === "active"
}

export async function readSessionsLiveActivity(sessionIds: string[], directory: string): Promise<SessionLiveActivity> {
  const activities = sessionIds.map(getSessionLiveActivity)
  if (activities.includes("active")) return "active"
  if (!activities.includes("unknown")) return "idle"

  const activeStatuses = await opencodeClient.getActiveSessionStatuses(directory)
  if (activeStatuses === null) return "unknown"
  return sessionIds.some((id) => activeStatuses[id] || isSessionBusyNow(id)) ? "active" : "idle"
}

const getDescendantSessions = (rootId: string): DescendantSession[] => readDescendantSessions(_childStores, rootId)

async function findSessionMessageById(sessionId: string, messageId: string, directory?: string | null): Promise<Message | null> {
  const found = await findMessagePageItem(sessionId, (item) => item.info.id === messageId, {}, directory)
  return found?.info ?? null
}

async function stageAndReadRevert(sessionId: string, messageId: string, turns: RevertTurn[], directory: string | null | undefined, assertRuntime: () => void, files?: boolean, expectedMessageID?: string): Promise<{ session: Session; staged: NonNullable<Session["revert"]> }> {
  assertRuntime()
  const key = revertKey(sessionId)
  unreconciledReverts.add(key)
  const staged = await stageRevertRemovingFolders(sessionId, messageId, turns, directory, assertRuntime, files, expectedMessageID)
  assertRuntime()
  const session = await opencodeClient.getSession(sessionId, directory)
  assertRuntime()
  unreconciledReverts.delete(key)
  return { session, staged }
}

export function clearStagedRevert(sessionId: string): Promise<void> {
  return runRevertOperation(sessionId, () => clearStagedRevertNow(sessionId))
}

async function clearStagedRevertNow(sessionId: string): Promise<void> {
  const isCurrentRuntime = captureRuntimeInstance()
  const assertRuntime = () => {
    if (!isCurrentRuntime()) throw new Error("Runtime changed while restoring the revert.")
  }
  const { directory } = dirStoreForSession(sessionId)
  if (isNativeSessionId(sessionId)) {
    const session = await requireNativeAgents().unrevert(sessionId, requireNativeDirectory(directory))
    assertRuntime()
    mirrorSessionIntoLiveStores(session, directory)
    useGlobalSessionsStore.getState().upsertSession(session)
    if (directory) sessionEvents.requestGitRefresh({ directory })
    return
  }
  const restoredWithoutFiles = await clearWithoutFileRestore(sessionId, directory, assertRuntime)
  if (restoredWithoutFiles) return mirrorSessionIntoKnownStores(restoredWithoutFiles, directory)
  if (!(await loadSessionChildren([sessionId]))) throw new Error("Could not load the session's subsessions")
  assertRuntime()
  const descendants = getDescendantSessions(sessionId).filter(({ session }) => session.revert)
  await assertRevertRestoresSafe([
    { sessionId, messageId: null, directory },
    ...descendants.map(({ session, directory }) => ({ sessionId: session.id, messageId: null, directory })),
  ], assertRuntime)
  await clearDescendantReverts(descendants, assertRuntime, mirrorSessionIntoKnownStores)
  assertRuntime()
  await opencodeClient.clearRevert(sessionId, directory)
  assertRuntime()
  const cleared = await opencodeClient.getSession(sessionId, directory)
  assertRuntime()
  mirrorSessionIntoKnownStores(cleared, directory)
  if (directory) {
    sessionEvents.requestGitRefresh({ directory })
    fileTreeChanges.unknownChange(directory)
  }
}

type PendingRevert = { rootId: string; runtimeKey: string; affectsDescendants: boolean; promise: Promise<unknown> }
const pendingReverts = new Map<string, PendingRevert>()
const unreconciledReverts = new Set<string>()
const revertReconciliations = new Map<string, { promise: Promise<void>; isCurrent: () => boolean }>()
let revertRevision = 0

function revertKey(sessionId: string): string {
  return JSON.stringify([getRuntimeKey(), sessionId])
}

function pendingRevertsForSession(sessionId: string): PendingRevert[] {
  const direct = pendingReverts.get(revertKey(sessionId))
  const entries = new Set<PendingRevert>()
  if (direct) entries.add(direct)
  for (const entry of new Set(pendingReverts.values())) {
    if (entry.runtimeKey !== getRuntimeKey() || !entry.affectsDescendants || entries.has(entry)) continue
    if (getDescendantSessions(entry.rootId).some(({ session }) => session.id === sessionId)) entries.add(entry)
  }
  return [...entries]
}

export async function waitForPendingRevert(sessionId: string, directory?: string | null): Promise<void> {
  const isCurrentRuntime = captureRuntimeInstance()
  let failure: unknown
  const key = revertKey(sessionId)
  while (true) {
    const pending = pendingRevertsForSession(sessionId)
    if (pending.length > 0) {
      const results = await Promise.allSettled(pending.map((entry) => entry.promise))
      if (!isCurrentRuntime()) throw new Error("Runtime changed while waiting for the revert.")
      const failed = results.find((result) => result.status === "rejected")
      if (failed?.status === "rejected") failure = failed.reason
      continue
    }
    if (unreconciledReverts.has(key)) {
      let reconciliation = revertReconciliations.get(key)
      if (!reconciliation) {
        const revision = revertRevision
        const targetDirectory = directory ?? getSessionDirectory(sessionId)
        const read = Promise.resolve().then(async () => {
          const session = await opencodeClient.getSession(sessionId, targetDirectory)
          if (!isCurrentRuntime()) throw new Error("Runtime changed while reconciling the revert.")
          if (revision !== revertRevision || pendingRevertsForSession(sessionId).length > 0) return
          mirrorSessionIntoKnownStores(session, targetDirectory)
          unreconciledReverts.delete(key)
        })
        const promise = read.finally(() => {
          if (revertReconciliations.get(key)?.promise === promise) revertReconciliations.delete(key)
        })
        reconciliation = { promise, isCurrent: isCurrentRuntime }
        revertReconciliations.set(key, reconciliation)
      }
      try {
        await reconciliation.promise
      } catch (error) {
        if (!isCurrentRuntime()) throw error
        if (reconciliation.isCurrent()) throw error
      }
      if (!isCurrentRuntime()) throw new Error("Runtime changed while reconciling the revert.")
      continue
    }
    if (failure) throw failure
    return
  }
}

export async function commitStagedRevert(sessionId: string, directory?: string | null): Promise<void> {
  if (isNativeSessionId(sessionId)) throw new Error("Native reverts are committed with the next prompt")
  await waitForPendingRevert(sessionId, directory)
  await runRevertOperation(sessionId, async () => {
    if (!(findLiveSession(sessionId) ?? getGlobalSessionSnapshot(sessionId))?.revert) return
    await opencodeClient.commitRevert(sessionId, directory)
  }, false)
}

export function commitSessionRevert(sessionId: string, directory?: string | null): Promise<void> {
  return runRevertOperation(sessionId, () => opencodeClient.commitRevert(sessionId, directory), false)
}

function getGlobalSessionSnapshot(sessionId: string): Session | null {
  const global = useGlobalSessionsStore.getState()
  return [...global.activeSessions, ...global.archivedSessions].find((session) => session.id === sessionId) ?? null
}

export function findLiveSession(sessionId: string): Session | null {
  if (!_childStores) return null
  for (const store of _childStores.children.values()) {
    const session = store.getState().session.find((item) => item.id === sessionId)
    if (session) return session
  }
  return null
}

function withArchivedAt(sessionId: string, archivedAt: number | null): Session | null {
  const known = getGlobalSessionSnapshot(sessionId) ?? findLiveSession(sessionId)
  if (!known) return null
  const time = { ...known.time }
  if (archivedAt === null) delete time.archived
  else time.archived = archivedAt
  return { ...known, time }
}

const toError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)))

function getSessionDirectory(sessionId: string): string | undefined {
  const globalSession = getGlobalSessionSnapshot(sessionId)
  const globalDirectory = globalSession ? resolveGlobalSessionDirectory(globalSession) ?? undefined : undefined
  return globalDirectory
    || findSessionDirectoryInChildStores(sessionId)
    || useSessionUIStore.getState().getDirectoryForSession(sessionId)
    || dir()
}

function findSessionDirectoryInChildStores(sessionId: string): string | null {
  const stores = _childStores
  if (!stores || !sessionId) return null

  for (const [directory, store] of stores.children) {
    const state = store.getState()
    if (
      state.session.some((session) => session.id === sessionId)
      || Object.prototype.hasOwnProperty.call(state.message, sessionId)
      || Object.prototype.hasOwnProperty.call(state.session_status ?? {}, sessionId)
      || Object.prototype.hasOwnProperty.call(state.permission ?? {}, sessionId)
      || Object.prototype.hasOwnProperty.call(state.form ?? {}, sessionId)
    ) {
      return directory
    }
  }

  return null
}

function getSessionReplyDirectory(sessionId?: string): string | undefined {
  const directory = sessionId
    ? useSessionUIStore.getState().getDirectoryForSession(sessionId)
    : null
  return directory ?? dir()
}

export function restoreFilePartsToInput(files: Awaited<ReturnType<typeof historyFilesForDraft>>, target: ChatDraftIdentity | null): void {
  useInputStore.getState().clearAttachedFiles(target)
  for (const file of files) useInputStore.getState().addRestoredAttachment(file, target)
}

export function restoreContextPartsToInput(
  parts: readonly ContextCarrierPart[],
  target: InlineCommentDraftTarget,
): void {
  const store = useInlineCommentDraftStore.getState()
  store.clearDrafts(target)
  for (const part of parts) {
    const payload = readContextPart(part)
    if (!payload) continue
    const draft = draftFromContextPayload(payload)
    if (draft) store.addDraft(target, draft, { written: true })
  }
}

function resolveSessionOwnedDirectory(session: Session): string | null {
  const record = session as Session & {
    directory?: string | null
    project?: { worktree?: string | null } | null
  }
  const raw = typeof record.directory === "string" && record.directory.trim().length > 0
    ? record.directory
    : typeof record.project?.worktree === "string" && record.project.worktree.trim().length > 0
      ? record.project.worktree
      : null
  return raw ? normalizePath(raw) : null
}

function resolveDirectoryForBlockingRequest(
  type: "permission" | "form",
  sessionId: string,
  requestId: string,
): string | null {
  const stores = _childStores
  if (!stores || !requestId) {
    return null
  }

  for (const [directory, store] of stores.children) {
    const state = store.getState()
    const requestMap = type === "permission" ? state.permission : state.form
    if (!requestMap[sessionId]?.some((request) => request.id === requestId)) continue
    const sessionRecord = state.session.find((session) => session.id === sessionId)
    return (sessionRecord && resolveSessionOwnedDirectory(sessionRecord)) || directory
  }

  const sessionDirectory = useSessionUIStore.getState().getDirectoryForSession(sessionId)
  if (sessionDirectory) {
    return sessionDirectory
  }

  return findSessionDirectoryInChildStores(sessionId) ?? useGlobalBlockingRequestsStore.getState().bySession.get(sessionId)?.directory ?? null
}

function recoverStaleBlockingRequest(sessionId: string): void {
  const stores = _childStores
  const enqueue = _enqueueSessionMaterialization
  if (!stores || !enqueue || !sessionId) return

  for (const [directory, store] of stores.children) {
    const state = store.getState()
    if (
      !state.session.some((session) => session.id === sessionId)
      && !Object.prototype.hasOwnProperty.call(state.message, sessionId)
      && !Object.prototype.hasOwnProperty.call(state.session_status ?? {}, sessionId)
      && !Object.prototype.hasOwnProperty.call(state.form ?? {}, sessionId)
    ) {
      continue
    }
    const messageID = getStaleRunningToolMessageID(state, sessionId)
    if (messageID) {
      enqueue(directory, sessionId, messageID)
    }
    return
  }
}

function removeFormRequestFromChildStores(sessionId: string, requestId: string): boolean {
  const stores = _childStores
  if (!stores || !requestId) return false

  let removed = false
  for (const [, store] of stores.children) {
    const current = store.getState().form ?? {}
    let nextForm: typeof current | null = null
    const sessionIds = sessionId ? [sessionId] : Object.keys(current)

    for (const candidateSessionId of sessionIds) {
      const requests = current[candidateSessionId]
      if (!requests?.length) continue

      const nextRequests = requests.filter((request) => request.id !== requestId)
      if (nextRequests.length === requests.length) continue

      nextForm ??= { ...current }
      if (nextRequests.length > 0) {
        nextForm[candidateSessionId] = nextRequests
      } else {
        delete nextForm[candidateSessionId]
      }
      removed = true
    }

    if (nextForm) {
      store.setState({ form: nextForm })
    }
  }

  return removed
}

function restoreFormRequest(store: DirectoryStoreApi, sessionId: string, form: FormRequest): void {
  store.setState((state) => {
    const forms = state.form[sessionId] ?? []
    const result = Binary.search(forms, form.id, (item) => item.id)
    if (result.found) return state
    const next = [...forms]
    next.splice(result.index, 0, form)
    return { form: { ...state.form, [sessionId]: next } }
  })
}

function restorePermissionRequest(store: DirectoryStoreApi, sessionId: string, permission: PermissionRequest): void {
  store.setState((state) => {
    const permissions = state.permission[sessionId] ?? []
    const result = Binary.search(permissions, permission.id, (item) => item.id)
    if (result.found) return state
    const next = [...permissions]
    next.splice(result.index, 0, permission)
    return { permission: { ...state.permission, [sessionId]: next } }
  })
}

function removePermissionRequestFromChildStores(sessionId: string, requestId: string): boolean {
  const stores = _childStores
  if (!stores || !sessionId || !requestId) return false

  let removed = false
  for (const [, store] of stores.children) {
    const current = store.getState().permission ?? {}
    const requests = current[sessionId]
    if (!requests?.length) continue
    const nextRequests = requests.filter((request) => request.id !== requestId)
    if (nextRequests.length === requests.length) continue
    const permission = { ...current }
    if (nextRequests.length) permission[sessionId] = nextRequests
    else delete permission[sessionId]
    store.setState({ permission })
    removed = true
  }

  return removed
}

function getRequestReplyDirectory(
  type: "permission" | "form",
  sessionId: string,
  requestId: string,
): string | undefined {
  return resolveDirectoryForBlockingRequest(type, sessionId, requestId)
    ?? getSessionReplyDirectory(sessionId)
}

function findSessionRecordAnywhere(sessionId: string, directory: string | undefined): Session | undefined {
  return getDirectoryState(directory)?.session.find((session) => session.id === sessionId)
    ?? getAllSyncSessionMap().get(sessionId)
    ?? useGlobalSessionsStore.getState().entityById.get(sessionId)
}

async function resolveBlockingRequestTarget(
  sessionId: string,
  guessedDirectory: string | undefined,
): Promise<{ record: Session | undefined; directory: string | undefined }> {
  if (sessionId === LOCATION_SCOPED_FORM_SESSION_ID) return { record: undefined, directory: guessedDirectory }
  let record = findSessionRecordAnywhere(sessionId, guessedDirectory)
  if (record === undefined) {
    const readIsCurrent = captureRuntimeInstance()
    let fetched: Session
    try {
      fetched = await opencodeClient.getSession(sessionId, guessedDirectory)
    } catch (error) {
      if (error instanceof Error) markDefiniteTransportFailure(error)
      throw new Error("The reply was not sent because its session record could not be read.", { cause: error })
    }
    if (!readIsCurrent()) throw new Error("The reply was cancelled because the runtime changed.")
    record = findSessionRecordAnywhere(sessionId, guessedDirectory) ?? fetched
  }
  return { record, directory: resolveSessionOwnedDirectory(record) ?? guessedDirectory }
}


const requireNativeAgents = () => {
  const nativeAgents = getRegisteredRuntimeAPIs()?.nativeAgents
  if (!nativeAgents?.supported) throw new NativeAgentsUnsupportedError()
  return nativeAgents
}

const requireNativeDirectory = (directory: string | null | undefined): string => {
  if (!directory) throw new Error("A native session needs a directory")
  if (traitsOf(directory).ownServer) throw new NativeAgentsUnsupportedError()
  return directory
}

const NATIVE_QUESTION_GONE = "NATIVE_QUESTION_NOT_FOUND"

export async function createNativeSession(backend: NativeBackend, directory: string | null, title: string | undefined, selection?: SessionCreateSelection): Promise<Session> {
  const runtime = captureSessionActionRuntime()
  const nativeAgents = requireNativeAgents()
  const nativeDirectory = requireNativeDirectory(directory)
  const combinationDraft = selection?.model ? selection.combinationDraft ?? captureAgentCombinationDraft(nativeDirectory) : undefined
  const configuration = combinationDraft?.configuration
  const capabilities = selection?.model ? await nativeAgents.capabilities() : undefined
  assertSessionActionRuntimeCurrent(runtime)
  if (configuration && capabilities?.agentCombinations !== true) throw new NativeAgentsUnsupportedError()
  if (selection?.model && capabilities && supportsUnifiedNativeBackend(capabilities, backend)) {
    const input: NativeSessionCreate = {
      kind: 'unified', backend, directory: nativeDirectory, title,
      selection: {
        model: { providerID: selection.model.providerID, modelID: selection.model.id },
        agent: selection.agent === 'plan' ? 'plan' : 'build',
        variant: selection.model.variant ?? undefined,
      },
    }
    if (configuration) input.configuration = { subagent: configuration.subagent, execution: configuration.execution, combination: configuration.combination }
    const session = await nativeAgents.createSession(input)
    assertSessionActionRuntimeCurrent(runtime)
    if (combinationDraft) useAgentCombinationDrafts.getState().clear(combinationDraft.target, combinationDraft.configuration)
    return session
  }
  return nativeAgents.createSession(title === undefined ? { backend, directory: nativeDirectory } : { backend, directory: nativeDirectory, title })
}

export function promptNativeSession(sessionId: string, request: NativePromptRequest): Promise<void> {
  return requireNativeAgents().prompt(sessionId, request)
}

const nativeSelectionWrites = new Map<string, Promise<Session>>()

export const hasPendingNativeConversationSelection = (sessionId: string, directory: string): boolean => (
  nativeSelectionWrites.has(JSON.stringify([getRuntimeKey(), directory, sessionId]))
)

export function configureNativeAgents(sessionId: string, directory: string, configuration: NativeAgentConfigurationWrite, main?: NativeSessionSelection): Promise<Session> {
  const runtime = captureSessionActionRuntime()
  const key = JSON.stringify([runtime.runtimeKey, directory, sessionId])
  const previous = nativeSelectionWrites.get(key)
  const run = (previous?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
    assertSessionActionRuntimeCurrent(runtime)
    const api = requireNativeAgents()
    const current = await api.getSession(sessionId, directory)
    const config = nativeAgentConfigurationOf(current.metadata)
    const updated = await api.configureAgents(sessionId, directory, configuration, config?.revision ?? 0, main, unifiedNativeSessionState(current.metadata)?.revision)
    assertSessionActionRuntimeCurrent(runtime)
    const global = useGlobalSessionsStore.getState().entityById.get(updated.id)
    if (global && shouldSkipStaleSessionEvent(global, updated)) return global
    useGlobalSessionsStore.getState().upsertSession(updated)
    const held = getDirectoryState(directory)?.session.find((session) => session.id === updated.id)
    if (held && shouldSkipStaleSessionEvent(held, updated)) return held
    mirrorSessionIntoLiveStores(updated, directory)
    return updated
  })
  nativeSelectionWrites.set(key, run)
  run.finally(() => { if (nativeSelectionWrites.get(key) === run) nativeSelectionWrites.delete(key) }).catch(() => undefined)
  return run
}

export function selectNativeConversationModel(sessionId: string, directory: string, selection: NativeSessionSelection, clearCombination = false): Promise<Session> {
  const runtimeContext = captureSessionActionRuntime()
  const key = JSON.stringify([runtimeContext.runtimeKey, directory, sessionId])
  const previous = nativeSelectionWrites.get(key)
  const run = (previous?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
    assertSessionActionRuntimeCurrent(runtimeContext)
    const api = requireNativeAgents()
    const current = await api.getSession(sessionId, directory)
    assertSessionActionRuntimeCurrent(runtimeContext)
    const state = unifiedNativeSessionState(current.metadata)
    if (!state) throw new NativeAgentsUnsupportedError()
    const configuration = nativeAgentConfigurationOf(current.metadata)
    let updated: Session
    if (clearCombination && configuration?.combination) {
      updated = await api.configureAgents(sessionId, directory, { subagent: configuration.subagent, execution: configuration.execution }, configuration.revision, selection, state.revision)
    } else {
      if (current.model?.providerID === selection.model.providerID && current.model.id === selection.model.modelID
        && current.model.variant === selection.variant && current.agent === selection.agent) return current
      updated = await api.selectModel(sessionId, directory, selection, state.revision)
    }
    assertSessionActionRuntimeCurrent(runtimeContext)
    const global = useGlobalSessionsStore.getState().entityById.get(updated.id)
    if (!global || !shouldSkipStaleSessionEvent(global, updated)) useGlobalSessionsStore.getState().upsertSession(updated)
    registerSessionDirectory(updated.id, updated.directory)
    const held = getDirectoryState(updated.directory)?.session.find((session) => session.id === updated.id)
    if (!held || !shouldSkipStaleSessionEvent(held, updated)) mirrorSessionIntoLiveStores(updated, updated.directory)
    return updated
  })
  nativeSelectionWrites.set(key, run)
  run.finally(() => { if (nativeSelectionWrites.get(key) === run) nativeSelectionWrites.delete(key) }).catch(() => undefined)
  return run
}

async function renameSessionRemotely(sessionId: string, directory: string | null | undefined, title: string): Promise<Session> {
  if (isNativeSessionId(sessionId)) {
    return requireNativeAgents().updateSession(sessionId, requireNativeDirectory(directory), { title })
  }
  await opencodeClient.renameSession(sessionId, title, directory)
  return opencodeClient.getSession(sessionId, directory)
}

async function deleteSessionRemotely(sessionId: string, directory: string | null | undefined): Promise<boolean> {
  if (!isNativeSessionId(sessionId)) return opencodeClient.deleteSession(sessionId, directory)
  await requireNativeAgents().deleteSession(sessionId, requireNativeDirectory(directory))
  return true
}

export type SessionCreateSelection = { combinationDraft?: AgentCombinationDraftSnapshot
  model?: ModelSelection; agent?: string }

export async function createSession(
  title?: string,
  directoryOverride?: string | null,
  metadata?: Metadata,
  selectionTransition?: "submitted-draft",
  selection?: SessionCreateSelection,
  navigation: "open" | "preserve" = "open",
  id?: string,
  expectedRuntimeKey?: string,
  nativeBackend?: NativeBackend | null,
): Promise<Session | null> {
  const runtimeKey = expectedRuntimeKey ?? getRuntimeKey()
  const runtimeClient = opencodeClient.getSdkClient()
  try {
    if (getRuntimeKey() !== runtimeKey || opencodeClient.getSdkClient() !== runtimeClient) return null
    const effectiveDirectory = directoryOverride ?? dir()
    const backend = nativeBackend ?? (selection?.model ? nativeBackendOfProviderId(selection.model.providerID) : null)
    const cleanupSession = backend ? null : await opencodeClient.captureSessionCleanup(effectiveDirectory, runtimeKey)
    if (getRuntimeKey() !== runtimeKey || opencodeClient.getSdkClient() !== runtimeClient) return null
    const sessionMetadata = title ? withUserWorkTitle(metadata ?? {}, title) : metadata
    const session = backend
      ? await createNativeSession(backend, effectiveDirectory ?? null, title, selection)
      : await opencodeClient.createSession(
      { id, title, metadata: sessionMetadata, model: selection?.model, agent: selection?.agent },
      effectiveDirectory,
    )

    if (getRuntimeKey() !== runtimeKey || opencodeClient.getSdkClient() !== runtimeClient) {
      await cleanupSession?.(session.id)
      return null
    }
    const sessionDirectory = session.directory || effectiveDirectory || null
    if (sessionDirectory) {
      registerSessionDirectory(session.id, sessionDirectory)
      _childStores?.ensureChild(sessionDirectory, { bootstrap: false })
      insertLiveSession(session, sessionDirectory)
      getImperativeSessionMessageLoader()?.initializeCreatedSession({ directory: sessionDirectory, sessionID: session.id })
    }
    if (navigation === "open") useSessionUIStore.getState().setCurrentSession(session.id, sessionDirectory, { transition: selectionTransition })
    useSessionUIStore.getState().markSessionAsOpenChamberCreated(session.id)
    useGlobalSessionsStore.getState().upsertSession(session)
    return session
  } catch (error) {
    console.error("[session-actions] createSession failed", error)
    return null
  }
}

export function openPendingSessionTranscript(sessionId: string, directory: string): void {
  registerSessionDirectory(sessionId, directory)
  _childStores?.ensureChild(directory, { bootstrap: false })
  getImperativeSessionMessageLoader()?.initializeCreatedSession({ directory, sessionID: sessionId })
}

type SessionActionRuntimeContext = {
  runtimeKey: string
  actionGeneration: number
  runtimeGeneration: number
  childStores: ChildStoreManager | null
  client: ReturnType<typeof opencodeClient.getSdkClient>
}

class SessionActionRuntimeChangedError extends Error {
  constructor() {
    super("Session operation cancelled because the runtime changed")
    this.name = "SessionActionRuntimeChangedError"
  }
}

export function captureSessionActionRuntime(): SessionActionRuntimeContext {
  return {
    runtimeKey: getRuntimeKey(),
    actionGeneration: _actionGeneration,
    runtimeGeneration: getRuntimeEndpointGeneration(),
    childStores: _childStores,
    client: opencodeClient.getSdkClient(),
  }
}

function isSessionActionRuntimeCurrent(context: SessionActionRuntimeContext): boolean {
  return getRuntimeKey() === context.runtimeKey
    && _actionGeneration === context.actionGeneration
    && getRuntimeEndpointGeneration() === context.runtimeGeneration
    && _childStores === context.childStores
    && opencodeClient.getSdkClient() === context.client
}

function assertSessionActionRuntimeCurrent(context: SessionActionRuntimeContext): void {
  if (!isSessionActionRuntimeCurrent(context)) throw new SessionActionRuntimeChangedError()
}

function isStaleRuntime(expectedRuntimeKey: string | undefined): boolean {
  return expectedRuntimeKey !== undefined && getRuntimeKey() !== expectedRuntimeKey
}

function publishSessionMetadataUpdate(updated: Session, directory?: string | null): Session {
  const held = findLiveSession(updated.id) ?? getGlobalSessionSnapshot(updated.id)
  if (held && isNativeSessionId(updated.id) && shouldSkipStaleSessionEvent(held, updated)) return held
  useGlobalSessionsStore.getState().upsertSession(updated)
  const sessionDirectory = updated.directory || directory
  if (sessionDirectory) registerSessionDirectory(updated.id, sessionDirectory)
  mirrorSessionIntoLiveStores(updated, sessionDirectory ?? undefined)
  return updated
}

export type MetadataWriteCondition = "preferred" | "required"

export async function patchSessionMetadata(
  sessionId: string,
  directory: string | null | undefined,
  updater: (metadata: SessionMetadataRecord) => SessionMetadataRecord,
  expectedRuntime: string | SessionActionRuntimeContext | { runtimeKey: string } = captureSessionActionRuntime(),
  condition?: MetadataWriteCondition, isCurrentRuntime = captureRuntimeInstance(),
): Promise<Session> {
  const runtimeContext = typeof expectedRuntime !== "string" && "actionGeneration" in expectedRuntime
    ? expectedRuntime
    : { ...captureSessionActionRuntime(), runtimeKey: typeof expectedRuntime === "string" ? expectedRuntime : expectedRuntime.runtimeKey }
  const assertCurrent = () => {
    assertSessionActionRuntimeCurrent(runtimeContext)
    if (!isCurrentRuntime()) throw new Error("runtime changed")
  }
  assertCurrent()
  const targetDirectory = directory ?? getSessionDirectory(sessionId)
  const native = isNativeSessionId(sessionId) ? requireNativeAgents() : null
  if (native) {
    const current = await native.getSession(sessionId, requireNativeDirectory(targetDirectory))
    assertCurrent()
    const currentMetadata = getSessionMetadata(current)
    const nextMetadata = updater(currentMetadata)
    const supportsMerge = (await native.capabilities()).sessionMetadataPatch === true
    assertCurrent()
    let updated: Session
    if (!supportsMerge) {
      updated = await native.updateSession(sessionId, requireNativeDirectory(targetDirectory), { metadata: nextMetadata })
    } else {
      const result = await requestSessionMetadataUpdate(sessionId, buildMetadataMergePatch(currentMetadata, nextMetadata), targetDirectory)
      if (result.outcome !== "updated") throw new Error(`session metadata update failed: ${result.reason}`)
      updated = result.session ?? withSessionMetadata(current, result.metadata)
    }
    assertCurrent()
    return publishSessionMetadataUpdate(updated, targetDirectory)
  }
  const current = await opencodeClient.getSession(sessionId, targetDirectory)
  assertCurrent()
  const updated = await updateSessionMetadataFromCurrent(
    current,
    targetDirectory,
    updater,
    () => !isCurrentRuntime() || !isSessionActionRuntimeCurrent(runtimeContext),
    condition,
  )
  assertCurrent()
  return publishSessionMetadataUpdate(updated, targetDirectory)
}

async function patchShownSessionMetadata(sessionId: string, directory: string | null | undefined, updater: (metadata: SessionMetadataRecord) => SessionMetadataRecord, expectedRuntimeKey: string): Promise<Session> {
  const held = useGlobalSessionsStore.getState().entityById.get(sessionId)
  const targetDirectory = directory ?? getSessionDirectory(sessionId)
  const record = held && !isNativeSessionId(sessionId)
    ? await writeShownMetadata(held, updater, (patch) => requestSessionMetadataUpdate(sessionId, patch, targetDirectory))
    : await patchSessionMetadata(sessionId, directory, updater, expectedRuntimeKey)
  if (isStaleRuntime(expectedRuntimeKey)) throw new Error("runtime changed")
  mirrorSessionIntoLiveStores(record, record.directory || targetDirectory)
  return record
}

export async function setLinkedIssue(
  sessionId: string,
  directory: string | null | undefined,
  issue: LinkedIssue,
  linked: boolean,
): Promise<Session> {
  return updateLinkedIssues(sessionId, directory, [issue], linked)
}

export async function addLinkedIssues(
  sessionId: string,
  directory: string | null | undefined,
  issues: readonly LinkedIssue[],
): Promise<Session> {
  return updateLinkedIssues(sessionId, directory, issues, true)
}

async function updateLinkedIssues(
  sessionId: string,
  directory: string | null | undefined,
  issues: readonly LinkedIssue[],
  linked: boolean,
): Promise<Session> {
  const runtimeContext = captureSessionActionRuntime()
  const targetDirectory = directory ?? getSessionDirectory(sessionId)
  const readRecord = () => isNativeSessionId(sessionId)
    ? requireNativeAgents().getSession(sessionId, requireNativeDirectory(targetDirectory))
    : opencodeClient.getSession(sessionId, targetDirectory)
  const heldBeforeRequest = getGlobalSessionSnapshot(sessionId) ?? findLiveSession(sessionId)
  const fallbackRecord = heldBeforeRequest ? null : await readRecord()
  assertSessionActionRuntimeCurrent(runtimeContext)
  const result = await requestSessionLinksUpdate(sessionId, issues, linked, targetDirectory)
  assertSessionActionRuntimeCurrent(runtimeContext)
  if (result.outcome !== "updated") throw new Error(`session link update failed: ${result.reason}`)
  const record = result.session ?? getGlobalSessionSnapshot(sessionId) ?? findLiveSession(sessionId) ?? fallbackRecord ?? await readRecord()
  assertSessionActionRuntimeCurrent(runtimeContext)
  return publishSessionMetadataUpdate(result.session ?? withSessionMetadata(record, result.metadata), targetDirectory)
}

export async function setSessionWorkState(
  sessionId: string,
  directory: string | null | undefined,
  state: SessionWork["state"],
): Promise<Session | null> {
  const runtimeKeyAtClick = getRuntimeKey()
  try {
    return await patchShownSessionMetadata(sessionId, directory, (metadata) =>
      withUserWorkState(metadata, state, Date.now()), runtimeKeyAtClick)
  } catch (error) {
    if (isStaleRuntime(runtimeKeyAtClick)) return null
    throw error
  }
}

export async function setSessionPinned(
  sessionId: string,
  directory: string | null | undefined,
  pinned: boolean,
  list: string | null = null,
): Promise<Session | null> {
  const runtimeKeyAtClick = getRuntimeKey()
  try {
    const closesWork = pinned && await closesWorkOnPin(getGlobalSessionSnapshot(sessionId))
    if (isStaleRuntime(runtimeKeyAtClick)) return null
    return await patchSessionMetadata(sessionId, directory, (metadata) =>
      withSessionPinChange(metadata, { pinned, list, closesWork, now: Date.now() }), runtimeKeyAtClick)
  } catch (error) {
    if (isStaleRuntime(runtimeKeyAtClick)) return null
    throw error
  }
}

export async function markSessionsDone(
  ids: string[],
): Promise<{ completedIds: string[]; failedIds: string[] }> {
  const completedIds: string[] = []
  const failedIds: string[] = []
  const runtimeContext = captureSessionActionRuntime()

  for (const [index, id] of ids.entries()) {
    if (!isSessionActionRuntimeCurrent(runtimeContext)) {
      failedIds.push(...ids.slice(index))
      break
    }
    try {
      const updated = await setSessionWorkState(id, undefined, "done")
      if (updated) completedIds.push(id)
      else failedIds.push(id)
    } catch (error) {
      recordSessionActionFailure(id, toError(error))
      failedIds.push(id)
    }
  }

  return { completedIds, failedIds }
}

export async function setContextObligatoryMessage(
  sessionId: string,
  directory: string | null | undefined,
  message: ContextObligatoryMessage,
  pinned: boolean,
): Promise<Session | null> {
  const runtimeKeyAtClick = getRuntimeKey()
  return patchSessionMetadata(sessionId, directory, (metadata) =>
    withContextObligatoryMessage(metadata, message, pinned, sessionId), runtimeKeyAtClick, "preferred")
    .catch((error: unknown) => { if (isStaleRuntime(runtimeKeyAtClick)) return null; throw error })
}

async function cleanupReviewMetadataBeforeDelete(
  sessionId: string,
  directory: string | null | undefined,
  runtimeContext: SessionActionRuntimeContext,
): Promise<void> {
  assertSessionActionRuntimeCurrent(runtimeContext)
  let session: Session | null = getGlobalSessionSnapshot(sessionId) ?? findLiveSession(sessionId)
  if (session && !hasLinkedSessionCleanup(session)) return
  try {
    // A native session keeps its review and btw links on the OpenChamber server.
    const sessionDirectory = directory ?? getSessionDirectory(sessionId)
    session ??= isNativeSessionId(sessionId)
      ? await requireNativeAgents().getSession(sessionId, requireNativeDirectory(sessionDirectory))
      : await opencodeClient.getSession(sessionId, sessionDirectory)
    assertSessionActionRuntimeCurrent(runtimeContext)
  } catch (error) {
    if (error instanceof SessionActionRuntimeChangedError) throw error
    return
  }

  const unlinkParent = async (originalSessionID: string, unlink: (metadata: SessionMetadataRecord) => SessionMetadataRecord) => {
    try {
      await patchSessionMetadata(
        originalSessionID,
        directory ?? getSessionDirectory(originalSessionID),
        unlink,
        runtimeContext,
      )
    } catch (error) {
      if (error instanceof SessionActionRuntimeChangedError) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (/not found/i.test(message)) return
      console.warn("[session-actions] linked-session metadata cleanup failed before delete", error)
    }
  }

  if (isReviewSession(session)) {
    const originalSessionID = getOriginalSessionID(session)
    if (originalSessionID) await unlinkParent(originalSessionID, (metadata) => withoutReviewSessionLink(metadata, sessionId))
    return
  }

  if (isBtwSession(session)) {
    const originalSessionID = getBtwOriginalSessionID(session)
    if (originalSessionID) await unlinkParent(originalSessionID, (metadata) => withoutBtwSessionLink(metadata, sessionId))
    return
  }

  // Deleting or archiving a session that has an active btw fork also removes
  // the fork: it is a temporary session that only exists for its parent's
  // panel. Best-effort — a failed fork delete must not block the parent's
  // operation; the orphaned fork stays visible in the sidebar.
  const btwSessionID = getBtwSessionID(session)
  if (btwSessionID) {
    try {
      assertSessionActionRuntimeCurrent(runtimeContext)
      await deleteSession(btwSessionID, { expectedRuntimeKey: runtimeContext.runtimeKey })
      assertSessionActionRuntimeCurrent(runtimeContext)
    } catch (error) {
      if (error instanceof SessionActionRuntimeChangedError) throw error
      console.warn("[session-actions] failed to delete btw fork before parent delete", error)
    }
  }
}

function removeSessionFromLiveStores(sessionId: string, preferredDirectory?: string, archive = false): SessionListSnapshot[] {
  if (!_childStores) return []

  const snapshots: SessionListSnapshot[] = []
  const visited = new Set<string>()
  const candidates: Array<[string, DirectoryStoreApi]> = []
  const normalizedPreferredDirectory = preferredDirectory ? normalizePath(preferredDirectory) : null

  if (normalizedPreferredDirectory) {
    const preferredStore = _childStores.getChild(normalizedPreferredDirectory)
    if (preferredStore) {
      candidates.push([normalizedPreferredDirectory, preferredStore])
      visited.add(normalizedPreferredDirectory)
    }
  }

  for (const entry of _childStores.children.entries()) {
    if (visited.has(entry[0])) continue
    candidates.push(entry)
  }

  for (const [directory, store] of candidates) {
    const current = store.getState()
    const containsSession = current.session.some((session) => session.id === sessionId)
    if (!containsSession && directory !== normalizedPreferredDirectory) continue
    snapshots.push({ directory })
    const patch: Partial<ReturnType<DirectoryStoreApi["getState"]>> = {
      session: current.session.filter((session) => session.id !== sessionId),
      ...sessionMutationPatch(current, sessionId, true),
    }
    if (archive) {
      patch.session_status = { ...current.session_status }
      delete patch.session_status[sessionId]
      patch.sessionStatusInvalidated = { ...current.sessionStatusInvalidated, [sessionId]: true }
    }
    store.setState(patch)
  }

  return snapshots
}

function removeSessionsFromLiveStores(sessionIds: Iterable<string>, preferredDirectory?: string, archive = false): SessionListSnapshot[] {
  const ids = new Set(sessionIds)
  if (!_childStores || ids.size === 0) return []

  const snapshots: SessionListSnapshot[] = []
  const visited = new Set<string>()
  const candidates: Array<[string, DirectoryStoreApi]> = []

  if (preferredDirectory) {
    const preferredStore = _childStores.children.get(preferredDirectory)
    if (preferredStore) {
      candidates.push([preferredDirectory, preferredStore])
      visited.add(preferredDirectory)
    }
  }

  for (const entry of _childStores.children.entries()) {
    if (visited.has(entry[0])) continue
    candidates.push(entry)
  }

  for (const [directory, store] of candidates) {
    const current = store.getState()
    const removed = current.session.filter((session) => ids.has(session.id)).map((session) => session.id)
    if (removed.length === 0) continue

    snapshots.push({ directory })
    const patch: Partial<ReturnType<DirectoryStoreApi["getState"]>> = {
      session: current.session.filter((session) => !ids.has(session.id)),
      ...sessionsMutationPatch(current, removed, true),
    }
    if (archive) {
      patch.session_status = { ...current.session_status }
      patch.sessionStatusInvalidated = { ...current.sessionStatusInvalidated }
      for (const id of removed) {
        delete patch.session_status[id]
        patch.sessionStatusInvalidated[id] = true
      }
    }
    store.setState(patch)
  }

  return snapshots
}

function cleanupSessionWorktreeMetadata(sessionId: string): void {
  useSessionUIStore.getState().setWorktreeMetadata(sessionId, null)
}

function cleanupSessionNavigation(
  sessionId: string,
  runtimeContext: SessionActionRuntimeContext,
  clearWorktreeMetadata = false,
): void {
  clearPersistedSessionNavigation(sessionId, runtimeContext.runtimeKey)
  if (!isSessionActionRuntimeCurrent(runtimeContext)) return
  const ui = useSessionUIStore.getState()
  if (ui.currentSessionId === sessionId) ui.setCurrentSession(null)
  if (clearWorktreeMetadata) {
    cleanupSessionWorktreeMetadata(sessionId)
  }
}

function finalizeConfirmedSessionDeletion(
  sessionId: string,
  sessionDirectory: string | undefined,
  expectedRuntime: SessionActionRuntimeContext | string,
): void {
  // A caller holding only the runtime key, like the authoritative-snapshot
  // reconciliation, gets the rest of the runtime captured now: the key still
  // has to match, and the fresh generations describe the runtime whose stores
  // are mutated below.
  const runtimeContext = typeof expectedRuntime === "string"
    ? { ...captureSessionActionRuntime(), runtimeKey: expectedRuntime }
    : expectedRuntime
  if (!isSessionActionRuntimeCurrent(runtimeContext)) return
  const snapshots = removeSessionFromLiveStores(sessionId, sessionDirectory)
  for (const store of _childStores?.children.values() ?? []) {
    const invalidated = store.getState().sessionStatusInvalidated
    if (!invalidated?.[sessionId]) continue
    const next = { ...invalidated }
    delete next[sessionId]
    store.setState({ sessionStatusInvalidated: next })
  }
  invalidateSessionLoads(sessionId, [...snapshots.map((snapshot) => snapshot.directory), sessionDirectory])
  useGlobalSessionsStore.getState().removeSessions([sessionId])
  cleanupSessionNavigation(sessionId, runtimeContext, true)
  useMessageQueueStore.getState().dropSession(sessionId, {
    runtimeKey: runtimeContext.runtimeKey,
    generation: runtimeContext.runtimeGeneration,
  })
  if (sessionDirectory) {
    if (isNativeSessionId(sessionId)) {
      clearSessionNativeChecklist(sessionId, sessionDirectory, runtimeContext.runtimeKey)
      clearSessionNativeTaskDetails(sessionId, sessionDirectory, runtimeContext.runtimeKey)
      clearSessionNativePlan(sessionId, sessionDirectory, runtimeContext.runtimeKey)
      clearSessionNativeTodos(sessionId, sessionDirectory, runtimeContext.runtimeKey)
    }
    cleanupPersistedSessionState({
      runtimeKey: runtimeContext.runtimeKey,
      directory: sessionDirectory,
      sessionId,
    })
  }
}

export function reconcileExternallyDeletedSession(identity: {
  runtimeKey: string
  directory: string
  sessionId: string
}): void {
  if (isStaleRuntime(identity.runtimeKey)) return
  finalizeConfirmedSessionDeletion(identity.sessionId, identity.directory, identity.runtimeKey)
}

type ChatDirectoryCleanupPlan = {
  directory: string | undefined
  rootDeleted: boolean
  cascadeIds: ReadonlySet<string>
}

function planChatDirectoryCleanup(sessionId: string, snapshot: Session | null, directory: string | undefined): ChatDirectoryCleanupPlan {
  const global = useGlobalSessionsStore.getState()
  return {
    directory,
    rootDeleted: Boolean(snapshot && snapshot.parentID == null),
    cascadeIds: computeSubtreeIds([...global.activeSessions, ...global.archivedSessions], sessionId),
  }
}

export function isChatDirectoryStillReferenced(directory: string, excludedIds: ReadonlySet<string>): boolean {
  const global = useGlobalSessionsStore.getState()
  if (!global.hasLoaded) return true
  const normalized = normalizePath(directory)
  return [...global.activeSessions, ...global.archivedSessions].some((session) => (
    !excludedIds.has(session.id) && resolveGlobalSessionDirectory(session) === normalized
  ))
}

async function cleanupDeletedChatDirectory(
  plan: ChatDirectoryCleanupPlan,
  runtimeContext: SessionActionRuntimeContext,
): Promise<void> {
  if (!plan.directory || !plan.rootDeleted) return
  if (isChatDirectoryStillReferenced(plan.directory, plan.cascadeIds)) return
  try {
    assertSessionActionRuntimeCurrent(runtimeContext)
    await deleteChatDirectory(plan.directory, runtimeContext.runtimeKey)
  } catch (error) {
    console.warn("[session-actions] deleted chat directory cleanup failed", error)
  }
}

export type DeleteSessionOptions = {
  expectedRuntimeKey?: string; remove?: (sessionId: string, directory: string | undefined) => Promise<boolean | "kept">
}

export const deleteSession = (sessionId: string, options?: DeleteSessionOptions): Promise<boolean> => (
  whileRowsHidden([sessionId], () => deleteSessionNow(sessionId, options))
)

async function deleteSessionNow(sessionId: string, options?: DeleteSessionOptions): Promise<boolean> {
  const runtimeContext = captureSessionActionRuntime()
  if (options?.expectedRuntimeKey && options.expectedRuntimeKey !== runtimeContext.runtimeKey) return false
  const sessionDirectory = getSessionDirectory(sessionId)
  let remoteMutationStarted = false
  const chatDirectoryCleanup = planChatDirectoryCleanup(sessionId, getGlobalSessionSnapshot(sessionId), sessionDirectory)
  try {
    await cleanupReviewMetadataBeforeDelete(sessionId, sessionDirectory, runtimeContext)
    assertSessionActionRuntimeCurrent(runtimeContext)
    remoteMutationStarted = true
    const deleted = await (options?.remove ?? deleteSessionRemotely)(sessionId, sessionDirectory)
    if (!isSessionActionRuntimeCurrent(runtimeContext) || deleted === "kept") return false
    if (deleted !== true) {
      throw new Error("session.delete failed: server did not confirm deletion")
    }
    finalizeConfirmedSessionDeletion(sessionId, sessionDirectory, runtimeContext)
    await cleanupDeletedChatDirectory(chatDirectoryCleanup, runtimeContext)
    return true
  } catch (error) {
    console.error("[session-actions] deleteSession failed", error)
    recordSessionActionFailure(sessionId, toError(error))
    // The server cascade-deletes child sessions when the parent is removed.
    // Subsequent delete attempts for those children return 404; treat as
    // success since the session was already deleted by the cascade.
    if (remoteMutationStarted && (error as { status?: number })?.status === 404) {
      if (!isSessionActionRuntimeCurrent(runtimeContext)) return false
      finalizeConfirmedSessionDeletion(sessionId, sessionDirectory, runtimeContext)
      await cleanupDeletedChatDirectory(chatDirectoryCleanup, runtimeContext)
      return true
    }
    return false
  }
}

export async function deleteSessionInDirectory(
  sessionId: string,
  directory: string,
  expectedRuntimeKey?: string,
): Promise<boolean> {
  const runtimeContext = captureSessionActionRuntime()
  if (expectedRuntimeKey && expectedRuntimeKey !== runtimeContext.runtimeKey) return false
  if (!runtimeContext.childStores) return false
  let remoteMutationStarted = false
  const chatDirectoryCleanup = planChatDirectoryCleanup(sessionId, getGlobalSessionSnapshot(sessionId), directory)
  try {
    await cleanupReviewMetadataBeforeDelete(sessionId, directory, runtimeContext)
    assertSessionActionRuntimeCurrent(runtimeContext)
    remoteMutationStarted = true
    const deleted = await deleteSessionRemotely(sessionId, directory)
    if (!isSessionActionRuntimeCurrent(runtimeContext)) return false
    if (deleted !== true) {
      throw new Error("session.delete failed: server did not confirm deletion")
    }
    finalizeConfirmedSessionDeletion(sessionId, directory, runtimeContext)
    await cleanupDeletedChatDirectory(chatDirectoryCleanup, runtimeContext)
    return true
  } catch (error) {
    console.error("[session-actions] deleteSessionInDirectory failed", error)
    if (remoteMutationStarted && (error as { status?: number })?.status === 404) {
      if (!isSessionActionRuntimeCurrent(runtimeContext)) return false
      finalizeConfirmedSessionDeletion(sessionId, directory, runtimeContext)
      await cleanupDeletedChatDirectory(chatDirectoryCleanup, runtimeContext)
      return true
    }
    return false
  }
}

export type DeleteSessionsOptions = {
  expectedRuntimeKey?: string
}

export async function deleteSessions(
  ids: string[],
  options?: DeleteSessionsOptions,
): Promise<{ deletedIds: string[]; failedIds: string[] }> {
  const runtimeContext = captureSessionActionRuntime()
  if (options?.expectedRuntimeKey && options.expectedRuntimeKey !== runtimeContext.runtimeKey) {
    return { deletedIds: [], failedIds: [...ids] }
  }
  const deleted = await mapRowsWhileHidden(ids, (id) => (
    !isSessionActionRuntimeCurrent(runtimeContext)
      ? Promise.resolve(false)
      : deleteSession(id, { expectedRuntimeKey: runtimeContext.runtimeKey })
  ))
  return {
    deletedIds: ids.filter((_, index) => deleted[index]),
    failedIds: ids.filter((_, index) => !deleted[index]),
  }
}

export const archiveSession = (
  sessionId: string,
  directoryOverride?: string,
  expectedRuntimeKey?: string,
): Promise<boolean> => whileRowsHidden([sessionId], () => archiveSessionNow(sessionId, directoryOverride, expectedRuntimeKey))

async function archiveSessionNow(
  sessionId: string,
  directoryOverride?: string,
  expectedRuntimeKey?: string,
): Promise<boolean> {
  const runtimeContext = captureSessionActionRuntime()
  if (expectedRuntimeKey && expectedRuntimeKey !== runtimeContext.runtimeKey) return false
  const sessionDirectory = directoryOverride ?? getSessionDirectory(sessionId)
  const archivedAt = Date.now()
  try {
    await cleanupReviewMetadataBeforeDelete(sessionId, sessionDirectory, runtimeContext)
    assertSessionActionRuntimeCurrent(runtimeContext)
    let archived: Session | null
    if (isNativeSessionId(sessionId)) {
      archived = await requireNativeAgents().updateSession(sessionId, requireNativeDirectory(sessionDirectory), { archived: true })
    } else {
      if (!sessionDirectory) throw new Error("archive failed: session directory is unknown")
      const result = await requestSessionArchiveBatch(sessionDirectory, [sessionId], archivedAt)
      assertSessionActionRuntimeCurrent(runtimeContext)
      if (result.outcome !== "archived") throw new Error(`archive failed: ${result.reason}`)
      const stamp = result.archived.find((entry) => entry.id === sessionId)
      if (!stamp) throw new Error("archive failed: server did not return the archived session")
      archived = withArchivedAt(sessionId, stamp.archivedAt)
    }
    assertSessionActionRuntimeCurrent(runtimeContext)
    const snapshots = removeSessionFromLiveStores(sessionId, sessionDirectory, true)
    invalidateSessionLoads(sessionId, [...snapshots.map((snapshot) => snapshot.directory), sessionDirectory])
    if (archived) useGlobalSessionsStore.getState().upsertSession(archived)
    cleanupSessionNavigation(sessionId, runtimeContext)
    return true
  } catch (error) {
    console.error("[session-actions] archiveSession failed", error)
    recordSessionActionFailure(sessionId, toError(error))
    return false
  }
}

export type ArchiveSessionsOptions = {
  expectedRuntimeKey?: string
}

export const archiveSessions = (ids: string[], options?: ArchiveSessionsOptions): Promise<{ archivedIds: string[]; failedIds: string[] }> => whileRowsHidden(ids, () => archiveSessionsNow(ids, options))
async function archiveSessionsNow(ids: string[], options?: ArchiveSessionsOptions): Promise<{ archivedIds: string[]; failedIds: string[] }> {
  const archivedIds: string[] = []
  const failedIds: string[] = []
  const runtimeContext = captureSessionActionRuntime()
  if (options?.expectedRuntimeKey && options.expectedRuntimeKey !== runtimeContext.runtimeKey) {
    return { archivedIds, failedIds: [...ids] }
  }
  if (ids.length === 0) return { archivedIds, failedIds }

  const plan = planArchiveBatches(ids)

  for (const [directory, batchIds] of plan.batchesByDirectory) {
    if (!isSessionActionRuntimeCurrent(runtimeContext)) {
      failedIds.push(...batchIds)
      continue
    }

    const archivedAt = Date.now()
    registerBulkArchiveEchoes(
      runtimeContext.runtimeKey,
      batchIds.map((id) => ({ id, archivedAt })),
    )
    const result = await requestSessionArchiveBatch(directory, batchIds, archivedAt)
    if (!isSessionActionRuntimeCurrent(runtimeContext)) {
      failedIds.push(...batchIds)
      continue
    }

    if (result.outcome === "archived") {
      releaseBulkArchiveEchoes(runtimeContext.runtimeKey, batchIds)
      registerBulkArchiveEchoes(
        runtimeContext.runtimeKey,
        result.archived,
      )
      commitArchivedSessions(result.archived, directory)
      archivedIds.push(...result.archived.map((entry) => entry.id))
      failedIds.push(...result.failedIds)
      continue
    }

    // The runtime does not serve the batch route, or its answer could not be
    // trusted. Archiving each session individually is slower but reaches the
    // same state, and re-archiving a session the server already archived writes
    // the same field again.
    console.warn("[session-actions] archive batch unavailable, archiving one by one", result.reason)
    releaseBulkArchiveEchoes(runtimeContext.runtimeKey, batchIds)
    plan.individualIds.push(...batchIds)
  }

  for (const [index, id] of plan.individualIds.entries()) {
    if (!isSessionActionRuntimeCurrent(runtimeContext)) {
      failedIds.push(...plan.individualIds.slice(index))
      break
    }
    if (await archiveSession(id, undefined, runtimeContext.runtimeKey)) archivedIds.push(id)
    else failedIds.push(id)
  }

  return { archivedIds, failedIds }
}

function hasLinkedSessionCleanup(session: Session): boolean {
  return isReviewSession(session) || isBtwSession(session) || Boolean(getBtwSessionID(session))
}

function planArchiveBatches(ids: string[]) {
  const global = useGlobalSessionsStore.getState()
  const knownSessions = new Map<string, Session>()
  for (const session of [...global.activeSessions, ...global.archivedSessions]) {
    knownSessions.set(session.id, session)
  }
  for (const store of _childStores?.children.values() ?? []) {
    for (const session of store.getState().session) knownSessions.set(session.id, session)
  }

  const batchesByDirectory = new Map<string, string[]>()
  const individualIds: string[] = []

  for (const id of ids) {
    const session = knownSessions.get(id)
    const directory = session
      ? resolveGlobalSessionDirectory(session) ?? getSessionDirectory(id)
      : undefined
    // The batch route archives OpenCode sessions; native ones go one by one.
    if (!session || !directory || hasLinkedSessionCleanup(session) || isNativeSessionId(id)) {
      individualIds.push(id)
      continue
    }
    const batch = batchesByDirectory.get(directory)
    if (batch) batch.push(id)
    else batchesByDirectory.set(directory, [id])
  }

  return { batchesByDirectory, individualIds }
}

function commitArchivedSessions(stamps: SessionArchiveStamp[], directory: string): void {
  if (stamps.length === 0) return

  const ids = stamps.map((stamp) => stamp.id)
  const archived = stamps.flatMap((stamp) => withArchivedAt(stamp.id, stamp.archivedAt) ?? [])
  const snapshots = removeSessionsFromLiveStores(ids, directory, true)
  const directories = [...snapshots.map((snapshot) => snapshot.directory), directory]
  for (const id of ids) invalidateSessionLoads(id, directories)

  useGlobalSessionsStore.getState().upsertSessions(archived)

  const ui = useSessionUIStore.getState()
  if (ui.currentSessionId && ids.includes(ui.currentSessionId)) ui.setCurrentSession(null)
}

export async function unarchiveSession(sessionId: string, expectedRuntimeKey = getRuntimeKey()): Promise<boolean> {
  const { restoredIds } = await restoreSessionTree(sessionId, expectedRuntimeKey)
  return restoredIds.includes(sessionId)
}

const archivedSubsessionIds = (rootId: string): string[] =>
  readGlobalSessionLineage().descendantsOf(rootId, "archived").map((session) => session.id)

async function restoreSessionTree(
  rootId: string,
  expectedRuntimeKey: string,
): Promise<{ restoredIds: string[]; failedIds: string[] }> {
  if (!(await loadSessionLineage([rootId]))) return { restoredIds: [], failedIds: [rootId] }
  if (isStaleRuntime(expectedRuntimeKey)) return { restoredIds: [], failedIds: [rootId] }
  const { entityById } = useGlobalSessionsStore.getState()
  const root = entityById.get(rootId)
  if (root && !isRestorableOnItsOwn(root, entityById)) {
    recordSessionActionFailure(rootId, new Error("a subsession is restored with its parent"))
    return { restoredIds: [], failedIds: [rootId] }
  }
  const subsessionIds = archivedSubsessionIds(rootId)
  if (!await restoreArchivedSession(rootId, expectedRuntimeKey)) return { restoredIds: [], failedIds: [rootId] }
  const restoredIds = [rootId]
  const failedIds: string[] = []
  for (const id of subsessionIds) {
    if (await restoreArchivedSession(id, expectedRuntimeKey)) restoredIds.push(id)
    else failedIds.push(id)
  }
  return { restoredIds, failedIds }
}

async function restoreArchivedSession(
  sessionId: string,
  expectedRuntimeKey: string,
  { relocate = true }: { relocate?: boolean } = {},
): Promise<boolean> {
  const runtimeContext = captureSessionActionRuntime()
  if (expectedRuntimeKey !== runtimeContext.runtimeKey) return false
  const sessionDirectory = getSessionDirectory(sessionId)
  try {
    let restored: Session | null
    if (isNativeSessionId(sessionId)) {
      restored = await requireNativeAgents().updateSession(sessionId, requireNativeDirectory(sessionDirectory), { archived: false })
    } else {
      const result = await requestSessionUnarchiveBatch([sessionId], sessionDirectory)
      assertSessionActionRuntimeCurrent(runtimeContext)
      if (result.outcome !== "restored") throw new Error(`unarchive failed: ${result.reason}`)
      if (!result.restored.includes(sessionId)) throw new Error("unarchive failed: server did not return the restored session")
      restored = withArchivedAt(sessionId, null)
    }
    assertSessionActionRuntimeCurrent(runtimeContext)
    if (restored) useGlobalSessionsStore.getState().upsertSession(restored)
    markSessionUnreadSeen(sessionId)
    if (sessionDirectory) registerSessionDirectory(sessionId, sessionDirectory)
    promoteRestoredSessionOrdering(sessionId)
    const store = sessionDirectory ? _childStores?.getChild(sessionDirectory) : undefined
    if (store) {
      const before = store.getState()
      const statuses = await (isNativeSessionId(sessionId)
        ? requireNativeAgents().statuses(requireNativeDirectory(sessionDirectory))
        : opencodeClient.getActiveSessionStatuses(sessionDirectory)).catch(() => null)
      if (!isStaleRuntime(expectedRuntimeKey) && statuses !== null) {
        store.setState((current) => {
          if (current.sessionStatusInvalidated !== before.sessionStatusInvalidated
            || current.session_status[sessionId] !== before.session_status[sessionId]) return current
          const invalidated = { ...current.sessionStatusInvalidated }
          delete invalidated[sessionId]
          return {
            session_status: { ...current.session_status, [sessionId]: statuses[sessionId] ?? { type: "idle" } },
            sessionStatusInvalidated: invalidated,
          }
        })
      }
    }
    if (relocate && !isStaleRuntime(expectedRuntimeKey)) {
      void import("@/lib/worktrees/relocateRestoredSession")
        .then((module) => module.relocateRestoredSessionWithNotice(sessionId))
        .catch((error: unknown) => console.warn("[session-actions] restored session relocation failed", error))
    }
    return true
  } catch (error) {
    console.error("[session-actions] unarchiveSession failed", error)
    recordSessionActionFailure(sessionId, toError(error))
    return false
  }
}

export type UnarchiveSessionsOptions = {
  expectedRuntimeKey?: string
  undo?: boolean
}

export async function unarchiveSessions(
  ids: string[],
  options?: UnarchiveSessionsOptions,
): Promise<{ restoredIds: string[]; failedIds: string[] }> {
  const restoredIds: string[] = []
  const failedIds: string[] = []
  const runtimeContext = captureSessionActionRuntime()
  if (options?.expectedRuntimeKey && options.expectedRuntimeKey !== runtimeContext.runtimeKey) {
    return { restoredIds, failedIds: [...ids] }
  }

  const settled = new Set<string>()
  // Parents first, so a subsession listed next to its parent comes back with it
  // instead of being refused on its own. Undo restores exactly what an archive
  // just moved, subsessions included, so it keeps the caller's order.
  const entityById = useGlobalSessionsStore.getState().entityById
  const ordered = options?.undo
    ? ids
    : [...ids.filter((id) => !entityById.get(id)?.parentID), ...ids.filter((id) => entityById.get(id)?.parentID)]

  for (const [index, id] of ordered.entries()) {
    if (!isSessionActionRuntimeCurrent(runtimeContext)) {
      failedIds.push(...ordered.slice(index).filter((pending) => !settled.has(pending)))
      break
    }
    if (settled.has(id)) continue
    if (options?.undo) {
      if (await restoreArchivedSession(id, runtimeContext.runtimeKey, { relocate: false })) restoredIds.push(id)
      else failedIds.push(id)
      settled.add(id)
      continue
    }
    const outcome = await restoreSessionTree(id, runtimeContext.runtimeKey)
    for (const restored of outcome.restoredIds) settled.add(restored)
    for (const failed of outcome.failedIds) settled.add(failed)
    restoredIds.push(...outcome.restoredIds)
    failedIds.push(...outcome.failedIds)
  }

  return { restoredIds, failedIds }
}

export async function updateSessionTitle(
  sessionId: string,
  title: string,
  options?: { directory?: string | null; expectedRuntimeKey?: string; signal?: AbortSignal; byUser?: boolean },
): Promise<void> {
  const runtimeContext = captureSessionActionRuntime()
  if (options?.expectedRuntimeKey && options.expectedRuntimeKey !== runtimeContext.runtimeKey) throw new Error("runtime changed")
  if (options?.signal) options.signal.throwIfAborted()
  else cancelSessionTitleGeneration(sessionId)
  const sessionDirectory = options?.directory ?? getSessionDirectory(sessionId)
  const held = useGlobalSessionsStore.getState().entityById.get(sessionId)
  const native = isNativeSessionId(sessionId)
  let session: Session
  let shown: Session | null = null
  if (native) {
    session = await renameSessionRemotely(sessionId, sessionDirectory, title)
  } else {
    shown = held
      ? await writeShownTitle(held, title, () => opencodeClient.renameSession(sessionId, title, sessionDirectory))
      : await opencodeClient.renameSession(sessionId, title, sessionDirectory).then(() => null)
    session = shown ?? await opencodeClient.getSession(sessionId, sessionDirectory)
  }
  assertSessionActionRuntimeCurrent(runtimeContext)
  options?.signal?.throwIfAborted()
  if (!shown) useGlobalSessionsStore.getState().upsertSession(session)
  mirrorSessionIntoLiveStores(session, sessionDirectory)
  // A name the user gave is theirs: the agent's `work.name` keeps it. The
  // rename itself has succeeded, so a failed note only lets the agent rename
  // it later, which is no reason to report the rename as failed.
  if (options?.byUser) {
    await (native
      ? patchSessionMetadata(sessionId, sessionDirectory, (metadata) => withUserWorkTitle(metadata, title), runtimeContext)
      : patchShownSessionMetadata(sessionId, sessionDirectory, (metadata) => withUserWorkTitle(metadata, title), options.expectedRuntimeKey ?? getRuntimeKey()))
      .catch(() => undefined)
  }
}

export function markSessionStatus(sessionId: string, directory: string | null | undefined, type: "busy" | "idle"): void {
  const store = directory ? dirStoreForDirectory(directory) : dirStore()
  const current = store.getState()
  store.setState({
    session_status: {
      ...current.session_status,
      [sessionId]: { type },
    },
  })
}

export async function optimisticSend(input: Pick<SendMessageOptions, "messageIds"> & {
  providerID?: string
  modelID?: string
  agent?: string
  runtimeKey?: string
  sessionId: string
  content: string
  directory?: string | null
  files?: Array<{ type: "file"; mime: string; url: string; filename: string }>
  context?: SyntheticContextInput[]
  leadingContext?: Promise<SyntheticContextInput | null>
  messageId?: string
  ready?: Promise<unknown>
  appendSubmissions?: () => void
  onMessageID?: (messageID: string) => void
  beforeOptimisticInsert?: () => void | Promise<void>
  expectedRuntime?: { runtimeKey: string; generation: number }
  onOptimisticInsert?: (messageID: string) => void
  markBusy?: boolean
  steer?: boolean
  send: (messageID: string, context: SyntheticContextInput[], commitRevert?: () => Promise<void>) => Promise<void>
}): Promise<void> {
  if (!_optimisticAdd || !_optimisticRemove) {
    throw new Error("Optimistic refs not set — is useSync() mounted?")
  }
  const optimisticAdd = _optimisticAdd
  const optimisticRemove = _optimisticRemove
  const optimisticConfirm = _optimisticConfirm

  const isCurrentRuntime = captureRuntimeInstance()
  const isSendRuntimeCurrent = () => isCurrentRuntime() && (!input.runtimeKey || input.runtimeKey === getRuntimeKey())
  const assertExpectedRuntime = () => {
    if (
      input.expectedRuntime
      && (
        getRuntimeKey() !== input.expectedRuntime.runtimeKey
        || getRuntimeEndpointGeneration() !== input.expectedRuntime.generation
      )
    ) throw new RuntimeContextChangedError()
  }
  const assertCapturedRuntime = () => {
    if (!isSendRuntimeCurrent()) {
      throw new Error("Message was not sent because the runtime changed.")
    }
  }
  const assertRuntimeUnchanged = () => {
    assertExpectedRuntime()
    assertCapturedRuntime()
  }
  assertRuntimeUnchanged()
  if (!isNativeSessionId(input.sessionId)) await waitForConnectionOrThrow()
  assertRuntimeUnchanged()
  await waitForPendingRevert(input.sessionId, input.directory)
  assertRuntimeUnchanged()
  await input.beforeOptimisticInsert?.()
  assertRuntimeUnchanged()
  input.appendSubmissions?.()

  const targetDirectory = input.directory ?? dir()
  const store = targetDirectory ? dirStoreForDirectory(targetDirectory) : dirStore()
  const stateBeforeSend = store.getState()
  const markedBusyFromIdle = shouldMarkBusyFromIdle(stateBeforeSend.session_status[input.sessionId], input.markBusy)
  const sessionBeforeSend = stateBeforeSend.session?.find((session) => session.id === input.sessionId) ?? getGlobalSessionSnapshot(input.sessionId) ?? undefined
  const revertMessageID = sessionBeforeSend?.revert?.messageID
  const messagesBeforeSend = stateBeforeSend.message[input.sessionId] ?? []
  const revertedMessages = messagesFrom(messagesBeforeSend, revertMessageID).filter((message) => !isCachedTranscriptRecord(message))
  const revertedParts = new Map(
    revertedMessages.map((message) => [message.id, stateBeforeSend.part[message.id] ?? []] as const),
  )

  if (revertMessageID) {
    const session = stateBeforeSend.session.map((candidate) => (
      candidate.id === input.sessionId ? { ...candidate, revert: undefined } as Session : candidate
    ))
    const message = {
      ...stateBeforeSend.message,
      [input.sessionId]: messagesBefore(messagesBeforeSend, revertMessageID),
    }
    const part = { ...stateBeforeSend.part }
    for (const revertedMessage of revertedMessages) delete part[revertedMessage.id]
    store.setState({ session, message, part })

    for (const revertedMessage of revertedMessages) {
      _optimisticConfirm?.({
        sessionID: input.sessionId,
        directory: targetDirectory,
        messageID: revertedMessage.id,
      })
    }
  }

  const leadingContextID = input.leadingContext ? ascendingId("msg") : null
  const context = (input.context ?? [])
    .filter((item) => item.text.trim())
    .map((item) => ({ ...item, id: item.id ?? ascendingId("msg") }))
  const messageID = input.messageId ?? input.messageIds?.message ?? ascendingId("msg")
  input.onMessageID?.(messageID)
  const newContext = context.filter((item) => !messagesBeforeSend.some((message) => message.id === item.id))
  const optimisticIDs = [...newContext.map((item) => item.id), messageID]

  const native = isNativeSessionId(input.sessionId)
  const optimisticParts: Part[] = input.content.length > 0
    ? [{ id: native ? `${messageID}_p0` : partIds.userText(messageID), sessionID: input.sessionId, messageID, type: "text", text: input.content }]
    : []
  if (input.files) {
    input.files.forEach((file, index) => {
      optimisticParts.push(compactHistoryFile({
        id: native ? `${messageID}_f${index}` : partIds.userFile(messageID, index),
        sessionID: input.sessionId,
        messageID,
        type: "file",
        mime: file.mime,
        url: file.url,
        filename: file.filename,
      }))
    })
  }

  const created = Date.now()
  const optimisticMessage: UserMessage = createOptimisticUserMessage(input.sessionId, messageID, created, input.steer)
  if (native) {
    optimisticMessage.agent = input.agent
    if (input.providerID && input.modelID) optimisticMessage.model = { providerID: input.providerID, modelID: input.modelID }
  }

  const addSyntheticContext = (item: SyntheticContextInput & { id: string }) => {
    const synthetic: SyntheticMessage = compact({
      id: item.id,
      role: "synthetic",
      sessionID: input.sessionId,
      time: { created },
      text: item.text,
      description: item.description,
      metadata: item.metadata ? toJsonRecord(item.metadata) : undefined,
    })
    optimisticAdd({ sessionID: input.sessionId, directory: targetDirectory, message: synthetic, parts: [] })
  }
  for (const item of newContext) addSyntheticContext(item)
  optimisticAdd({
    sessionID: input.sessionId,
    directory: targetDirectory,
    message: optimisticMessage,
    parts: optimisticParts,
  })
  input.onOptimisticInsert?.(messageID)

  if (markedBusyFromIdle) {
    markSessionStatus(input.sessionId, targetDirectory, "busy")
    setGlobalSessionStatus(input.sessionId, targetDirectory, "busy", { optimistic: true })
  }

  let revertCommitSent = false
  let revertCommitted = false
  const commitRevert = revertMessageID
    ? async () => {
        revertCommitSent = true
        await commitSessionRevert(input.sessionId, targetDirectory)
        revertCommitted = true
      }
    : undefined

  const releasePrompt = trackPromptInFlight(input.sessionId, markedBusyFromIdle)
  let requestSent = false
  const background = watchAppBackground()
  try {
    let sentContext = context
    if (input.leadingContext && leadingContextID) {
      const leading = await input.leadingContext
      if (leading?.text.trim()) {
        const leadingItem = { ...leading, id: leadingContextID }
        addSyntheticContext(leadingItem)
        optimisticIDs.unshift(leadingContextID)
        sentContext = [leadingItem, ...context]
      }
    }
    await input.ready
    assertRuntimeUnchanged()
    requestSent = true
    await input.send(messageID, sentContext, commitRevert)
    for (const id of optimisticIDs) _optimisticAdmit?.({ sessionID: input.sessionId, directory: targetDirectory, messageID: id })
    releasePrompt(true)
  } catch (error) {
    assertExpectedRuntime()
    const status = getErrorStatus(error)
    const capturedRuntimeCurrent = !input.runtimeKey || input.runtimeKey === getRuntimeKey()
    const ambiguousFailure = requestSent && capturedRuntimeCurrent && isAmbiguousSendFailure(error)
    const confirmation = ambiguousFailure
      ? await fetchRecentSendConfirmationRecords(input.sessionId, messageID, targetDirectory, assertExpectedRuntime, isSendRuntimeCurrent, background.seen())
      : null
    assertExpectedRuntime()

    if (confirmation?.outcome === "confirmed") {
      if (confirmation.records) {
        materializeConfirmedSendRecords(store, input.sessionId, optimisticIDs, confirmation.records)
        for (const id of optimisticIDs) optimisticConfirm?.({ sessionID: input.sessionId, directory: targetDirectory, messageID: id })
      } else {
        const rows = store.getState().message[input.sessionId] ?? []
        for (const id of optimisticIDs) {
          const echoed = rows.some((row) => row.id === id && !isUnechoedOptimistic(row))
          ;(echoed ? optimisticConfirm : optimisticRemove)?.({ sessionID: input.sessionId, directory: targetDirectory, messageID: id })
        }
        if (targetDirectory) {
          void getImperativeSessionMessageLoader()?.refreshTail({ directory: targetDirectory, sessionID: input.sessionId }, MESSAGE_REFETCH_LIMIT)
        }
      }
      releasePrompt(true)
      if (confirmation.resumedFromBackground && targetDirectory) {
        void reconcileConfirmedSendStatus(store, input.sessionId, targetDirectory, isSendRuntimeCurrent)
      }
      return
    }

    if (confirmation?.outcome === "unknown") {
      // The server could not be reached to confirm the send. The message may
      // already be accepted; rolling it back now lets the composer re-send a
      // prompt the engine is already answering. Keep the optimistic message in
      // place and resolve the outcome on a timer instead.
      recordSendFailure({
        sessionId: input.sessionId,
        messageId: messageID,
        directory: targetDirectory ?? null,
        status,
        ambiguous: true,
        confirmationChecked: true,
        reason: error instanceof Error ? error.message : String(error),
      })
      scheduleUnconfirmedSendResolution({
        runtimeKey: input.runtimeKey ?? getRuntimeKey(),
        sessionId: input.sessionId,
        messageId: messageID,
        directory: targetDirectory ?? null,
        content: input.content,
        startedAt: Date.now(),
        attempts: 0,
      })
      throw new UnconfirmedSendError(input.sessionId, messageID, targetDirectory ?? null)
    }

    const failureRecord = {
      sessionId: input.sessionId,
      messageId: messageID,
      directory: targetDirectory ?? null,
      status,
      ambiguous: ambiguousFailure,
      confirmationChecked: ambiguousFailure,
      reason: error instanceof Error ? error.message : String(error),
    }
    recordSendFailure(failureRecord)
    console.warn("[session-actions] prompt send rejected; rolling back optimistic message", failureRecord)

    let revertStaged = !revertCommitted
    if (revertCommitSent && !revertCommitted && ambiguousFailure && isSendRuntimeCurrent()) {
      revertStaged = await opencodeClient.getSession(input.sessionId, targetDirectory).then((record) => !!record.revert, () => true)
    }

    const rollbackDirectory = isSendRuntimeCurrent() ? (getSessionDirectory(input.sessionId) ?? targetDirectory) : targetDirectory
    const rollbackStore = isSendRuntimeCurrent() && rollbackDirectory && rollbackDirectory !== targetDirectory
      ? dirStoreForDirectory(rollbackDirectory)
      : store
    const rowsAtFailure = rollbackStore.getState().message[input.sessionId] ?? []
    for (const optimisticID of optimisticIDs) {
      const confirmed = optimisticID !== messageID && rowsAtFailure.some((row) => row.id === optimisticID && !isUnechoedOptimistic(row))
      ;(confirmed ? optimisticConfirm : optimisticRemove)?.({ sessionID: input.sessionId, directory: rollbackDirectory, messageID: optimisticID })
    }
    const rollbackState = rollbackStore.getState()
    let session = rollbackState.session
    let message = rollbackState.message
    let part = rollbackState.part

    if (revertMessageID && revertStaged) {
      session = rollbackState.session.map((candidate) => (
        candidate.id === input.sessionId ? { ...candidate, revert: sessionBeforeSend?.revert } as Session : candidate
      ))
      message = {
        ...rollbackState.message,
        [input.sessionId]: mergeMessages(rollbackState.message[input.sessionId] ?? [], revertedMessages),
      }
      part = { ...rollbackState.part }
      for (const [revertedMessageID, parts] of revertedParts) {
        part[revertedMessageID] = parts
      }
    }

    const restoreIdle = releasePrompt(false)
    rollbackStore.setState(createOptimisticRollbackPatch(
      rollbackState.session_status, input.sessionId, session, message, part, restoreIdle,
    ))
    if (restoreIdle) setGlobalSessionStatus(input.sessionId, targetDirectory, "idle")
    throw error
  } finally {
    background.stop()
    releasePrompt()
  }
}

const SEND_CONFIRMATION_REFETCH_LIMIT = 30
const SEND_CONFIRMATION_REFETCH_ATTEMPTS = 3
const SEND_CONFIRMATION_REFETCH_BASE_RETRY_MS = 250
const SEND_CONFIRMATION_RECONNECT_TIMEOUT_MS = 3000
const SEND_CONFIRMATION_RECONNECT_POLL_MS = 100

type SendConfirmationOutcome =
  | { outcome: "confirmed"; resumedFromBackground?: boolean; records?: Array<{ info: Message; parts: Part[] }> }
  | { outcome: "not-found" }
  | { outcome: "unknown" }

async function fetchRecentSendConfirmationRecords(
  sessionId: string,
  messageID: string,
  directory?: string | null,
  assertExpectedRuntime?: () => void,
  isCurrentRuntime = captureRuntimeInstance(),
  backgrounded = false,
): Promise<SendConfirmationOutcome> {
  if (!isNativeSessionId(sessionId)) {
    let absent = false
    const confirmed = await confirmOpenCodeSend(sessionId, messageID, directory, isCurrentRuntime, undefined, backgrounded, () => { absent = true })
    assertExpectedRuntime?.()
    if (!confirmed) return { outcome: absent || !isCurrentRuntime() ? "not-found" : "unknown" }
    return { outcome: "confirmed", resumedFromBackground: confirmed.resumedFromBackground, ...(confirmed.kind === "tail" && { records: confirmed.records }) }
  }
  // Bounded: a connection that never returns must still let the send fail
  // rather than hang the composer.
  const reconnectDeadline = Date.now() + SEND_CONFIRMATION_RECONNECT_TIMEOUT_MS
  while (!useConfigStore.getState().isConnected && Date.now() < reconnectDeadline) {
    await wait(SEND_CONFIRMATION_RECONNECT_POLL_MS)
  }

  // A refetch that fails is not evidence the message is absent — it is no
  // evidence at all. Only a successful query may answer "not found"; queries
  // that all fail must surface as "unknown" so the caller can keep the
  // optimistic message instead of rolling back a possibly-accepted prompt.
  let anyQuerySucceeded = false
  for (let attempt = 0; attempt < SEND_CONFIRMATION_REFETCH_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await wait(SEND_CONFIRMATION_REFETCH_BASE_RETRY_MS * 2 ** (attempt - 1))
    assertExpectedRuntime?.()
    try {
      const { records } = await requireNativeAgents().loadMessages(sessionId, requireNativeDirectory(directory), { limit: SEND_CONFIRMATION_REFETCH_LIMIT })
      anyQuerySucceeded = true
      if (records.some((record) => record.info.id === messageID)) {
        assertExpectedRuntime?.()
        return { outcome: "confirmed", records }
      }
    } catch {
      // Confirmation is best-effort; a failed query keeps the outcome unknown.
    }
    assertExpectedRuntime?.()
  }
  return anyQuerySucceeded ? { outcome: "not-found" } : { outcome: "unknown" }
}

function scheduleUnconfirmedSendResolution(entry: UnconfirmedSendEntry): void {
  const key = unconfirmedSendKey(entry.sessionId, entry.messageId)
  if (unconfirmedSendTimers.has(key)) return
  const backoffDelay = entry.attempts === 0
    ? UNCONFIRMED_SEND_FIRST_CHECK_MS
    : UNCONFIRMED_SEND_CHECK_BACKOFF_MS * 2 ** Math.min(entry.attempts - 1, 4)
  // Never let a backoff step overshoot the total wait cap by much: the final
  // resolution must run at (or very near) the cap so the user is not left
  // waiting for the next full backoff interval.
  const remainingBudget = Math.max(UNCONFIRMED_SEND_MAX_WAIT_MS - (Date.now() - entry.startedAt), 0)
  const delay = Math.min(backoffDelay, remainingBudget)
  const timer = setTimeout(() => {
    unconfirmedSendTimers.delete(key)
    void resolveUnconfirmedSend(entry)
  }, delay)
  unconfirmedSendTimers.set(key, timer)
}

async function resolveUnconfirmedSend(entry: UnconfirmedSendEntry): Promise<void> {
  // A runtime switch disposes the old runtime's stores and optimistic state;
  // never mutate state under a runtime that no longer owns this entry.
  if (entry.runtimeKey !== getRuntimeKey()) return

  let confirmation: SendConfirmationOutcome = { outcome: "unknown" }
  try {
    confirmation = await fetchRecentSendConfirmationRecords(entry.sessionId, entry.messageId, entry.directory)
  } catch {
    confirmation = { outcome: "unknown" }
  }

  if (entry.runtimeKey !== getRuntimeKey()) return

  if (confirmation.outcome === "confirmed") {
    const store = entry.directory ? dirStoreForDirectory(entry.directory) : dirStore()
    // The delayed resolver tracks the prompt alone; its captured context was
    // confirmed with the same records and has no optimistic id of its own here.
    if (confirmation.records) materializeConfirmedSendRecords(store, entry.sessionId, [entry.messageId], confirmation.records)
    else if (entry.directory) void getImperativeSessionMessageLoader()?.refreshTail({ directory: entry.directory, sessionID: entry.sessionId }, MESSAGE_REFETCH_LIMIT)
    _optimisticConfirm?.({
      sessionID: entry.sessionId,
      directory: entry.directory,
      messageID: entry.messageId,
    })
    return
  }

  if (confirmation.outcome === "not-found") {
    rollbackUnconfirmedSend(entry)
    return
  }

  // Still unreachable: keep the optimistic message and try again later until
  // the total wait cap forces a rollback so the user is not blocked forever.
  if (Date.now() - entry.startedAt >= UNCONFIRMED_SEND_MAX_WAIT_MS) {
    rollbackUnconfirmedSend(entry)
    return
  }
  scheduleUnconfirmedSendResolution({ ...entry, attempts: entry.attempts + 1 })
}

export function resolveUnconfirmedSendNow(entry: UnconfirmedSendEntry): void {
  void resolveUnconfirmedSend(entry)
}

function rollbackUnconfirmedSend(entry: UnconfirmedSendEntry): void {
  const store = entry.directory ? dirStoreForDirectory(entry.directory) : dirStore()

  // The loader's optimisticRemove clears the shadow AND the visible store
  // message; it is safe when the message is already gone (e.g. the runtime
  // disposed the store), so a late rollback can never clobber authoritative
  // state.
  _optimisticRemove?.({
    sessionID: entry.sessionId,
    directory: entry.directory,
    messageID: entry.messageId,
  })
  store.setState({
    session_status: {
      ...store.getState().session_status,
      [entry.sessionId]: { type: "idle" as const },
    },
  })
  setGlobalSessionStatus(entry.sessionId, entry.directory, "idle")
  recordSendFailure({
    sessionId: entry.sessionId,
    messageId: entry.messageId,
    directory: entry.directory,
    status: null,
    ambiguous: true,
    confirmationChecked: true,
    reason: "unconfirmed send resolved as not sent",
  })

  const rollback: UnconfirmedSendRollback = {
    runtimeKey: entry.runtimeKey,
    sessionId: entry.sessionId,
    messageId: entry.messageId,
    directory: entry.directory,
    content: entry.content,
  }
  for (const listener of unconfirmedSendRollbackListeners) {
    try {
      listener(rollback)
    } catch (error) {
      console.error("[session-actions] unconfirmed send rollback listener failed", error)
    }
  }
}

function materializeConfirmedSendRecords(
  store: DirectoryStoreApi,
  sessionId: string,
  optimisticIDs: readonly string[],
  records: Array<{ info: Message; parts: Part[] }>,
): void {
  const optimistic = new Set(optimisticIDs)
  const confirmed = new Map(records.map((record) => [record.info.id, record.info]))
  store.setState((state) => {
    const currentMessages = state.message[sessionId]
    const message = { ...state.message }
    const part = { ...state.part }
    if (currentMessages) {
      message[sessionId] = currentMessages.flatMap((info) => optimistic.has(info.id) ? confirmed.get(info.id) ?? [] : [info])
    }
    for (const optimisticID of optimisticIDs) delete part[optimisticID]

    const materialized = materializeSessionSnapshots(
      { ...state, message, part },
      sessionId,
      records,
    )
    return { message: materialized.message, part: materialized.part }
  })
}


export async function compactNativeSession(
  sessionId: string,
  selection: { providerID: string; modelID: string; variant?: string | null; agent?: string; instructions?: string },
): Promise<void> {
  const { directory } = dirStoreForSession(sessionId)
  const request: NativeCompactRequest = {
    directory: requireNativeDirectory(directory),
    model: { providerID: selection.providerID, modelID: selection.modelID },
    agent: nativeAgentOf(selection.agent),
  }
  if (selection.variant) request.variant = selection.variant
  if (selection.instructions !== undefined) request.instructions = selection.instructions
  await requireNativeAgents().compact(sessionId, request)
}

export async function abortCurrentOperation(sessionId: string, options?: { resume?: boolean }): Promise<void> {
  if (isNativeSessionId(sessionId)) {
    try {
      await requireNativeAgents().abort(sessionId)
    } catch (error) {
      console.error("[session-actions] native abort failed", error)
    }
    return
  }
  // The abort must carry the SESSION'S directory, not the active UI directory:
  // OpenCode routes the request to the per-directory instance, and an abort
  // sent to the wrong instance cancels nothing while still returning 200 true
  // (the "stop button does nothing" report — sessions in another project/
  // worktree than the UI's current directory could never be aborted).
  const { directory } = dirStoreForSession(sessionId)
  try {
    await opencodeClient.abortSession(sessionId, directory, options)
  } catch (error) {
    console.error("[session-actions] abort failed", error)
  }
}


export async function respondToPermission(
  sessionId: string,
  requestId: string,
  response: "once" | "always" | "reject",
  directoryOverride?: string,
  message?: string,
): Promise<void> {
  await waitForConnectionOrThrow()
  const directory = directoryOverride || (await resolveBlockingRequestTarget(
    sessionId,
    resolveDirectoryForBlockingRequest("permission", sessionId, requestId) || getSessionDirectory(sessionId),
  )).directory
  try {
    const feedback = response === "reject" ? message?.trim() || undefined : undefined
    if (await opencodeClient.replyToPermission(sessionId, requestId, response, { directory, message: feedback }) !== true) {
      throw new Error("Permission reply failed")
    }
  } catch (error) {
    if (isPermissionRequestNotFoundError(error)) {
      removePermissionRequestFromChildStores(sessionId, requestId)
    }
    if (error instanceof Error && isRequestSettledError(error)) settleBlockingRequest("permissions", sessionId, requestId)
    throw error
  }
}

export async function dismissPermission(sessionId: string, requestId: string): Promise<void> {
  await waitForConnectionOrThrow()
  const { directory } = await resolveBlockingRequestTarget(
    sessionId,
    resolveDirectoryForBlockingRequest("permission", sessionId, requestId) || getSessionDirectory(sessionId),
  )
  try {
    if (await opencodeClient.replyToPermission(sessionId, requestId, "reject", { directory }) !== true) {
      throw new Error("Permission dismissal failed")
    }
  } catch (error) {
    if (isPermissionRequestNotFoundError(error)) {
      removePermissionRequestFromChildStores(sessionId, requestId)
    }
    if (error instanceof Error && isRequestSettledError(error)) settleBlockingRequest("permissions", sessionId, requestId)
    throw error
  }
}

type OpenRequestCopy<T> = { store: DirectoryStoreApi; sessionId: string; request: T }

function readSendDismissableRequests<T extends { id: string }>(
  rootID: string,
  select: (state: State) => Record<string, T[]>,
): Map<string, OpenRequestCopy<T>[]> {
  const copiesByRequest = new Map<string, OpenRequestCopy<T>[]>()
  if (!rootID || !_childStores) return copiesByRequest
  const entries = [..._childStores.children].map(([directory, store]) => ({ directory, store, state: store.getState() }))
  const states = entries.map(({ state }) => state)
  const globalSessions = useGlobalSessionsStore.getState().entityById
  const findSession = (id: string) => globalSessions.get(id) ?? findLiveSessionInStates(states, id)
  const ancestry = createRequestAncestry(rootID, findSession, isSendDismissableChild)
  const rootSession = findSession(rootID)
  const rootDirectory = sessionReadDirectory(rootID, (rootSession && resolveGlobalSessionDirectory(rootSession)) ?? getSessionReplyDirectory(rootID) ?? null)

  for (const { directory, store, state } of entries) {
    let heldSubtree: Set<string> | undefined
    for (const [id, requests] of Object.entries(select(state) ?? {})) {
      if (!requests?.length || id === LOCATION_SCOPED_FORM_SESSION_ID || !ancestry.contains(id)) continue
      if (directory !== rootDirectory) {
        heldSubtree ??= computeSendDismissableSubtreeIds(state.session, rootID)
        if (!heldSubtree.has(id)) {
          const session = findSession(id)
          const ownDirectory = (session && resolveGlobalSessionDirectory(session)) ?? directory
          if (!isSessionAdmitted(directory) || sessionReadDirectory(id, ownDirectory) !== directory) continue
        }
      }
      for (const request of requests) {
        const key = blockingRequestKey(id, request.id)
        const copy = { store, sessionId: id, request }
        const copies = copiesByRequest.get(key)
        if (copies) copies.push(copy)
        else copiesByRequest.set(key, [copy])
      }
    }
  }
  return copiesByRequest
}

export async function dismissOpenPermissionsForSession(sessionId: string): Promise<boolean> {
  const toDismiss = [...readSendDismissableRequests(sessionId, (state) => state.permission).values()]
  if (toDismiss.length === 0) return false

  for (const [{ sessionId: scopedSessionId, request: permission }] of toDismiss) {
    removePermissionRequestFromChildStores(scopedSessionId, permission.id)
  }

  await Promise.all(
    toDismiss.map(async (copies) => {
      const [{ sessionId: scopedSessionId, request: permission }] = copies
      try {
        await dismissPermission(scopedSessionId, permission.id)
      } catch (error) {
        if (isPermissionRequestNotFoundError(error)) return
        console.error("[session-actions] Failed to dismiss open permission on send:", error)
        for (const copy of copies) restorePermissionRequest(copy.store, copy.sessionId, copy.request)
      }
    }),
  )
  return true
}


async function settleNativeQuestion(sessionId: string, requestId: string, settle: () => Promise<void>): Promise<void> {
  try {
    await settle()
    removeFormRequestFromChildStores(sessionId, requestId)
  } catch (error) {
    if (error instanceof NativeAgentsRequestError && error.code === NATIVE_QUESTION_GONE) {
      removeFormRequestFromChildStores(sessionId, requestId)
    }
    throw error
  }
}

export type FormAnswer = Record<string, string | number | boolean | string[]>

type FormSelection = {
  model?: { providerID: string; modelID: string; variant?: string | null }
  agent?: string
}

function resolveFormSelection(record: Session | undefined, sessionId: string): FormSelection {
  const picks = useSelectionStore.getState()
  const agentPick = picks.getSessionAgentPick(sessionId) ?? undefined
  if (
    record
    && (isReviewSession(record) || !record.parentID)
    && useSessionUIStore.getState().currentSessionId === sessionId
  ) {
    const config = useConfigStore.getState()
    return {
      agent: agentPick ?? config.currentAgentName ?? undefined,
      model: config.currentProviderId && config.currentModelId && (agentPick || isSessionModelChosen(sessionId, config.currentProviderId, config.currentModelId))
        ? {
            providerID: config.currentProviderId,
            modelID: config.currentModelId,
            variant: config.currentVariantSelection.override === null ? null : config.currentVariant,
          }
        : undefined,
    }
  }
  const recordModel = record?.model
  const modelPick = picks.getSessionModelPick(sessionId)
  const model = modelPick ?? (recordModel ? { providerId: recordModel.providerID, modelId: recordModel.id } : null)
  const agent = agentPick ?? record?.agent
  const savedEffort = model && agent
    ? picks.getAgentModelVariantForSession(sessionId, agent, model.providerId, model.modelId)
    : undefined
  const effortPicked = savedEffort !== undefined && !(recordModel
    && picks.isSessionModelSwitched(sessionId, `${recordModel.providerID}/${recordModel.id}#${recordModel.variant ?? ""}`))
  if (!model || (!modelPick && !effortPicked)) return { agent: agentPick }
  const recordEffort = recordModel?.providerID === model.providerId && recordModel.id === model.modelId
    ? recordModel.variant
    : undefined
  return {
    agent: agentPick,
    model: { providerID: model.providerId, modelID: model.modelId, variant: effortPicked ? savedEffort : recordEffort },
  }
}

async function applyFormSelection(record: Session | undefined, sessionId: string, directory: string | undefined, runtimeKey: string): Promise<() => void> {
  if (sessionId === LOCATION_SCOPED_FORM_SESSION_ID) return () => {}
  const { model, agent } = resolveFormSelection(record, sessionId)
  if (!model && !agent) return () => {}
  const settleModelPick = model
    ? useSelectionStore.getState().captureSessionModelPickSettlement(sessionId, model.providerID, model.modelID, runtimeKey)
    : undefined
  const selection = await resolveCheckedSendSelection(sessionId, directory, {
    providerID: model?.providerID ?? "",
    modelID: model?.modelID ?? "",
    variant: model?.variant,
    agent,
  })
  await opencodeClient.applySendSelection(
    sessionId,
    { model: model ? selection.model : undefined, agent: selection.agent },
    directory,
    runtimeKey,
  )
  return () => settleModelPick?.()
}

export async function applyModelPickToRetry(sessionId: string, directory: string | undefined): Promise<void> {
  const pick = useSelectionStore.getState().getSessionModelPick(sessionId)
  if (!pick || isAutoModel(pick.providerId, pick.modelId)) return
  const { model } = resolveFormSelection(findSessionRecordAnywhere(sessionId, directory), sessionId)
  if (model?.providerID !== pick.providerId || model.modelID !== pick.modelId) return
  const settleModelPick = useSelectionStore.getState().captureSessionModelPickSettlement(sessionId, model.providerID, model.modelID)
  await opencodeClient.switchSessionModel(sessionId, { providerID: model.providerID, id: model.modelID, variant: model.variant }, directory)
  settleModelPick()
}

export async function replyToForm(
  sessionId: string,
  formId: string,
  answer: FormAnswer,
  execution?: import('@/lib/api/types').NativePlanExecutionChoice,
): Promise<void> {
  if (isNativeSessionId(sessionId)) {
    const runtime = execution ? captureSessionActionRuntime() : null
    const selections = useSelectionStore.getState()
    const previous = selections.getSessionModelSelection(sessionId)
    const previousAgent = selections.getSessionAgentSelection(sessionId)
    const configBefore = useConfigStore.getState()
    const previousConfig = { provider: configBefore.currentProviderId, model: configBefore.currentModelId, variant: configBefore.currentVariant }
    const directory = execution ? getRequestReplyDirectory('form', sessionId, formId) : undefined
    const answers = nativeQuestionAnswers(answer)
    await settleNativeQuestion(sessionId, formId, () => execution
      ? requireNativeAgents().replyQuestion(formId, answers, execution)
      : requireNativeAgents().replyQuestion(formId, answers))
    if (execution?.expectedRevision !== undefined && directory && runtime && isSessionActionRuntimeCurrent(runtime)) {
      try {
        const updated = await requireNativeAgents().getSession(sessionId, directory)
        if (isSessionActionRuntimeCurrent(runtime)) {
          const global = useGlobalSessionsStore.getState().entityById.get(updated.id)
          if (!global || !shouldSkipStaleSessionEvent(global, updated)) useGlobalSessionsStore.getState().upsertSession(updated)
          const held = getDirectoryState(directory)?.session.find((session) => session.id === updated.id)
          if (!held || !shouldSkipStaleSessionEvent(held, updated)) mirrorSessionIntoLiveStores(updated, directory)
        }
      } catch {
        // Approval was accepted; live session state can reconcile a failed read.
      }
    }
    if (execution && runtime && isSessionActionRuntimeCurrent(runtime)) {
      const current = useSelectionStore.getState()
      const now = current.getSessionModelSelection(sessionId)
      const source = (directory ? getDirectoryState(directory)?.session.find((session) => session.id === sessionId) : undefined)
        ?? useGlobalSessionsStore.getState().entityById.get(sessionId)
      const unified = unifiedNativeSessionState(source?.metadata)
      const newerChoice = unified && execution.expectedRevision !== undefined && unified.revision > execution.expectedRevision
        && (source?.model?.providerID !== execution.model.providerID || source.model.id !== execution.model.modelID || source.model.variant !== execution.variant)
      if (!newerChoice && previous?.providerId === now?.providerId && previous?.modelId === now?.modelId
        && previousAgent === current.getSessionAgentSelection(sessionId)) {
        current.saveSessionModelSelection(sessionId, execution.model.providerID, execution.model.modelID)
        current.saveSessionAgentSelection(sessionId, 'build')
        current.saveAgentModelForSession(sessionId, 'build', execution.model.providerID, execution.model.modelID)
        current.saveAgentModelVariantForSession(sessionId, 'build', execution.model.providerID, execution.model.modelID, execution.variant ?? null)
        const config = useConfigStore.getState()
        if (useSessionUIStore.getState().currentSessionId === sessionId && config.currentProviderId === previousConfig.provider
          && config.currentModelId === previousConfig.model && config.currentVariant === previousConfig.variant) {
          config.setProvider(execution.model.providerID)
          config.setModel(execution.model.modelID)
          config.setAgent('build', { keepModel: true })
          config.setCurrentVariantOverride(execution.variant ?? null, execution.variant)
        }
      }
    }
    return
  }
  const isCurrentRuntime = captureRuntimeInstance()
  const isReplaced = watchFormReplacement(_childStores, sessionId, formId)
  const runtimeKey = getRuntimeKey()
  const assertRuntimeCurrent = () => {
    if (!isCurrentRuntime()) throw new Error("Form reply was cancelled because the runtime changed.")
  }
  await waitForConnectionOrThrow()
  assertRuntimeCurrent()
  try {
    const { record, directory: replyDirectory } = await resolveBlockingRequestTarget(
      sessionId,
      getRequestReplyDirectory("form", sessionId, formId),
    )
    const settleSelection = await applyFormSelection(record, sessionId, replyDirectory, runtimeKey)
    assertRuntimeCurrent()
    if (isReplaced()) throw formReplacedError()
    if (await opencodeClient.replyToForm(sessionId, formId, answer, replyDirectory) !== true) {
      throw new Error("Form reply failed")
    }
    if (!isCurrentRuntime()) return
    settleSelection()
    if (isReplaced()) return
    removeFormRequestFromChildStores(sessionId, formId)
    settleBlockingRequest("forms", sessionId, formId)
    noteLocalFormReplied(sessionId, formId)
  } catch (error) {
    if (isCurrentRuntime() && error instanceof Error && isFormGoneError(error) && !isReplaced()) {
      removeFormRequestFromChildStores(sessionId, formId)
      if (isRequestSettledError(error)) settleBlockingRequest("forms", sessionId, formId)
      recoverStaleBlockingRequest(sessionId)
    }
    throw error
  }
}

export async function cancelForm(sessionId: string, formId: string, message?: string): Promise<void> {
  const isReplaced = watchFormReplacement(_childStores, sessionId, formId)
  if (!isNativeSessionId(sessionId)) await waitForConnectionOrThrow()
  if (isNativeSessionId(sessionId)) {
    await settleNativeQuestion(sessionId, formId, () => requireNativeAgents().rejectQuestion(formId))
    return
  }
  const { directory } = await resolveBlockingRequestTarget(sessionId, getRequestReplyDirectory("form", sessionId, formId))
  try {
    if (isReplaced()) throw formReplacedError()
    if (await opencodeClient.cancelForm(sessionId, formId, directory, message) !== true) {
      throw new Error("Form cancellation failed")
    }
    if (isReplaced()) return
    removeFormRequestFromChildStores(sessionId, formId)
    settleBlockingRequest("forms", sessionId, formId)
    noteLocalFormCancelled(sessionId, formId, message)
  } catch (error) {
    if (error instanceof Error && isFormGoneError(error) && !isReplaced()) {
      removeFormRequestFromChildStores(sessionId, formId)
      if (isRequestSettledError(error)) settleBlockingRequest("forms", sessionId, formId)
      recoverStaleBlockingRequest(sessionId)
    }
    throw error
  }
}

type RecoveredAnswerSelection = {
  providerID: string
  modelID: string
  agent?: string
  variant?: string
}

function recoveredAnswerSelection(question: RecoveredQuestion): RecoveredAnswerSelection {
  const state = dirStoreForDirectory(question.directory).getState()
  const message = state.message[question.sessionID]?.find((candidate) => candidate.id === question.toolMessageID)
  if (message?.role === "assistant") {
    return {
      providerID: message.providerID,
      modelID: message.modelID,
      agent: message.agent,
      variant: message.variant,
    }
  }
  const session = state.session.find((candidate) => candidate.id === question.sessionID) ?? getGlobalSessionSnapshot(question.sessionID) ?? undefined
  if (session?.model) {
    return {
      providerID: session.model.providerID,
      modelID: session.model.id,
      agent: session.agent,
      variant: session.model.variant,
    }
  }
  const saved = useSelectionStore.getState().getSessionModelSelection(question.sessionID)
  if (saved) {
    return {
      providerID: saved.providerId,
      modelID: saved.modelId,
      agent: useSelectionStore.getState().getSessionAgentSelection(question.sessionID) ?? undefined,
    }
  }
  throw new Error("No model is recorded for this question")
}

export async function sendRecoveredFormAnswer(question: RecoveredQuestion, text: string): Promise<void> {
  const runtimeKey = getRuntimeKey()
  const isCurrentRuntime = captureRuntimeInstance()
  const deferred = question.evidence === "deferred-on-send"
  await submitRecoveredAnswer(question.sessionID, question.form.id, async () => {
    const selection = recoveredAnswerSelection(question)
    await useSessionUIStore.getState().sendMessage(
      deferred ? `${DEFERRED_ANSWER_LEAD_IN}\n\n${text}` : text,
      selection.providerID,
      selection.modelID,
      selection.agent,
      undefined,
      undefined,
      undefined,
      selection.variant,
      "normal",
      {
        userInitiated: true,
        queuedGoal: null,
        target: { runtimeKey, sessionId: question.sessionID, directory: question.directory },
        metadata: deferred ? deferredAnswerMetadata(question.form.id) : undefined, keepSessionModel: true,
      },
    )
    if (isCurrentRuntime()) noteLocalFormReplied(question.sessionID, question.form.id)
  })
}

function openFormReleaseKeys(): Set<string> {
  const keys = new Set<string>()
  for (const [, store] of _childStores?.children ?? []) {
    for (const forms of Object.values(store.getState().form ?? {})) {
      for (const form of forms ?? []) {
        const tool = formToolLink(form)
        if (tool) keys.add(formReleaseKey(form, tool))
      }
    }
  }
  return keys
}

const formToolReads = new Map<string, { read: Promise<boolean>; isCurrentRuntime: () => boolean }>()

function readFormToolLink(form: FormRequest): Promise<boolean> {
  const tool = formToolLink(form)
  if (!tool) return Promise.resolve(false)
  const key = formReleaseKey(form, tool)
  const existing = formToolReads.get(key)
  if (existing?.isCurrentRuntime()) return existing.read
  const isCurrentRuntime = captureRuntimeInstance()
  const read = (async () => {
    try {
      const { directory } = await resolveBlockingRequestTarget(form.sessionID, getRequestReplyDirectory("form", form.sessionID, form.id))
      const parts = { [tool.messageID]: (await opencodeClient.getSessionMessage(form.sessionID, tool.messageID, directory)).parts }
      if (!isCurrentRuntime()) return false
      if (formTurnHold(form, parts) !== "released") return isWaitingQuestionCall(form, parts)
      const openKeys = openFormReleaseKeys()
      if (openKeys.has(key)) noteFormToolReleased(key, openKeys)
    } catch (error) {
      console.error("[session-actions] Could not read the tool call of an open form:", error)
    }
    return false
  })().finally(() => {
    if (formToolReads.get(key)?.read === read) formToolReads.delete(key)
  })
  formToolReads.set(key, { read, isCurrentRuntime })
  return read
}

export function readUnloadedFormToolLinks(sessionId: string): void {
  const releasedForms = useRecoverableQuestionsStore.getState().releasedForms
  for (const [, store] of _childStores?.children ?? []) {
    const state = store.getState()
    for (const form of state.form?.[sessionId] ?? []) {
      if (formTurnHold(form, state.part, releasedForms) === "unknown") void readFormToolLink(form)
    }
  }
}

type OpenFormCopy = OpenRequestCopy<FormRequest>

function formCopiesHold(copies: readonly OpenFormCopy[]): "holds" | "released" | "unknown" {
  const releasedForms = useRecoverableQuestionsStore.getState().releasedForms
  const holds = copies.map(({ store, request }) => formTurnHold(request, store.getState().part, releasedForms))
  if (holds.includes("released")) return "released"
  return holds.includes("unknown") ? "unknown" : "holds"
}

export async function dismissOpenFormsForSession(
  sessionId: string,
  options?: { deferQuestions?: boolean },
): Promise<{ dismissed: boolean; deferred: readonly FormRequest[] }> {
  const nothing = { dismissed: false, deferred: [] }
  const isCurrentRuntime = captureRuntimeInstance()
  const copiesByForm = readSendDismissableRequests(sessionId, (state) => state.form)

  const unread = [...copiesByForm.values()].filter((copies) => formCopiesHold(copies) === "unknown")
  const readAsWaitingQuestion = new Set<readonly OpenFormCopy[]>()
  if (unread.length > 0) {
    await Promise.all(unread.map(async (copies) => {
      if (await readFormToolLink(copies[0].request)) readAsWaitingQuestion.add(copies)
    }))
    if (!isCurrentRuntime()) return nothing
  }
  const deferred: FormRequest[] = []
  const toDismiss: OpenFormCopy[][] = []
  for (const copies of copiesByForm.values()) {
    if (formCopiesHold(copies) === "released") continue
    const deferrable = options?.deferQuestions && copies[0].sessionId === sessionId
      && (readAsWaitingQuestion.has(copies) || copies.some(({ store, request }) => isWaitingQuestionCall(request, store.getState().part)))
    if (deferrable) deferred.push(copies[0].request)
    else toDismiss.push(copies)
  }
  if (toDismiss.length === 0) return { dismissed: false, deferred }

  for (const [{ sessionId: scopedSessionId, request: form }] of toDismiss) {
    removeFormRequestFromChildStores(scopedSessionId, form.id)
  }

  await Promise.all(
    toDismiss.map(async (copies) => {
      const [{ sessionId: scopedSessionId, request: form }] = copies
      try {
        await cancelForm(scopedSessionId, form.id)
      } catch (error) {
        if (error instanceof Error && isFormGoneError(error)) return
        if (error instanceof NativeAgentsRequestError && error.code === NATIVE_QUESTION_GONE) return
        // Swallow: a failed cancellation must not block the send. The next
        // form.created / form.cancelled event reconciles the store.
        console.error("[session-actions] Failed to cancel open form on send:", error)
        for (const copy of copies) restoreFormRequest(copy.store, copy.sessionId, copy.request)
      }
    }),
  )
  return { dismissed: true, deferred }
}

export async function deferQuestionsAfterSend(forms: readonly FormRequest[], sent: SentMessage | undefined): Promise<void> {
  if (sent?.route !== "prompt") return
  await Promise.all(forms.filter((form) => form.sessionID === sent.sessionId).map(async (form) => {
    try {
      await cancelForm(form.sessionID, form.id, DEFERRED_QUESTION_NOTE)
    } catch (error) {
      if (!(error instanceof Error && isFormGoneError(error))) console.error("[session-actions] Could not defer an open question after a send:", error)
    }
  }))
}


export function runRevertOperation<T>(sessionId: string, action: () => Promise<T>, includeDescendants = true): Promise<T> {
  revertRevision += 1
  const descendants = includeDescendants ? getDescendantSessions(sessionId) : []
  const sessionIds = [sessionId, ...descendants.map(({ session }) => session.id)]
  const keys = sessionIds.map(revertKey)
  const previous = [...new Set(sessionIds.flatMap((id) => pendingRevertsForSession(id).map((entry) => entry.promise)))]
  const isCurrentRuntime = captureRuntimeInstance()
  const operation = Promise.resolve().then(async () => {
    const results = await Promise.allSettled(previous)
    const failed = results.find((result) => result.status === "rejected")
    if (failed?.status === "rejected") throw failed.reason
    if (!isCurrentRuntime()) throw new Error("Runtime changed while waiting for the revert.")
    return action()
  })
  const tracked = operation.finally(() => {
    for (const key of keys) {
      if (pendingReverts.get(key)?.promise === tracked) pendingReverts.delete(key)
    }
  })
  const entry = { rootId: sessionId, runtimeKey: getRuntimeKey(), affectsDescendants: includeDescendants, promise: tracked }
  for (const key of keys) pendingReverts.set(key, entry)
  return tracked
}

export type RevertOutcome = NonNullable<Session["revert"]> & {
  /** No snapshot of the files before the message exists, so only the conversation went back. */
  conversationOnly?: boolean
}

export function revertToMessage(sessionId: string, messageId: string, options?: { refresh?: boolean; files?: boolean; redoFrom?: string }): Promise<RevertOutcome> {
  return runRevertOperation(sessionId, async () => {
    const isCurrentRuntime = captureRuntimeInstance()
    if (options?.refresh) await refetchSessionMessages(sessionId)
    if (!isCurrentRuntime()) throw new Error("Runtime changed while waiting for the revert.")
    return stageRevertToMessage(sessionId, messageId, options?.files, options?.redoFrom)
  }, !isNativeSessionId(sessionId))
}

async function stageRevertToMessage(sessionId: string, messageId: string, requestedFiles?: boolean, redoFrom?: string): Promise<RevertOutcome> {
  const isCurrentRuntime = captureRuntimeInstance()
  const assertRuntime = () => {
    if (!isCurrentRuntime()) throw new Error("Runtime changed while staging the revert.")
  }
  const { store, directory } = dirStoreForSession(sessionId)
  const native = isNativeSessionId(sessionId)
  const files = native ? undefined : redoFrom ? await readRevertMode(sessionId, directory, redoFrom) : requestedFiles
  assertRuntime()
  const state = store.getState()

  const localTarget = state.message[sessionId]?.find((message) => message.id === messageId)
  const targetMessage = localTarget
    ?? (native ? undefined : await findSessionMessageById(sessionId, messageId, directory))
  assertRuntime()
  if (!targetMessage) throw new Error(`Cannot revert session: message ${messageId} was not found`)

  const status = state.session_status[sessionId]
  if (!native && files !== false && status && status.type !== "idle") {
    try {
      await opencodeClient.abortSession(sessionId, directory)
    } catch {
      // ignore abort errors
    }
  }
  assertRuntime()

  const messages = state.message[sessionId] ?? []
  const targetMsg = messages.find((m) => m.id === messageId)
  let messageText = ""
  let submittedFileParts: FilePart[] = []
  let submittedContextParts: readonly ContextCarrierPart[] = []
  if (targetMsg && targetMsg.role === "user") {
    const parts = state.part[messageId] ?? []
    messageText = parts
      .filter((part): part is TextPart => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim()
    submittedFileParts = parts.filter((part): part is FilePart => part.type === "file")
    submittedContextParts = contextCarriersForMessage(messages, messageId)
  }
  const revertMessageID = transcriptCutForMessage(messages, messageId)
  const restoredFiles = await historyFilesForDraft(submittedFileParts)
  assertRuntime()

  if (!native && files !== false && !(await loadSessionChildren([sessionId]))) throw new Error("Could not load the session's subsessions")
  assertRuntime()
  const descendants = native ? [] : await planRevertTree({ sessionId, messageId: revertMessageID, directory }, files === false ? [] : getDescendantSessions(sessionId),
    descendantRevertCutoff(store.getState(), targetMessage), assertRuntime, isSessionBusyNow, files)
  const stageDescendants = () => stageDescendantReverts(descendants, assertRuntime, async (plan) => (
    await stageAndReadRevert(plan.sessionId, plan.messageId, plan.turns, plan.directory, assertRuntime)
  ).session, mirrorSessionIntoKnownStores)
  assertRuntime()
  const conversationResult = files === false
    ? await stageAndReadRevert(sessionId, revertMessageID, [], directory, assertRuntime, files, redoFrom)
    : undefined

  const latestState = store.getState()
  const prevRevert = (latestState.session.find((candidate) => candidate.id === sessionId) ?? getGlobalSessionSnapshot(sessionId))?.revert
  const sessions = [...latestState.session]
  const sessionIdx = sessions.findIndex((s) => s.id === sessionId)
  if (!conversationResult && sessionIdx >= 0) {
    sessions[sessionIdx] = { ...sessions[sessionIdx], revert: { messageID: revertMessageID } }
    store.setState({ session: sessions, ...sessionMutationPatch(store.getState(), sessionId, false) })
  }

  const prevRestoreText = useInputStore.getState().pendingSessionRestores.get(sessionId) ?? null
  const draftTarget: InlineCommentDraftTarget | null = directory
    ? { directory, sessionKey: sessionId }
    : null
  const restoreIdentity = createChatDraftIdentity(getRuntimeKey(), directory, sessionId)
  const prevTargetAttachments = useInputStore.getState().getAttachedFiles(restoreIdentity)
  const prevDrafts = draftTarget ? useInlineCommentDraftStore.getState().getDrafts(draftTarget) : []

  const pages = restorePageReferences(messageText, submittedContextParts, restoreIdentity)
  const restoredText = targetMsg?.role === "user"
    ? withMissingCitations(pages.text, submittedFileParts.filter((part) => part.url).map((part) => ({ filename: attachmentBasename(part.filename ?? "attachment") })))
    : messageText
  const restoreInput = () => {
    if (restoredText) {
      useInputStore.getState().setPendingSessionRestore(sessionId, restoredText)
    }

    if (targetMsg?.role === "user") {
      restoreFilePartsToInput(restoredFiles, restoreIdentity)
      if (draftTarget) restoreContextPartsToInput(submittedContextParts, draftTarget)
    }
  }
  if (!native) restoreInput()

  try {
    let revertedSession: Session
    let outcome: RevertOutcome
    if (native) {
      const result = await requireNativeAgents().revert(sessionId, messageId, requireNativeDirectory(directory))
      assertRuntime()
      revertedSession = result.session
      outcome = { conversationOnly: result.conversationOnly } as RevertOutcome
      restoreInput()
    } else {
      if (!conversationResult) await stageDescendants()
      assertRuntime()
      const { session, staged } = conversationResult
        ?? await stageAndReadRevert(sessionId, revertMessageID, revertTurns(messages, targetMessage.time.created), directory, assertRuntime)
      revertedSession = session
      outcome = staged
    }
    const updated = [...store.getState().session]
    const idx = updated.findIndex((s) => s.id === sessionId)
    if (idx >= 0) {
      updated[idx] = revertedSession
      store.setState({ session: updated, ...sessionMutationPatch(store.getState(), sessionId, false) })
    } else mirrorSessionIntoKnownStores(revertedSession, directory ?? undefined)
    if (files !== false && directory) {
      sessionEvents.requestGitRefresh({ directory })
      fileTreeChanges.unknownChange(directory)
    }
    return outcome
  } catch (err) {
    if (!isCurrentRuntime()) throw err
    const current = store.getState()
    const rollback = [...current.session]
    const idx = rollback.findIndex((s) => s.id === sessionId)
    if (idx >= 0) {
      rollback[idx] = { ...rollback[idx], revert: prevRevert }
    }
    store.setState({
      session: rollback,
      ...sessionMutationPatch(store.getState(), sessionId, false),
    })
    if (native) throw err
    useInputStore.getState().setPendingSessionRestore(sessionId, prevRestoreText)
    pages.rollback?.()
    useInputStore.getState().setAttachedFiles(prevTargetAttachments, restoreIdentity)
    if (draftTarget) {
      useInlineCommentDraftStore.getState().clearDrafts(draftTarget)
      useInlineCommentDraftStore.getState().restoreDrafts(draftTarget, prevDrafts)
    }
    throw err
  }
}

export async function refetchSessionMessages(sessionId: string): Promise<void> {
  const { store, directory } = dirStoreForSession(sessionId)
  const loader = getImperativeSessionMessageLoader()
  if (loader && directory) {
    await loader.refreshTail({ directory, sessionID: sessionId }, MESSAGE_REFETCH_LIMIT)
    const snapshot = loader.getSnapshot({ directory, sessionID: sessionId })
    if (snapshot.status === "error") throw snapshot.error ?? new Error("Session message refresh failed")
    return
  }

  const page = await opencodeClient.getSessionMessages(sessionId, { limit: MESSAGE_REFETCH_LIMIT }, directory)
  const records = page.items.filter((record) => !!record.info?.id).reverse()
  if (records.length === 0) return

  store.setState((state) => {
    const materialized = materializeSessionSnapshots(state, sessionId, records)
    return { message: materialized.message, part: materialized.part }
  })
}

async function openForkedSession(store: DirectoryStoreApi, sourceSessionId: string, forkedSession: Session, directory: string | null | undefined, expectedRuntimeKey: string, isCurrent: () => boolean): Promise<boolean> {
  const sessions = [...store.getState().session]
  const searchResult = Binary.search(sessions, forkedSession.id, (s) => s.id)
  if (!searchResult.found) {
    sessions.splice(searchResult.index, 0, forkedSession)
    store.setState({ session: sessions, ...sessionMutationPatch(store.getState(), forkedSession.id, false) })
  }
  await inheritForkState(sourceSessionId, forkedSession, directory, expectedRuntimeKey, isCurrent)
  if (!isCurrent()) return false
  useSessionUIStore.getState().setCurrentSession(forkedSession.id, directory)
  return true
}

async function inheritForkState(sourceSessionId: string, forkedSession: Session, directory: string | null | undefined, expectedRuntimeKey: string, isCurrent: () => boolean) {
  if (isVSCodeRuntime()) {
    try {
      const { usePermissionStore } = await import("@/stores/permissionStore")
      if (!isCurrent()) return
      await usePermissionStore.getState().hydrate()
      if (!isCurrent()) return
      const permissions = usePermissionStore.getState()
      if (!Object.hasOwn(permissions.modes, forkedSession.id)) {
        await permissions.setSessionMode(forkedSession.id, permissions.getSessionMode(sourceSessionId))
      }
    } catch (error) {
      console.warn("[fork] failed to copy the permission mode to the fork", error)
    }
    if (!isCurrent()) return
  }
  return applyForkInheritance(sourceSessionId, forkedSession, {
    readGoalId: async (sessionId) => getSessionGoal(isNativeSessionId(sessionId)
      ? await requireNativeAgents().getSession(sessionId, requireNativeDirectory(directory))
      : await opencodeClient.getSession(sessionId, directory))?.id ?? null,
    readObjective: fetchGoalObjectiveContent,
    writeObjective: writeGoalObjectiveFile,
    patchMetadata: async (sessionId, updater, condition) => { await patchSessionMetadata(sessionId, directory, updater, expectedRuntimeKey, condition) },
    isCurrent,
    setPermissions: (sessionId, permissions) => opencodeClient.setSessionPermissions(sessionId, permissions, directory),
    readMessages: (sessionId) => isNativeSessionId(sessionId) ? Promise.resolve([]) : readForkMessages(sessionId, directory, () => !isCurrent()),
  })
}

async function forkAndOpen(sessionId: string, before: string | undefined, store: DirectoryStoreApi, directory: string | undefined, expectedRuntimeKey: string, isCurrent: () => boolean): Promise<Session | null> {
  const forkedSession = isNativeSessionId(sessionId)
    ? await forkNativeSession(sessionId, before ?? null, directory)
    : await forkAtTranscriptCut(sessionId, before, directory, isCurrent)
  if (!isCurrent()) return null
  const forkDirectory = resolveSessionOwnedDirectory(forkedSession) ?? directory
  if (!await openForkedSession(store, sessionId, forkedSession, forkDirectory, expectedRuntimeKey, isCurrent)) return null
  return forkedSession
}

export async function forkAfterMessage(sessionId: string, messageId: string | null): Promise<Session | null> {
  const expectedRuntimeKey = getRuntimeKey()
  const isCurrent = captureRuntimeInstance()
  const { store, directory } = dirStoreForSession(sessionId)
  const before = messageId === null
    ? undefined
    : transcriptCutAfterMessage(store.getState().message[sessionId] ?? [], messageId)
  return forkAndOpen(sessionId, before, store, directory, expectedRuntimeKey, isCurrent)
}

export { findLastCompletedTurnMessageId } from "./transcript-cut"

export class NothingToForkError extends Error {
  constructor() {
    super("No completed turn to fork from")
    this.name = "NothingToForkError"
  }
}

export async function forkFromLastCompletedTurn(sessionId: string): Promise<Session | null> {
  if (nativeBackendOfSessionId(sessionId) === "antigravity") return forkAfterMessage(sessionId, null)
  const expectedRuntimeKey = getRuntimeKey()
  const isCurrent = captureRuntimeInstance()
  const { store, directory } = dirStoreForSession(sessionId)
  const state = store.getState()
  const status = state.session_status?.[sessionId]
  const turnRunning = status !== undefined && status.type !== "idle"
  const messages = state.message[sessionId] ?? []
  const messageId = findLastCompletedTurnMessageId(messages, turnRunning)
  try {
    const cut = messageId
      ? { before: transcriptCutAfterMessage(messages, messageId) }
      : (isNativeSessionId(sessionId) ? null : await readLastCompletedTurnCut(sessionId, directory, turnRunning, isCurrent))
    if (!isCurrent()) return null
    if (!cut) throw new NothingToForkError()
    return await forkAndOpen(sessionId, cut.before, store, directory, expectedRuntimeKey, isCurrent)
  } catch (error) {
    if (!isCurrent()) return null
    throw error
  }
}

export function forkNativeSession(sessionId: string, beforeMessageId: string | null, directory: string | null | undefined): Promise<Session> {
  return requireNativeAgents().fork(sessionId, beforeMessageId, requireNativeDirectory(directory))
}

export async function readNativeNewestMessageId(sessionId: string, directory: string | null | undefined): Promise<string | null> {
  const page = await requireNativeAgents().loadMessages(sessionId, requireNativeDirectory(directory), { limit: 1 })
  return page.records.at(-1)?.info.id ?? null
}

export async function forkFromMessage(sessionId: string, messageId: string): Promise<void> {
  const expectedRuntimeKey = getRuntimeKey()
  const isCurrent = captureRuntimeInstance()
  const { store, directory } = dirStoreForSession(sessionId)
  const state = store.getState()

  // Extract message text and file attachments for input restoration.
  const parts = state.part[messageId] ?? []
  const messageText = parts
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim()
  const files = await historyFilesForDraft(parts.filter((part): part is FilePart => part.type === "file"))
  if (!isCurrent()) return

  const forkedSession = isNativeSessionId(sessionId)
    ? await forkNativeSession(sessionId, messageId, directory)
    : await opencodeClient.forkSession(sessionId, {
      before: transcriptCutForMessage(state.message[sessionId] ?? [], messageId),
      directory,
    })
  if (!isCurrent()) return
  const target = createChatDraftIdentity(expectedRuntimeKey, resolveSessionOwnedDirectory(forkedSession) ?? directory, forkedSession.id)
  if (!target) throw new Error("Forked session has no composer directory")

  if (!await openForkedSession(store, sessionId, forkedSession, target.directory, expectedRuntimeKey, isCurrent)) return

  // Navigation is deferred in the chat column. Leave the source composer alone
  // until the rendered draft identity matches the fork, including for file-only prompts.
  const carriers = contextCarriersForMessage(state.message[sessionId] ?? [], messageId)
  useInputStore.setState({
    pendingComposerRestore: {
      target,
      text: restorePageReferences(messageText, carriers, target).text,
      files,
    },
  })
  // The forked session is a fresh draft target, so the attached context of the
  // forked message follows the text into its composer.
  restoreContextPartsToInput(
    carriers,
    { directory: target.directory, sessionKey: forkedSession.id },
  )
}

export async function fetchMessagesForSession(sessionID: string, directory?: string | null): Promise<void> {
  const resolvedDir = directory ?? dir()
  const loader = getImperativeSessionMessageLoader()
  if (resolvedDir && loader && _childStores) await openSessionMessages(_childStores, loader, { directory: resolvedDir, sessionID }, reconcileExternallyDeletedSession)
}
