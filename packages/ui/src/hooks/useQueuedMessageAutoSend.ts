import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getMessageQueueKey, parseMessageQueueKey, useMessageQueueStore, type MessageQueueRuntimeContext, type MessageQueueTarget, type QueuedMessage } from '@/stores/messageQueueStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSelectionStore } from '@/sync/selection-store';
import { useConfigStore } from '@/stores/useConfigStore';
import { useContextStore } from '@/stores/contextStore';
import { getAllSyncSessionMap, getDirectoryState } from '@/sync/sync-refs';
import { hasActiveSubagent } from '@/sync/global-session-status';
import { useDirectorySync } from '@/sync/sync-context';
import { getRuntimeEndpointGeneration, getRuntimeKey, RuntimeContextChangedError } from '@/lib/runtime-switch';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { isNativeSessionId, isUnifiedNativeSessionId, nativeBackendOfSessionId, unifiedNativeSessionState } from '@/lib/native-agents/ids';
import { isNativeRelayRunning, readNativeRelaySnapshot } from '@/lib/native-agents/relay';
import { NativeAgentsRequestError } from '@/lib/native-agents/errors';
import type { FollowUpQueueSendConfig } from '@/lib/api/types';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { queuedHistorySubmission } from '@/stores/useInputHistoryStore';
import { isFollowUpQueueClaimAvailable } from '@/lib/followUpQueue';
import { queuedContextToParts } from '@/components/chat/composer/submit/buildOutgoingMessage';
import { buildSkillMentionInstruction } from '@/lib/skillMentionInstruction';
import * as sessionActions from '@/sync/session-actions';
import { isCompactionAdmitted } from '@/lib/opencode/queued-compaction';

type SessionStatusType = 'idle' | 'busy' | 'retry';

const RECENT_ABORT_WINDOW_MS = 2000;

const AUTO_SEND_RETRY_BASE_DELAY_MS = 2000;
const AUTO_SEND_RETRY_MAX_DELAY_MS = 60000;

export type QueuedAutoSendFailure = {
  messageId: string;
  failures: number;
  nextAttemptAt: number;
};

export const getQueuedAutoSendRetryDelayMs = (failures: number): number =>
  Math.min(AUTO_SEND_RETRY_BASE_DELAY_MS * 2 ** Math.max(failures - 1, 0), AUTO_SEND_RETRY_MAX_DELAY_MS);

export const isQueuedAutoSendBackedOff = (
  failure: QueuedAutoSendFailure | undefined,
  messageId: string,
  now: number,
): boolean => failure !== undefined && failure.messageId === messageId && now < failure.nextAttemptAt;

export const createQueuedAutoSendRetryScheduler = (
  onWake: () => void,
  now: () => number = Date.now,
  scheduleTimeout: (callback: () => void, delay: number) => ReturnType<typeof setTimeout> = setTimeout,
  cancelTimeout: (timer: ReturnType<typeof setTimeout>) => void = clearTimeout,
) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let scheduledAt: number | null = null;

  return {
    schedule(retryAt: number) {
      if (scheduledAt !== null && scheduledAt <= retryAt) return;
      if (timer !== null) cancelTimeout(timer);
      scheduledAt = retryAt;
      timer = scheduleTimeout(() => {
        timer = null;
        scheduledAt = null;
        onWake();
      }, Math.max(0, retryAt - now()));
    },
    dispose() {
      if (timer !== null) cancelTimeout(timer);
      timer = null;
      scheduledAt = null;
    },
  };
};

/**
 * When the abort window is still open, returns the time it expires so the
 * caller can wake the queue then. Returns `null` once sending is allowed
 * again — a queued item must not wait for an unrelated state change to be
 * retried after the window closes.
 */
