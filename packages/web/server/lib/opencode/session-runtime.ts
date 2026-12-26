import { createSessionAttention } from './session-attention.js';
import { isString } from '../shared/object-guards.js';
import type { JsonValue } from '../shared/json-values.js';
import type {
  EventFields, SessionStateMetadata, SessionState, SessionStateSnapshot,
  StatusBroadcast, SessionAttentionState,
  SessionRuntimeEvent, SessionRuntimeDependencies, ActivityPhase,
  Resume, ResumeCheck, PendingRequests, SessionContextReading, WaitingPageChange,
} from './session-events.js';
import {
  isEventObject, eventFields, isFiniteNumber, readRequestId, contextTokensOf, CONTEXT_READINGS_MAX, type ReadLocalPendingRequests,
  SESSION_COOLDOWN_DURATION_MS, SESSION_STATE_MAX_AGE_MS,
  SESSION_ATTENTION_MAX_AGE_MS, SESSION_ACTIVITY_MAX_AGE_MS, SESSION_STATE_CLEANUP_INTERVAL_MS,
  extractSessionStatusUpdate,
} from './session-events.js';
import { createRestartResume } from './restart-resume.js';

export type { OpenCodeRequests, ReadLocalPendingRequests } from './session-events.js';
export const createSessionRuntime = <Client>({
  writeSseEvent,
  getNotificationClients,
  broadcastEvent,
  onWorkChanged,
  readTurnStart = null,
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  fetchImpl = fetch,
  isNativeSessionId = () => false,
}: SessionRuntimeDependencies<Client>) => {
  const sessionActivityPhases = new Map<string, { phase: ActivityPhase; updatedAt: number }>();
  const sessionActivityCooldowns = new Map<string, ReturnType<typeof setTimeout>>();
  const sessionStates = new Map<string, SessionState>();
  const sessionAttentionStates = new Map<string, SessionAttentionState>();
  const nativeUserStarts = new Map<string, number>();
  const turnStarts = new Map<string, { startedAt: number; running: boolean }>();
  const turnStartReads = new Map<string, object>();
  const restartResumeTimers = new Map<string, ResumeCheck>();
  const restartResumes = new Map<string, Resume>();
  const latestUserMessages = new Map<string, string>();
  const contextReadings = new Map<string, SessionContextReading>();
  const recordContext = (sessionId: string, reading: SessionContextReading) => {
    contextReadings.delete(sessionId);
    contextReadings.set(sessionId, reading);
    if (contextReadings.size > CONTEXT_READINGS_MAX) {
      const oldest = contextReadings.keys().next().value;
      if (oldest !== undefined) contextReadings.delete(oldest);
    }
  };
  const isolatedSessionIds = new Map<string, string>();
  const pendingRequestsBySession = new Map<string, {
    permissions: Map<string, EventFields>;
    forms: Map<string, EventFields>;
    pages: Map<string, { id: string; sessionID: string; title: string }>;
    questions: Map<string, EventFields>;
  }>();
  const pendingAskedAt = new Map<string, number>();
  const activeSessionIds = new Set<string>();
  const deletedAt = new Map<string, number>();
  let pendingReadChanges: Map<string, Set<string>> | undefined;

  const noteRequestChange = (sessionId: string, requestId: string) => {
    pendingReadChanges?.get(sessionId)?.add(requestId);
  };
  let disposed = false;

  const getOrCreatePendingRequests = (sessionId: string) => {
    let entry = pendingRequestsBySession.get(sessionId);
    if (!entry) {
      entry = { permissions: new Map(), forms: new Map(), pages: new Map(), questions: new Map() };
      pendingRequestsBySession.set(sessionId, entry);
      if (!isolatedSessionIds.has(sessionId)) onWorkChanged?.();
    }
    return entry;
  };

  const settlePendingRequest = (kind: 'permissions' | 'forms' | 'pages' | 'questions', sessionId: string, requestId: string) => {
    if (kind !== 'pages') noteRequestChange(sessionId, requestId);
    const entry = pendingRequestsBySession.get(sessionId);
    if (!entry) return;
    for (const id of requestId ? [requestId] : entry[kind].keys()) pendingAskedAt.delete(id);
    if (requestId) entry[kind].delete(requestId);
    else entry[kind].clear();
    if (entry.permissions.size === 0 && entry.forms.size === 0 && entry.pages.size === 0 && entry.questions.size === 0) pendingRequestsBySession.delete(sessionId);
  };

  const forgetPendingRequests = (sessionId: string) => {
    const entry = pendingRequestsBySession.get(sessionId);
    if (!entry) return;
    for (const id of [...entry.permissions.keys(), ...entry.forms.keys()]) pendingAskedAt.delete(id);
    pendingRequestsBySession.delete(sessionId);
  };

  const replaceRemotePendingRequests = (origin: string, pending: Readonly<Record<string, { permissions: readonly EventFields[]; forms: readonly EventFields[] }>>, readStartedAt: number) => {
    let changed = false;
    for (const [sessionId, entry] of pendingRequestsBySession) {
      if (isolatedSessionIds.get(sessionId) !== origin) continue;
      for (const kind of ['permissions', 'forms'] as const) {
        const held = new Set(pending[sessionId]?.[kind].map((request) => readRequestId(request.id)));
        for (const requestId of [...entry[kind].keys()]) {
          if (held.has(requestId) || (pendingAskedAt.get(requestId) ?? 0) >= readStartedAt) continue;
          settlePendingRequest(kind, sessionId, requestId);
          changed = true;
        }
      }
    }
    for (const [sessionId, requests] of Object.entries(pending)) {
      isolatedSessionIds.set(sessionId, origin);
      for (const kind of ['permissions', 'forms'] as const) {
        for (const request of requests[kind]) {
          const requestId = readRequestId(request.id);
          if (!requestId) continue;
          const requests = getOrCreatePendingRequests(sessionId)[kind];
          if (JSON.stringify(requests.get(requestId)) === JSON.stringify(request)) continue;
          requests.set(requestId, request);
          changed = true;
        }
      }
    }
    return changed;
  };

  const trackWaitingPage = (change: WaitingPageChange) => {
    const sessionId = readRequestId(change?.sessionId);
    const callId = readRequestId(change?.callId);
    if (!sessionId || !callId) return;
    if (change.type === 'waiting') {
      const title = isString(change.title) ? change.title : '';
      getOrCreatePendingRequests(sessionId).pages.set(callId, { id: callId, sessionID: sessionId, title });
      return;
    }
    if (change.type === 'settled') settlePendingRequest('pages', sessionId, callId);
  };

  const processBlockingRequestPayload = (input: JsonValue | undefined) => {
    const payload = eventFields(input);
    if (!payload || !isString(payload.type)) return;
    const properties = isEventObject(payload.properties) ? payload.properties : {};
    const nativeSessionId = readRequestId(properties.sessionID);
    if (isNativeSessionId(nativeSessionId)) {
      if (payload.type === 'question.asked') {
        const requestId = readRequestId(properties.id);
        if (requestId) getOrCreatePendingRequests(nativeSessionId).questions.set(requestId, properties);
        return;
      }
      if (payload.type === 'question.replied' || payload.type === 'question.rejected') {
        settlePendingRequest('questions', nativeSessionId, readRequestId(properties.requestID));
        return;
      }
    }
    if (payload.type === 'permission.asked') {
      const sessionId = readRequestId(properties.sessionID);
      const requestId = readRequestId(properties.id);
      if (!sessionId || !requestId) return;
      noteRequestChange(sessionId, requestId);
      getOrCreatePendingRequests(sessionId).permissions.set(requestId, properties);
      pendingAskedAt.set(requestId, Date.now());
      return;
    }
    if (payload.type === 'form.created') {
      const form = isEventObject(properties.form) ? properties.form : null;
      if (!form) return;
      const sessionId = readRequestId(form.sessionID) || readRequestId(properties.sessionID);
      const requestId = readRequestId(form.id);
      if (!sessionId || !requestId) return;
      noteRequestChange(sessionId, requestId);
      getOrCreatePendingRequests(sessionId).forms.set(requestId, form);
      pendingAskedAt.set(requestId, Date.now());
      return;
    }
    if (payload.type === 'permission.replied') {
      settlePendingRequest('permissions', readRequestId(properties.sessionID), readRequestId(properties.requestID));
      return;
    }
    if (payload.type === 'form.settled') {
      settlePendingRequest('forms', readRequestId(properties.sessionID), readRequestId(properties.formID));
      return;
    }
    if (payload.type === 'session.deleted') {
      const info = isEventObject(properties.info) ? properties.info : {};
      const sessionId = readRequestId(properties.sessionID) || readRequestId(info.id);
      if (sessionId) {
        activeSessionIds.delete(sessionId);
        const cooldown = sessionActivityCooldowns.get(sessionId);
        if (cooldown) clearTimeout(cooldown);
        sessionActivityCooldowns.delete(sessionId);
        sessionActivityPhases.delete(sessionId);
        sessionStates.delete(sessionId);
        deletedAt.set(sessionId, Date.now());
        cancelRestartResume(sessionId);
        restartResumes.delete(sessionId);
        latestUserMessages.delete(sessionId);
        isolatedSessionIds.delete(sessionId);
        forgetPendingRequests(sessionId);
        sessionAttentionStates.delete(sessionId);
        nativeUserStarts.delete(sessionId);
        turnStarts.delete(sessionId);
        turnStartReads.delete(sessionId);
        onWorkChanged?.();
      }
    }
  };

  const getPendingBlockingRequestsSnapshot = () => {
    const result: Record<string, PendingRequests> = {};
    for (const [sessionId, entry] of pendingRequestsBySession) {
      const snapshot: PendingRequests = {
        permissions: [...entry.permissions.values()],
        forms: [...entry.forms.values(), ...[...entry.questions.values()].flatMap((question): EventFields[] => {
          const questionList = Array.isArray(question.questions) ? question.questions : [];
          const firstQuestion = isEventObject(questionList[0]) ? questionList[0] : undefined;
          const title = isString(firstQuestion?.header) ? firstQuestion.header : null;
          return title !== null ? [{ id: question.id, sessionID: sessionId, title }] : [];
        })],
        pages: [...entry.pages.values()],
      };
      if (isNativeSessionId(sessionId)) snapshot.questions = [...entry.questions.values()];
      result[sessionId] = snapshot;
    }
    return result;
  };

  const { getOrCreateAttentionState, updateSessionAttentionStatus, markSessionUnviewed, markUserMessageSent,
    getSessionAttentionSnapshot, getSessionAttentionState } = createSessionAttention(sessionAttentionStates);

  const setSessionActivityPhase = (sessionId: string, phase: ActivityPhase) => {
    if (!sessionId) return false;

    const current = sessionActivityPhases.get(sessionId);
    if (current?.phase === phase) return false;
    if (phase === 'cooldown' && current?.phase !== 'busy') {
      return false;
    }

    const existingTimer = sessionActivityCooldowns.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      sessionActivityCooldowns.delete(sessionId);
    }

    const wasActive = current?.phase === 'busy';
    const isActive = phase === 'busy';
    if (wasActive !== isActive && !isNativeSessionId(sessionId) && !isolatedSessionIds.has(sessionId)) {
      if (isActive) activeSessionIds.add(sessionId);
      else activeSessionIds.delete(sessionId);
      onWorkChanged?.();
    }
    sessionActivityPhases.set(sessionId, { phase, updatedAt: Date.now() });

    if (phase === 'cooldown') {
      const timer = setTimeout(() => {
        const now = sessionActivityPhases.get(sessionId);
        if (now?.phase === 'cooldown') {
          setSessionActivityPhase(sessionId, 'idle');
          return;
        }
        sessionActivityCooldowns.delete(sessionId);
      }, SESSION_COOLDOWN_DURATION_MS);
      sessionActivityCooldowns.set(sessionId, timer);
    }

    if (broadcastEvent) {
      broadcastEvent({
        type: 'openchamber:session-activity',
        properties: {
          sessionId,
          phase,
        },
      });
    }

    return true;
  };

  const getRunningTurnStart = (sessionId: string) => {
    const entry = turnStarts.get(sessionId);
    return entry?.running ? entry.startedAt : null;
  };

  const reportedTurnStart = (sessionId: string, status: string) => {
    if (status === 'busy' || status === 'retry') return getRunningTurnStart(sessionId) ?? undefined;
    return turnStarts.get(sessionId)?.startedAt;
  };

  const endTurn = (sessionId: string) => {
    const entry = turnStarts.get(sessionId);
    if (entry?.running) turnStarts.set(sessionId, { startedAt: entry.startedAt, running: false });
    turnStartReads.delete(sessionId);
  };

  const broadcastSessionStatus = (properties: StatusBroadcast) => {
    const payload: SessionRuntimeEvent = { type: 'openchamber:session-status', properties };
    if (broadcastEvent) {
      broadcastEvent(payload);
      return;
    }
    for (const res of getNotificationClients()) {
      try {
        writeSseEvent(res, payload);
      } catch {
        continue;
      }
    }
  };

  const readBackTurnStart = (sessionId: string) => {
    if (!readTurnStart || isNativeSessionId(sessionId) || isolatedSessionIds.has(sessionId) || turnStartReads.has(sessionId)) return;
    const token = {};
    turnStartReads.set(sessionId, token);
    void Promise.resolve()
      .then(() => readTurnStart(sessionId))
      .catch(() => null)
      .then((startedAt) => {
        if (turnStartReads.get(sessionId) !== token || !isFiniteNumber(startedAt)) return;
        if (turnStarts.get(sessionId)?.running) return;
        const state = sessionStates.get(sessionId);
        if (state?.status !== 'busy' && state?.status !== 'retry') return;
        turnStarts.set(sessionId, { startedAt, running: true });
        broadcastSessionStatus({
          sessionID: sessionId,
          status: state.status,
          timestamp: Date.now(),
          metadata: state.metadata,
          turnStartedAt: startedAt,
        });
      });
  };

  const updateSessionState = (sessionId: string, status: string, eventId: string, metadata: SessionStateMetadata = {}) => {
    if (!sessionId) return;

    const now = Date.now();
    const existing = sessionStates.get(sessionId);
    const previousAttention = sessionAttentionStates.get(sessionId)?.needsAttention;
    const isRestartInterruption = metadata.reason === 'opencode-restart';
    if (existing && existing.lastUpdateAt > now - 5000 && status === existing.status && !isRestartInterruption) {
      existing.lastEventAt = now;
      return;
    }

    sessionStates.set(sessionId, {
      status,
      lastUpdateAt: now,
      lastEventAt: now,
      lastEventId: eventId || `server-${now}`,
      metadata: { ...existing?.metadata, ...metadata },
    });

    updateSessionAttentionStatus(sessionId, status);
    const attentionState = sessionAttentionStates.get(sessionId);
    const attentionChanged = attentionState?.needsAttention !== previousAttention;

    if (status === 'busy' || status === 'retry') cancelRestartResume(sessionId);
    if (!existing || existing.status !== status || attentionChanged || isRestartInterruption) {
      const state = sessionStates.get(sessionId);
      if (!state) throw new Error('Missing session state after update');
      broadcastSessionStatus({
        sessionID: sessionId,
        status: state.status,
        timestamp: state.lastUpdateAt,
        metadata: state.metadata,
        needsAttention: attentionState?.needsAttention ?? false,
        turnStartedAt: status === 'busy' || status === 'retry' ? getRunningTurnStart(sessionId) ?? undefined : undefined,
      });
    }

    const phase = status === 'busy' || status === 'retry' ? 'busy' : 'idle';
    if (phase !== 'idle' || sessionActivityPhases.get(sessionId)?.phase !== 'cooldown') {
      setSessionActivityPhase(sessionId, phase);
    }
  };

  const getSessionStateSnapshot = (ownOnly = false) => {
    const result: Record<string, SessionStateSnapshot> = {};
    const now = Date.now();
    for (const [sessionId, data] of sessionStates) {
      if (ownOnly && isolatedSessionIds.has(sessionId)) continue;
      if (now - data.lastUpdateAt > SESSION_STATE_MAX_AGE_MS) continue;
      result[sessionId] = {
        status: data.status,
        lastUpdateAt: data.lastUpdateAt,
        metadata: data.metadata,
        turnStartedAt: reportedTurnStart(sessionId, data.status),
      };
    }
    return result;
  };

  const getSessionState = (sessionId: string) => {
    if (!sessionId) return null;
    return sessionStates.get(sessionId) || null;
  };

  const markSessionViewed = (sessionId: string, clientId: string) => {
    const state = getOrCreateAttentionState(sessionId);
    if (!state) return;

    const wasNeedsAttention = state.needsAttention;
    state.viewedByClients.add(clientId);

    if (wasNeedsAttention) {
      state.needsAttention = false;

      const syntheticPayload: SessionRuntimeEvent = {
        type: 'openchamber:session-status',
        properties: {
          sessionID: sessionId,
          status: state.status,
          timestamp: Date.now(),
          metadata: {},
          needsAttention: false,
        },
      };

      if (broadcastEvent) {
        broadcastEvent(syntheticPayload);
      } else {
        const clients = getNotificationClients();
        for (const res of clients) {
          try {
            writeSseEvent(res, syntheticPayload);
          } catch {
            void 0;
          }
        }
      }
    }
  };

  const getSessionActivitySnapshot = () => {
    const result: Record<string, { type: ActivityPhase }> = {};
    for (const [sessionId, data] of sessionActivityPhases) {
      result[sessionId] = { type: data.phase };
    }
    return result;
  };

  const getActiveSessionCount = () => activeSessionIds.size;
  const hasActiveLocalSessionIn = (ids: ReadonlySet<string>) => {
    for (const id of ids) {
      if (activeSessionIds.has(id) && !isolatedSessionIds.has(id)) return true;
    }
    return false;
  };
  const canContinueLocalSession = (id: string) =>
    !isolatedSessionIds.has(id) && !deletedAt.has(id) && !pendingRequestsBySession.has(id);

  const hasRunnableSession = (unconfirmed?: ReadonlySet<string>) => {
    for (const id of activeSessionIds) {
      if (!unconfirmed?.has(id) && canContinueLocalSession(id)) return true;
    }
    return false;
  };

  const reconcileLocalPendingRequests = async (read: ReadLocalPendingRequests, signal: AbortSignal) => {
    const ids = [...activeSessionIds].filter((id) => !isolatedSessionIds.has(id));
    const formsOnly = new Set<string>();
    for (const [id, requests] of pendingRequestsBySession) {
      if (!activeSessionIds.has(id) && !isolatedSessionIds.has(id) && requests.forms.size) formsOnly.add(id);
    }
    ids.push(...formsOnly);
    const changes = new Map(ids.map((id) => [id, new Set<string>()]));
    pendingReadChanges = changes;
    try {
      const snapshot = await read(ids, signal, formsOnly);
      if (signal.aborted || pendingReadChanges !== changes) return null;
      const unconfirmed = new Set<string>();
      for (const [sessionId, changedIds] of changes) {
        if (deletedAt.has(sessionId) || isolatedSessionIds.has(sessionId)) continue;
        const active = activeSessionIds.has(sessionId);
        const requests = snapshot.get(sessionId);
        if (!requests || changedIds.has('')) {
          if (active || pendingRequestsBySession.get(sessionId)?.forms.size) unconfirmed.add(sessionId);
          continue;
        }
        for (const kind of ['permissions', 'forms'] as const) {
          if (kind === 'permissions' && (!active || formsOnly.has(sessionId))) continue;
          const held = new Map(requests[kind].map((request) => [readRequestId(request.id), request]));
          for (const id of pendingRequestsBySession.get(sessionId)?.[kind].keys() ?? []) {
            if (!held.has(id) && !changedIds.has(id)) settlePendingRequest(kind, sessionId, id);
          }
          for (const [id, request] of held) {
            if (id && !changedIds.has(id)) getOrCreatePendingRequests(sessionId)[kind].set(id, request);
          }
        }
      }
      return unconfirmed;
    } finally {
      if (pendingReadChanges === changes) pendingReadChanges = undefined;
    }
  };

  const resetAllSessionActivityToIdle = () => {
    const now = Date.now();
    for (const [sessionId] of sessionActivityPhases) {
      if (isNativeSessionId(sessionId) || isolatedSessionIds.has(sessionId)) continue;
      const timer = sessionActivityCooldowns.get(sessionId);
      if (timer) clearTimeout(timer);
      sessionActivityCooldowns.delete(sessionId);
      sessionActivityPhases.set(sessionId, { phase: 'idle', updatedAt: now });
    }
    activeSessionIds.clear();
    onWorkChanged?.();
  };

  const { cancelRestartResume, scheduleRestartResume } = createRestartResume({
    restartResumeTimers, restartResumes, sessionStates, isolatedSessionIds, buildOpenCodeUrl, getOpenCodeAuthHeaders, fetchImpl,
  });

  const interruptBusySessionsAfterRestart = () => {
    const interruptedSessionIds = new Set<string>();
    for (const [sessionId, state] of sessionStates) {
      if (isNativeSessionId(sessionId) || isolatedSessionIds.has(sessionId)) continue;
      if (state.status === 'busy' || state.status === 'retry') {
        interruptedSessionIds.add(sessionId);
      }
    }
    for (const [sessionId, activity] of sessionActivityPhases) {
      if (isNativeSessionId(sessionId) || isolatedSessionIds.has(sessionId)) continue;
      if (activity.phase === 'busy') {
        interruptedSessionIds.add(sessionId);
      }
    }

    for (const sessionId of pendingRequestsBySession.keys()) {
      if (!isNativeSessionId(sessionId) && !isolatedSessionIds.has(sessionId)) forgetPendingRequests(sessionId);
    }
    for (const sessionId of turnStarts.keys()) {
      if (!isNativeSessionId(sessionId) && !isolatedSessionIds.has(sessionId)) turnStarts.delete(sessionId);
    }
    for (const sessionId of turnStartReads.keys()) {
      if (!isNativeSessionId(sessionId) && !isolatedSessionIds.has(sessionId)) turnStartReads.delete(sessionId);
    }
    const eventId = `opencode-restart-${Date.now()}`;
    const autoResumeSessionIds: string[] = [];
    for (const sessionId of interruptedSessionIds) {
      updateSessionState(sessionId, 'idle', eventId, {
        message: 'Interrupted by OpenCode restart',
        reason: 'opencode-restart',
      });
      broadcastEvent?.({
        type: 'session.error',
        properties: {
          sessionID: sessionId,
          error: {
            name: 'MessageAbortedError',
            message: 'The running turn was interrupted when OpenCode restarted.',
          },
        },
      });
      if (scheduleRestartResume(sessionId)) autoResumeSessionIds.push(sessionId);
    }

    resetAllSessionActivityToIdle();
    return { sessionIds: [...interruptedSessionIds], autoResumeSessionIds };
  };

  const cleanupOldSessionStates = () => {
    const now = Date.now();
    for (const [id, at] of deletedAt) {
      if (now - at > SESSION_STATE_MAX_AGE_MS) deletedAt.delete(id);
    }
    for (const [sessionId, data] of sessionStates) {
      if (now - data.lastUpdateAt > SESSION_STATE_MAX_AGE_MS) {
        sessionStates.delete(sessionId);
        cancelRestartResume(sessionId);
        if (!restartResumes.has(sessionId)) latestUserMessages.delete(sessionId);
      }
    }
    for (const [sessionId, state] of sessionAttentionStates) {
      if (now - state.lastStatusChangeAt > SESSION_ATTENTION_MAX_AGE_MS) sessionAttentionStates.delete(sessionId);
    }
    for (const sessionId of turnStarts.keys()) {
      if (!sessionStates.has(sessionId)) turnStarts.delete(sessionId);
    }
    for (const sessionId of nativeUserStarts.keys()) {
      if (!sessionStates.has(sessionId)) nativeUserStarts.delete(sessionId);
    }
    for (const [sessionId, data] of sessionActivityPhases) {
      if (now - data.updatedAt <= SESSION_ACTIVITY_MAX_AGE_MS) continue;
      const timer = sessionActivityCooldowns.get(sessionId);
      if (timer) clearTimeout(timer);
      sessionActivityCooldowns.delete(sessionId);
      sessionActivityPhases.delete(sessionId);
      if (activeSessionIds.delete(sessionId) && !isNativeSessionId(sessionId) && !isolatedSessionIds.has(sessionId)) onWorkChanged?.();
    }
  };

  const cleanupInterval = setInterval(cleanupOldSessionStates, SESSION_STATE_CLEANUP_INTERVAL_MS);

  const processOpenCodeSsePayload = (input: JsonValue | undefined, { spaceId = null }: { spaceId?: string | null | undefined } = {}) => {
    if (disposed) return;
    const payload = eventFields(input);
    const properties = eventFields(payload?.properties);
    if (spaceId) {
      for (const sessionId of [properties?.sessionID, eventFields(properties?.info)?.sessionID, eventFields(properties?.form)?.sessionID].map(readRequestId)) {
        if (sessionId) isolatedSessionIds.set(sessionId, spaceId);
      }
    }
    processBlockingRequestPayload(input);
    if (payload?.type === 'session.compacted') {
      const sessionId = readRequestId(properties?.sessionID);
      if (sessionId) recordContext(sessionId, { state: 'compacted' });
    } else if (payload?.type === 'session.deleted') {
      const sessionId = readRequestId(properties?.sessionID);
      if (sessionId) contextReadings.delete(sessionId);
    }
    if (payload?.type === 'message.updated') {
      const info = eventFields(properties?.info);
      const sessionId = readRequestId(info?.sessionID);
      const tokens = info?.role === 'assistant' ? contextTokensOf(info.tokens) : 0;
      if (sessionId && tokens > 0) recordContext(sessionId, { state: 'measured', tokens });
      const messageId = readRequestId(info?.id);
      const infoTime = isEventObject(info?.time) ? info.time : undefined;
      const infoCreated = isFiniteNumber(infoTime?.created) ? infoTime.created : null;
      if (isNativeSessionId(sessionId) && info?.role === 'user' && infoCreated !== null) {
        const startedAt = infoCreated;
        if (startedAt > (nativeUserStarts.get(sessionId) ?? -Infinity)) nativeUserStarts.set(sessionId, startedAt);
        const state = sessionStates.get(sessionId);
        const current = getRunningTurnStart(sessionId);
        if ((state?.status === 'busy' || state?.status === 'retry') && (current === null || startedAt > current)) {
          turnStarts.set(sessionId, { startedAt, running: true });
          broadcastSessionStatus({ sessionID: sessionId, status: state.status, timestamp: Date.now(), metadata: state.metadata, turnStartedAt: startedAt });
        }
      }
      if (info?.role === 'user' && sessionId && messageId && latestUserMessages.get(sessionId) !== messageId) {
        latestUserMessages.set(sessionId, messageId);
        cancelRestartResume(sessionId);
        restartResumes.delete(sessionId);
      }
    }
    const update = extractSessionStatusUpdate(input);
    if (!update) return;
    if (spaceId) isolatedSessionIds.set(update.sessionId, spaceId);

    if (update.type === 'busy' || update.type === 'retry') {
      const nativeStart = nativeUserStarts.get(update.sessionId);
      if (update.turnStartedAt !== null) {
        turnStarts.set(update.sessionId, { startedAt: update.turnStartedAt, running: true });
        turnStartReads.delete(update.sessionId);
      } else if (isNativeSessionId(update.sessionId) && !turnStarts.get(update.sessionId)?.running && nativeStart !== undefined) {
        turnStarts.set(update.sessionId, { startedAt: nativeStart, running: true });
      }
      setSessionActivityPhase(update.sessionId, 'busy');
    } else if (update.type === 'idle') {
      endTurn(update.sessionId);
      nativeUserStarts.delete(update.sessionId);
      setSessionActivityPhase(update.sessionId, 'cooldown');
      settlePendingRequest('permissions', update.sessionId, '');
    }

    updateSessionState(update.sessionId, update.type, update.eventId || `sse-${Date.now()}`, {
      attempt: update.attempt,
      message: update.message,
      next: update.next,
    });

    if ((update.type === 'busy' || update.type === 'retry') && !turnStarts.get(update.sessionId)?.running) {
      readBackTurnStart(update.sessionId);
    }
  };

  const adoptRunningSessions = (sessionIds: string[], readAt: number) => {
    if (disposed) return;
    const running = new Set<string>();
    for (const candidate of sessionIds) {
      const sessionId = readRequestId(candidate);
      if (!sessionId || (deletedAt.get(sessionId) ?? -Infinity) >= readAt) continue;
      running.add(sessionId);
      if ((sessionStates.get(sessionId)?.lastEventAt ?? 0) >= readAt) continue;
      const status = sessionStates.get(sessionId)?.status;
      if (status !== 'busy' && status !== 'retry') updateSessionState(sessionId, 'busy', `server-adopted-${Date.now()}`);
      else setSessionActivityPhase(sessionId, 'busy');
      if (!turnStarts.get(sessionId)?.running) readBackTurnStart(sessionId);
    }
    for (const [sessionId, state] of [...sessionStates]) {
      if (state.status !== 'busy' && state.status !== 'retry') continue;
      if (isNativeSessionId(sessionId) || isolatedSessionIds.has(sessionId) || running.has(sessionId) || state.lastEventAt >= readAt) continue;
      endTurn(sessionId);
      setSessionActivityPhase(sessionId, 'cooldown');
      settlePendingRequest('permissions', sessionId, '');
      updateSessionState(sessionId, 'idle', `server-settled-${Date.now()}`);
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(cleanupInterval);
    for (const timer of sessionActivityCooldowns.values()) {
      clearTimeout(timer);
    }
    for (const check of restartResumeTimers.values()) {
      clearTimeout(check.timer ?? undefined);
    }
    restartResumeTimers.clear();
    restartResumes.clear();
    latestUserMessages.clear();
    isolatedSessionIds.clear();
    sessionActivityCooldowns.clear();
    sessionActivityPhases.clear();
    sessionStates.clear();
    sessionAttentionStates.clear();
    nativeUserStarts.clear();
    pendingRequestsBySession.clear();
    pendingAskedAt.clear();
    turnStarts.clear();
    turnStartReads.clear();
    activeSessionIds.clear();
    deletedAt.clear();
    pendingReadChanges = undefined;
  };

  return {
    processOpenCodeSsePayload,
    adoptRunningSessions,
    getRunningTurnStart,
    getSessionActivitySnapshot,
    getActiveSessionCount,
    hasRunnableSession,
    canContinueLocalSession,
    hasActiveLocalSessionIn,
    reconcileLocalPendingRequests,
    getSessionStateSnapshot,
    getPendingBlockingRequestsSnapshot,
    replaceRemotePendingRequests,
    confirmRemoteStatus(origin: string, sessionId: string, status: string, readStartedAt: number, needsReplay?: (origin: string, sessionId: string) => boolean) {
      const state = sessionStates.get(sessionId);
      if (!state || isolatedSessionIds.get(sessionId) !== origin) return false;
      if (state.lastEventAt >= readStartedAt) return true;
      if (state.status !== status || needsReplay?.(origin, sessionId)) return false;
      state.lastUpdateAt = state.lastEventAt = readStartedAt;
      return true;
    },
    getSessionContextSnapshot: () => Object.fromEntries(contextReadings),
    isRemoteSession: (sessionId: string) => isolatedSessionIds.has(sessionId),
    remoteOriginOf: (sessionId: string) => isolatedSessionIds.get(sessionId),
    trackWaitingPage,
    getSessionState,
    getSessionAttentionSnapshot,
    getSessionAttentionState,
    markSessionViewed,
    markSessionUnviewed,
    markUserMessageSent,
    resetAllSessionActivityToIdle,
    interruptBusySessionsAfterRestart,
    dispose,
  };
};

export type {
  SessionStateMetadata,
  SessionState,
  SessionStateSnapshot,
  SessionAttentionSnapshot,
  SessionRuntimeEvent,
  SessionRuntimeDependencies,
  PendingRequests,
  SessionContextReading,
  WaitingPageChange,
} from './session-events.js';
export { RESTART_RESUME_GRACE_MS } from './session-events.js';