const getAbortHoldUntil = (sessionId: string): number | null => {
  const abortRecord = useSessionUIStore.getState().sessionAbortFlags.get(sessionId);
  if (!abortRecord) {
    return null;
  }
  const holdUntil = abortRecord.timestamp + RECENT_ABORT_WINDOW_MS;
  return Date.now() < holdUntil ? holdUntil : null;
};

export const buildQueuedAutoSendPayload = (queue: QueuedMessage[]) => {
  const queued = queue[0];
  if (!queued) {
    return null;
  }

  // A queued message is delivered as captured: mention already stripped,
  // file mentions resolved, and the context it was queued with following it.
  return {
    queuedMessageId: queued.id,
    messageId: queued.messageId,
    historySubmissions: [queuedHistorySubmission(queued.content, queued.attachments ?? [], queued.context)],
    primaryText: queued.content,
    primaryAttachments: queued.attachments ?? [],
    agentMentionName: queued.agentMentionName ?? queued.agentMention,
    skillNames: queued.skills ?? [],
    additionalParts: queued.additionalParts?.length
      ? queued.additionalParts
      : queuedContextToParts(queued.context ?? []),
    sendConfig: queued.sendConfig,
    goal: queued.goal ?? null,
    action: queued.action,
    actionId: queued.actionId,
    actionSelection: queued.actionSelection,
  };
};

/**
 * The messages the queue may deliver on its own, in queue order: the queue's
 * own `queued` status (a staged message waits for the user) with no live
 * claim. The composer's send path claims the same way, so a message the user
 * is already sending is not picked up here.
 */
const getSendableQueue = (target: MessageQueueTarget, now: number): QueuedMessage[] => (
  useMessageQueueStore.getState().getQueueForTarget(target)
    .filter((entry) => entry.status === 'queued' && isFollowUpQueueClaimAvailable(entry, now))
);

type QueuedAutoSendPayload = NonNullable<ReturnType<typeof buildQueuedAutoSendPayload>>;
export const runQueuedAutoSendAction = (
  target: MessageQueueTarget,
  payload: QueuedAutoSendPayload,
  requestLeaving: () => Promise<void>,
  compact: typeof sessionActions.compactSession = sessionActions.compactSession,
) => {
  if (payload.action !== 'compact') return null;
  if (target.runtimeKey !== getRuntimeKey()) throw new Error('Queued compaction belongs to another runtime');
  if (payload.actionSelection === 'captured' && !(payload.sendConfig?.providerID && payload.sendConfig.modelID)) {
    throw new Error('Queued compaction lost its captured model selection');
  }
  const selection = payload.sendConfig?.providerID && payload.sendConfig.modelID ? {
    providerID: payload.sendConfig.providerID,
    modelID: payload.sendConfig.modelID,
    variant: payload.sendConfig.variant,
  } : null;
  if (!payload.actionId) throw new Error('Queued compaction has no stable inbox id');
  return compact(target.sessionId, selection, target.directory, {
    id: payload.actionId, mode: 'queue', selection: payload.actionSelection, requestLeaving,
  });
};

const heldCompactionWasAdmitted = async (target: MessageQueueTarget, { action, actionId }: QueuedAutoSendPayload): Promise<boolean> => {
  if (action !== 'compact' || !actionId || target.runtimeKey !== getRuntimeKey()) return false;
  return isCompactionAdmitted(target.sessionId, actionId, target.directory).catch((error) => {
    console.warn('[queue] could not check a queued compaction:', error);
    return false;
  });
};

export const sendQueuedAutoSendPayload = (
  target: MessageQueueTarget,
  payload: QueuedAutoSendPayload,
  resolved: FollowUpQueueSendConfig,
  expectedRuntime: MessageQueueRuntimeContext,
  mode: 'manual' | 'auto',
  expectedNativeSource?: string,
) => {
  return useSessionUIStore.getState().sendMessage(
    payload.primaryText,
    resolved.providerID,
    resolved.modelID,
    resolved.agent,
    payload.primaryAttachments,
    payload.agentMentionName,
    payload.additionalParts.length > 0 ? payload.additionalParts : undefined,
    resolved.variant,
    'normal',
    {
      target, historySubmissions: payload.historySubmissions, queuedGoal: payload.goal,
      messageId: payload.messageId ?? undefined, expectedRuntime, preserveModelSelection: true,
      subagentModel: resolved.subagentModel,
      interruptAntigravity: mode === 'manual' && (nativeBackendOfSessionId(target.sessionId) === 'antigravity' || Boolean(expectedNativeSource)),
      expectedNativeSource,
      ...(payload.skillNames.length > 0 && { skills: { names: payload.skillNames, instructionFor: buildSkillMentionInstruction } }),
    },
  );
};

const resolveSessionSendConfig = (sessionId: string) => {
  const context = useContextStore.getState();
  const config = useConfigStore.getState();
  const selection = useSelectionStore.getState();

  const selectedAgent =
    context.getSessionAgentSelection(sessionId)
    ?? context.getCurrentAgent(sessionId)
    ?? config.currentAgentName
    ?? undefined;

  const sessionModel = context.getSessionModelSelection(sessionId);
  const agentModel = selectedAgent
    ? context.getAgentModelForSession(sessionId, selectedAgent)
    : null;

  const providerID =
    agentModel?.providerId
    ?? sessionModel?.providerId
    ?? config.currentProviderId
    ?? selection.lastUsedProvider?.providerID;
  const modelID =
    agentModel?.modelId
    ?? sessionModel?.modelId
    ?? config.currentModelId
    ?? selection.lastUsedProvider?.modelID;

  // A recorded `null` is an explicit "Default": it stops the lookup and sends
  // no effort, instead of falling through to the persisted copy.
  const savedVariant =
    selectedAgent && providerID && modelID
      ? (() => {
        const live = selection.getAgentModelVariantForSession(sessionId, selectedAgent, providerID, modelID);
        return live !== undefined
          ? live
          : context.getAgentModelVariantForSession(sessionId, selectedAgent, providerID, modelID);
      })()
      : undefined;
  const variant = savedVariant ?? undefined;

  return {
    providerID,
    modelID,
    agent: selectedAgent,
    variant,
  };
};

/** A claim owns the final payload, its message ID and authorization to finish that item. */
export const sendClaimedFollowUp = async (
  target: MessageQueueTarget, itemId: string, mode: 'manual' | 'auto', stillEligible?: () => boolean,
  onAlreadyAdmitted?: () => void,
): Promise<boolean> => {
  const expectedRuntime = { runtimeKey: getRuntimeKey(), generation: getRuntimeEndpointGeneration() };
  if (expectedRuntime.runtimeKey !== target.runtimeKey) throw new RuntimeContextChangedError();
  const handle = await useMessageQueueStore.getState().claim(target, itemId, mode);
  if (!handle) return false;
  const { item, claimId, context } = handle;
  let sending = false;
  const assertCurrent = () => {
    const store = useMessageQueueStore.getState();
    if (getRuntimeKey() !== expectedRuntime.runtimeKey || getRuntimeEndpointGeneration() !== expectedRuntime.generation
      || store.runtimeKey !== context.runtimeKey || store.generation !== context.generation) throw new RuntimeContextChangedError();
  };
  try {
    assertCurrent();
    let source: string | undefined;
    if (isNativeSessionId(target.sessionId)) {
      const api = getRegisteredRuntimeAPIs()?.nativeAgents;
      if (!api?.supported) throw new Error('Native sessions are unavailable');
      if (isUnifiedNativeSessionId(target.sessionId)) {
        const session = await api.getSession(target.sessionId, target.directory);
        assertCurrent();
        const relaySnapshot = readNativeRelaySnapshot(session.metadata);
        if (relaySnapshot && isNativeRelayRunning(relaySnapshot.status)) {
          if (mode === 'manual') {
            throw new NativeAgentsRequestError(
              'Multi-model relay is already running. Wait for it to finish or stop it before sending.',
              409,
              'NATIVE_RELAY_BUSY',
            );
          }
          await useMessageQueueStore.getState().release(target, itemId, claimId, item.status ?? 'queued', context);
          return false;
        }
        const execution = unifiedNativeSessionState(session.metadata);
        if (!execution || execution.preparing || (mode === 'auto' && !execution.switchReady)) {
          await useMessageQueueStore.getState().release(target, itemId, claimId, item.status ?? 'queued', context);
          return false;
        }
        source = execution.backend === 'antigravity' ? execution.sourceSessionID ?? undefined : undefined;
      } else if (mode === 'auto') {
        const status = (await api.statuses(target.directory))[target.sessionId];
        assertCurrent();
        if (status && status.type !== 'idle') {
          await useMessageQueueStore.getState().release(target, itemId, claimId, 'queued', context);
          return false;
        }
      }
    }
    const config = item.sendConfig ?? resolveSessionSendConfig(target.sessionId);
    const payload = buildQueuedAutoSendPayload([item]);
    if (!payload) throw new Error('Queued item is missing');
    if (stillEligible && !stillEligible()) {
      await useMessageQueueStore.getState().release(target, itemId, claimId, item.status ?? 'queued', context);
      return false;
    }
    if (payload.action === 'compact') {
      if (isNativeSessionId(target.sessionId)) throw new Error('Native sessions use their own compact command');
      if (await heldCompactionWasAdmitted(target, payload)) {
        onAlreadyAdmitted?.();
      } else {
        assertCurrent();
        await runQueuedAutoSendAction(target, payload, async () => { assertCurrent(); sending = true; });
      }
    } else {
      if (!config.providerID || !config.modelID) throw new Error('Queued message has no send configuration');
      sending = true;
      await sendQueuedAutoSendPayload(target, payload, { ...config, providerID: config.providerID, modelID: config.modelID }, expectedRuntime, mode, source);
    }
  } catch (error) {
    const relayBusy = error instanceof NativeAgentsRequestError && error.code === 'NATIVE_RELAY_BUSY';
    const refusedBusy = error instanceof NativeAgentsRequestError && error.code === 'NATIVE_SESSION_BUSY';
    const status = relayBusy ? (item.status ?? 'queued') : mode === 'manual' || (sending && !refusedBusy) ? 'staged' : 'queued';
    await useMessageQueueStore.getState().release(target, itemId, claimId, status, context).catch(() => false);
    throw error;
  }
  return useMessageQueueStore.getState().complete(target, itemId, claimId, context);
};

export const shouldDispatchQueuedAutoSend = (
  previousStatusType: SessionStatusType | undefined,
  currentStatusType: SessionStatusType,
  hasQueuedItems: boolean = false,
): boolean => {
  if (hasQueuedItems && currentStatusType === 'idle') return true;
  return (previousStatusType === 'busy' || previousStatusType === 'retry')
    && currentStatusType === 'idle';
};

/**
 * Resolve the live status the queue gate should honor for a session.
 *
 * The server's `/session/status` map only lists busy/retry sessions — idle
 * sessions are absent — so a missing entry means "idle per the snapshot", not
 * "no information". A missed busy event therefore leaves no entry while a turn
 * is still streaming. The trailing in-flight assistant message is the live
 * evidence of that running turn: treat it as busy so the queue never dispatches
 * into it (mirrors `useSessionActivity`'s fallback). The entry becomes idle the
 * moment the message completes or an idle status event lands. This reads the
 * directory child store directly so both the effect-loop gate and the
 * dispatch-time re-check agree.
 */
export const resolveQueuedSessionStatusType = (
  sessionId: string,
  directory: string,
): SessionStatusType => {
  const state = getDirectoryState(directory);
  const statusType = state?.session_status?.[sessionId]?.type;
  if (statusType === 'busy' || statusType === 'retry') {
    return statusType;
  }
  // A queued message waits for the whole turn: a parent idles while a
  // background subagent works and runs again when OpenCode hands the result
  // back. Mirrors the server queue's subagent gate.
  const activeSessionIds = new Set(Object.entries(state?.session_status ?? {})
    .filter(([, status]) => status.type === 'busy' || status.type === 'retry')
    .map(([id]) => id));
  const sessionsById = getAllSyncSessionMap();
  const subagentRunning = activeSessionIds.size > 0
    && hasActiveSubagent(sessionId, activeSessionIds, (id) => sessionsById.get(id)?.parentID);
  if (subagentRunning) {
    return 'busy';
  }
  const sessionMessages = state?.message?.[sessionId];
  const lastMessage = sessionMessages && sessionMessages.length > 0
    ? sessionMessages[sessionMessages.length - 1]
    : undefined;
  if (
    lastMessage?.role === 'assistant'
    && typeof (lastMessage as { time?: { completed?: number } }).time?.completed !== 'number'
  ) {
    return 'busy';
  }
  return 'idle';
};

export function useQueuedMessageAutoSend(enabledOrOptions?: boolean | { enabled?: boolean }) {
  const enabled = typeof enabledOrOptions === 'boolean' ? enabledOrOptions : (enabledOrOptions?.enabled ?? true);
  const queuedMessages = useMessageQueueStore((state) => state.queuedMessages);
  const sessionStatusRecord = useDirectorySync((state) => state.session_status);
  const currentDirectory = useDirectoryStore((state) => state.currentDirectory);
  const archivedSessions = useGlobalSessionsStore((state) => state.archivedSessions);
  const archivedSessionIds = React.useMemo(() => new Set(archivedSessions.map((session) => session.id)), [archivedSessions]);
  const queuedSessionIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(queuedMessages)) {
      const target = parseMessageQueueKey(key);
      if (target && target.runtimeKey === getRuntimeKey() && target.directory === currentDirectory && !archivedSessionIds.has(target.sessionId)) ids.add(target.sessionId);
    }
    return [...ids].sort();
  }, [archivedSessionIds, currentDirectory, queuedMessages]);
  // Message completion clears the in-flight fallback in
  // resolveQueuedSessionStatusType; subscribe so the queue drains the moment
  // the trailing assistant message completes even if status events were missed.
  // Only the trailing message of a queued session matters: selecting the whole
  // message map would rerun this effect on every transcript change anywhere.
  const trailingMessageSignature = useDirectorySync(useShallow((state) => queuedSessionIds.map((sessionId) => {
    const messages = state.message[sessionId];
    const last = messages?.[messages.length - 1];
    if (!last) return '';
    const completed = last.role !== 'assistant' || last.time.completed !== undefined;
    return `${last.id}:${completed}`;
  })));

  const inFlightSessionsRef = React.useRef<Set<string>>(new Set());
  const sendFailuresRef = React.useRef<Map<string, QueuedAutoSendFailure>>(new Map());
  const previousStatusRef = React.useRef<Map<string, SessionStatusType>>(new Map());
  const [retryTick, setRetryTick] = React.useState(0);
  const retryScheduler = React.useMemo(
    () => createQueuedAutoSendRetryScheduler(() => setRetryTick((value) => value + 1)),
    [],
  );

  React.useEffect(() => () => retryScheduler.dispose(), [retryScheduler]);

  React.useEffect(() => {
    if (!enabled) {
      return;
    }

    const dispatchSessionQueue = async (target: MessageQueueTarget, queueSnapshot: QueuedMessage[]) => {
      const { sessionId } = target;
      const targetKey = getMessageQueueKey(target);
      const inFlightKey = `${target.runtimeKey}\n${sessionId}`;
      if (queueSnapshot.length === 0) {
        return;
      }
      if (inFlightSessionsRef.current.has(inFlightKey)) {
        return;
      }
      const abortHoldUntil = getAbortHoldUntil(sessionId);
      if (abortHoldUntil !== null) {
        retryScheduler.schedule(abortHoldUntil);
        return;
      }

      const currentStatus = resolveQueuedSessionStatusType(sessionId, target.directory);
      if (currentStatus !== 'idle') {
        return;
      }

      // Read the queue back at dispatch time and skip anything already being
      // delivered, rather than trusting the render-time snapshot.
      for (const row of queueSnapshot) {
        if (row.action !== 'compact' || row.status !== 'staged' || row.claim) continue;
        const candidate = buildQueuedAutoSendPayload([row]);
        if (!candidate || !await heldCompactionWasAdmitted(target, candidate)) continue;
        if (target.runtimeKey !== getRuntimeKey()) return;
        const state = useMessageQueueStore.getState();
        const current = state.getQueueForTarget(target).find((item) => item.id === row.id);
        if (current && current.actionId === row.actionId && !current.claim && current.status === 'staged') {
          state.removeFromQueue(target, row.id);
        }
      }
      const payload = buildQueuedAutoSendPayload(getSendableQueue(target, Date.now()));
      if (!payload) {
        return;
      }

      const failure = sendFailuresRef.current.get(targetKey);
      if (failure && failure.messageId !== payload.queuedMessageId) {
        sendFailuresRef.current.delete(targetKey);
      } else if (failure && isQueuedAutoSendBackedOff(failure, payload.queuedMessageId, Date.now())) {
        retryScheduler.schedule(failure.nextAttemptAt);
        return;
      }

      inFlightSessionsRef.current.add(inFlightKey);
      try {
        let alreadyAdmitted = false;
        const done = await sendClaimedFollowUp(target, payload.queuedMessageId, 'auto', undefined, () => { alreadyAdmitted = true; });
        if (done && alreadyAdmitted && target.runtimeKey === getRuntimeKey()) {
          inFlightSessionsRef.current.delete(inFlightKey);
          await dispatchSessionQueue(target, useMessageQueueStore.getState().getQueueForTarget(target));
        }
        sendFailuresRef.current.delete(targetKey);
      } catch {
        const priorFailures = failure?.messageId === payload.queuedMessageId ? failure.failures : 0;
        const failures = priorFailures + 1;
        const nextAttemptAt = Date.now() + getQueuedAutoSendRetryDelayMs(failures);
        sendFailuresRef.current.set(targetKey, {
          messageId: payload.queuedMessageId,
          failures,
          nextAttemptAt,
        });
        retryScheduler.schedule(nextAttemptAt);
      } finally {
        inFlightSessionsRef.current.delete(inFlightKey);
      }
    };

    const statusRecord = sessionStatusRecord ?? {};
    const nextStatusMap = new Map(previousStatusRef.current);
    for (const [sessionId, status] of Object.entries(statusRecord)) {
      if (status) {
        nextStatusMap.set(sessionId, status.type as SessionStatusType);
      }
    }

    const queueEntries = Object.entries(queuedMessages);
    queueEntries.forEach(([key, queue]) => {
      const target = parseMessageQueueKey(key);
      if (!target || isNativeSessionId(target.sessionId) || target.runtimeKey !== getRuntimeKey() || target.directory !== currentDirectory) return;
      const { sessionId } = target;
      const currentStatusType = resolveQueuedSessionStatusType(sessionId, target.directory);
      const previousStatusType = previousStatusRef.current.get(sessionId);
      if (queue.length > 0 && shouldDispatchQueuedAutoSend(previousStatusType, currentStatusType, queue.length > 0)) {
        void dispatchSessionQueue(target, queue);
      }

      nextStatusMap.set(sessionId, currentStatusType);
    });

    previousStatusRef.current = nextStatusMap;
  }, [enabled, queuedMessages, sessionStatusRecord, trailingMessageSignature, currentDirectory, retryTick, retryScheduler]);
}
