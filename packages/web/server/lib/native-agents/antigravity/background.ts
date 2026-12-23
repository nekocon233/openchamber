import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  buildAssistantMessage,
  buildReasoningPart,
  buildTextPart,
  stoppedError,
  unknownError,
} from '../records.js';
import type { NativeAssistantMessage, NativeMessageRecord, NativeReasoningPart, NativeTextPart } from '../records.js';
import { NATIVE_PROVIDER_ANTIGRAVITY } from '../ids.js';
import type { RegistrySendRecordInput } from '../registry.js';
import type { AgyAcpSessionUpdate } from './acp-turn.js';
import type { AgyBackendPublisher, AgyBackgroundTaskDirectorySnapshot, AgySessionState, AgyTurnFinishedSummary } from './backend-contract.js';
import { NativeAgentError } from '../errors.js';
import { antigravityChecklistSnapshot } from './checklist.js';
import { assistantId, partId } from './history-projection.js';
import type { AgyProcessHandle } from './process.js';
import type { AgyTranscriptStep } from './protocol.js';
import type { AgyHistoryResult, AgyStore, AgyTaskSnapshot } from './store.js';
import { agySavedTasks } from './tasks.js';
import type { AgyBackgroundActivity, AgySavedTaskRecord } from './tasks.js';

const MONITOR_INTERVAL_MS = 1_000;
const WAKEUP_QUIET_MS = 1_500;
const WAKEUP_GRACE_MS = 5_000;
const MAX_TASK_RECORDS = 200;
const ACP_STEP_MESSAGE = /^step-(\d+)$/;

type WakeupSelection = {
  providerID: string;
  modelID: string;
  agent: string;
  variant?: string | undefined;
};

type AfterTurnOutcome = 'idle' | 'holding' | 'waking' | null;

interface WakeupState {
  triggerStep: number;
  startedAt: number;
  lastChangedAt: number;
  parentMessageId: string;
  selection: WakeupSelection;
  streamed: Map<number, { info: NativeAssistantMessage; parts: Array<NativeTextPart | NativeReasoningPart> }>;
  affectedToolParents: Set<string>;
  settling: boolean;
}

interface ProcessBackgroundState {
  session: AgySessionState;
  process: AgyProcessHandle;
  generation: string;
  baselineStep: number;
  lastSettledStep: number;
  lastMessageId: string | null;
  lastSelection: WakeupSelection | null;
  handledSystemSteps: Set<number>;
  activeTasks: AgyBackgroundActivity[];
  activeTaskParents: Map<number, string>;
  taskSnapshot: AgyTaskSnapshot | null;
  monitor: ReturnType<typeof setInterval> | null;
  lastTranscriptVersion: string;
  wakeup: WakeupState | null;
  exiting: boolean;
}

export interface CreateAntigravityBackgroundOptions {
  store: Pick<
    AgyStore,
    'lastStepIndex' | 'transcriptVersion' | 'readTranscriptEntries' | 'readRunActivity' | 'hasTaskLog' | 'loadHistory' | 'taskSnapshot'
  >;
  publisher: AgyBackendPublisher;
  enqueue: (session: AgySessionState, process: AgyProcessHandle, work: () => Promise<void>) => Promise<void>;
  onTurnFinished: (sessionId: string, directory: string, summary: AgyTurnFinishedSummary) => Promise<void> | void;
  onSessionUpdated: (session: AgySessionState) => Promise<void>;
  now: () => number;
  idleCloseMs?: number | undefined;
  monitorIntervalMs?: number | undefined;
  wakeupQuietMs?: number | undefined;
  wakeupGraceMs?: number | undefined;
}

const sameActivity = (left: readonly AgyBackgroundActivity[], right: readonly AgyBackgroundActivity[]): boolean => (
  left.length === right.length
  && left.every((task, index) => {
    const other = right[index];
    return other !== undefined && task.id === other.id && task.type === other.type && task.description === other.description;
  })
);

const sameDirectory = (left: string, right: string): boolean => path.resolve(left) === path.resolve(right);

const sameSnapshot = (left: AgyTaskSnapshot | null, right: AgyTaskSnapshot): boolean => (
  left !== null
  && left.state === right.state
  && left.generation === right.generation
  && left.omitted === right.omitted
  && JSON.stringify(left.tasks) === JSON.stringify(right.tasks)
);

const stepOfRecordId = (id: string): number | null => {
  const match = /_(\d+)$/.exec(id);
  return match?.[1] === undefined ? null : Number(match[1]);
};

const selectionOf = (send: RegistrySendRecordInput | null | undefined, session: AgySessionState): WakeupSelection => {
  if (send) {
    const selection: WakeupSelection = { providerID: send.providerID, modelID: send.modelID, agent: send.agent };
    if (send.variant !== undefined) selection.variant = send.variant;
    return selection;
  }
  const selection: WakeupSelection = {
    providerID: NATIVE_PROVIDER_ANTIGRAVITY,
    modelID: session.model ?? '',
    agent: session.agent ?? 'build',
  };
  if (session.effort !== null) selection.variant = session.effort;
  return selection;
};

const findUnhandledCompletion = (
  state: ProcessBackgroundState,
  records: readonly AgySavedTaskRecord[],
  previousParents: ReadonlyMap<number, string>,
  afterStep = state.lastSettledStep,
) => {
  const affectedParents: string[] = [];
  let triggerStep: number | null = null;
  for (const record of records) {
    if (record.stepIndex <= state.baselineStep) continue;
    for (const step of record.completionSteps ?? []) {
      if (step <= afterStep || state.handledSystemSteps.has(step)) continue;
      triggerStep = triggerStep === null ? step : Math.min(triggerStep, step);
      const parent = previousParents.get(record.stepIndex);
      if (parent) affectedParents.push(parent);
    }
  }
  return { triggerStep, affectedParents };
};

const settledPlannerSteps = (entries: readonly AgyTranscriptStep[]): Set<number> => {
  const settled = new Set<number>();
  for (const entry of entries) {
    if (entry.type === 'PLANNER_RESPONSE' && entry.status === 'DONE') settled.add(entry.step_index);
  }
  return settled;
};

const readTranscriptSafely = (
  store: Pick<AgyStore, 'readTranscriptEntries'>,
  nativeId: string,
): { entries: AgyTranscriptStep[]; complete: boolean } | null => {
  try {
    return store.readTranscriptEntries(nativeId);
  } catch {
    return null;
  }
};

export const createAntigravityBackground = ({
  store,
  publisher,
  enqueue,
  onTurnFinished,
  onSessionUpdated,
  now,
  idleCloseMs = 5 * 60_000,
  monitorIntervalMs = MONITOR_INTERVAL_MS,
  wakeupQuietMs = WAKEUP_QUIET_MS,
  wakeupGraceMs = WAKEUP_GRACE_MS,
}: CreateAntigravityBackgroundOptions) => {
  const states = new Map<string, ProcessBackgroundState>();

  const owned = (sessionId: string): ProcessBackgroundState | null => {
    const state = states.get(sessionId);
    if (!state || (!state.exiting && state.session.process !== state.process)) return null;
    return state;
  };

  const activeOwner = (sessionId: string): ProcessBackgroundState | null => {
    const state = owned(sessionId);
    return state && !state.exiting ? state : null;
  };

  const holdsProcess = (sessionId: string): boolean => {
    const state = activeOwner(sessionId);
    return Boolean(state && (state.activeTasks.length > 0 || state.wakeup !== null));
  };

  const isWaking = (sessionId: string): boolean => owned(sessionId)?.wakeup != null;

  const clearIdleTimer = (session: AgySessionState): void => {
    if (session.idleTimer !== null) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
  };

  const settleIdle = (session: AgySessionState): void => {
    if (session.turn || isWaking(session.id)) return;
    for (const resolve of session.idleWaiters) resolve();
    session.idleWaiters.clear();
  };

  const scheduleIdleClose = (session: AgySessionState): void => {
    clearIdleTimer(session);
    if (!session.process || session.turn || holdsProcess(session.id)) return;
    session.idleTimer = setTimeout(() => {
      const activeProcess = session.process;
      if (!activeProcess || session.turn || holdsProcess(session.id)) return;
      void activeProcess.stop('close');
    }, idleCloseMs);
    session.idleTimer.unref?.();
  };

  const stopMonitor = (state: ProcessBackgroundState): void => {
    if (state.monitor !== null) {
      clearInterval(state.monitor);
      state.monitor = null;
    }
  };

  const publishActivity = (state: ProcessBackgroundState, tasks: AgyBackgroundActivity[]): void => {
    if (sameActivity(state.activeTasks, tasks)) return;
    state.activeTasks = tasks;
    publisher.backgroundTasks(state.session.directory, state.session.id, tasks);
  };

  const publishTaskSnapshot = (state: ProcessBackgroundState, snapshot: AgyTaskSnapshot): void => {
    if (sameSnapshot(state.taskSnapshot, snapshot)) return;
    state.taskSnapshot = snapshot;
    publisher.tasks(state.session.directory, state.session.id, snapshot);
  };

  const buildSnapshot = (state: ProcessBackgroundState, entries: readonly AgyTranscriptStep[], complete: boolean) => {
    const records = agySavedTasks(entries, state.session.nativeId, {
      liveAfterStep: state.baselineStep,
      hasLog: (stepIndex) => store.hasTaskLog(state.session.nativeId, stepIndex),
    });
    const active = records
      .filter((record) => record.task.active)
      .map((record) => ({ id: record.task.id, type: record.task.type, description: record.task.description }));
    const revision = (entries.at(-1)?.step_index ?? -1) + 1;
    const snapshot: AgyTaskSnapshot = active.length > 0
      ? {
          state: 'active',
          generation: state.generation,
          revision,
          tasks: records.slice(-MAX_TASK_RECORDS).map((record) => record.task),
          omitted: Math.max(0, records.length - MAX_TASK_RECORDS),
        }
      : {
          state: complete ? 'history' : 'unknown',
          generation: `agy-history:${state.session.nativeId}`,
          revision,
          tasks: records.slice(-MAX_TASK_RECORDS).map((record) => record.task),
          omitted: Math.max(0, records.length - MAX_TASK_RECORDS),
        };
    return { snapshot, active, records };
  };

  const recordTaskOwners = (state: ProcessBackgroundState, history: AgyHistoryResult | null, activeSteps: ReadonlySet<number>): void => {
    if (!history) return;
    for (const record of history.records) {
      if (record.info.role !== 'assistant') continue;
      for (const part of record.parts) {
        if (part.type !== 'tool') continue;
        const match = /_(\d+)_tool$/.exec(part.id);
        if (!match?.[1]) continue;
        const step = Number(match[1]);
        if (activeSteps.has(step)) state.activeTaskParents.set(step, record.info.id);
      }
    }
  };

  const ensureWakeup = (state: ProcessBackgroundState, triggerStep: number, affectedParents: readonly string[] = []): WakeupState => {
    if (state.wakeup) {
      if (triggerStep < state.wakeup.triggerStep) state.wakeup.triggerStep = triggerStep;
      for (const parent of affectedParents) state.wakeup.affectedToolParents.add(parent);
      return state.wakeup;
    }
    const parentMessageId = state.lastMessageId ?? `nag_u_${state.session.nativeId.replaceAll('-', '')}_context`;
    const wakeup: WakeupState = {
      triggerStep,
      startedAt: now(),
      lastChangedAt: now(),
      parentMessageId,
      selection: state.lastSelection ?? selectionOf(null, state.session),
      streamed: new Map(),
      affectedToolParents: new Set(affectedParents),
      settling: false,
    };
    state.wakeup = wakeup;
    clearIdleTimer(state.session);
    publisher.status(state.session.directory, state.session.id, 'busy');
    return wakeup;
  };

  const publishWakeupRecords = (
    state: ProcessBackgroundState,
    wakeup: WakeupState,
    history: AgyHistoryResult | null,
    settledSteps: ReadonlySet<number>,
    forceSettle = false,
  ): NativeMessageRecord[] => {
    if (!history) return [];
    const published: NativeMessageRecord[] = [];
    for (const record of history.records) {
      if (record.info.role === 'user') continue;
      const step = stepOfRecordId(record.info.id);
      const isNew = step !== null && step >= wakeup.triggerStep;
      const isUpdatedTool = wakeup.affectedToolParents.has(record.info.id);
      if (!isNew && !isUpdatedTool) continue;
      if (step !== null && wakeup.streamed.has(step) && !forceSettle && !settledSteps.has(step)) continue;
      if (step !== null) wakeup.streamed.delete(step);
      published.push(record);
    }
    if (published.length > 0) publisher.records(state.session.directory, state.session.id, published);
    return published;
  };

  const ensureMonitor = (state: ProcessBackgroundState): void => {
    if (state.monitor !== null || state.exiting) return;
    if (state.activeTasks.length === 0 && state.wakeup === null) return;
    state.monitor = setInterval(() => {
      if (activeOwner(state.session.id) !== state) {
        stopMonitor(state);
        return;
      }
      void enqueue(state.session, state.process, () => sync(state));
    }, monitorIntervalMs);
    state.monitor.unref?.();
  };

  const publishChecklist = (session: AgySessionState, history: AgyHistoryResult | null, observedAt: number): void => {
    if (!history) return;
    try {
      const checklist = antigravityChecklistSnapshot({
        sessionId: session.id,
        records: history.records,
        complete: history.metadataComplete !== false,
        observedAt,
      });
      if (checklist.state === 'ready') publisher.checklist(session.directory, session.id, checklist);
    } catch {
      void 0;
    }
  };

  const settleWakeup = async (
    state: ProcessBackgroundState,
    outcome: 'success' | 'error' | 'aborted',
    history: AgyHistoryResult | null,
    entries: readonly AgyTranscriptStep[],
    hasResponse: boolean,
    errorText?: string,
  ): Promise<void> => {
    const wakeup = state.wakeup;
    if (!wakeup || wakeup.settling) return;
    wakeup.settling = true;
    const settledAt = now();
    const stillOwned = () => states.get(state.session.id) === state && state.wakeup === wakeup;
    const loaded = history ?? await store.loadHistory(state.session.id, state.session.nativeId, state.session.directory).catch(() => null);
    if (!stillOwned()) return;
    const published = publishWakeupRecords(state, wakeup, loaded, settledPlannerSteps(entries), true);
    for (const record of wakeup.streamed.values()) {
      record.info.time.completed = settledAt;
      for (const part of record.parts) {
        if (part.time.end === undefined) part.time.end = settledAt;
      }
      if (outcome !== 'success') {
        record.info.finish = 'error';
        record.info.error = outcome === 'aborted' ? stoppedError() : unknownError(errorText ?? 'Antigravity process exited');
      } else {
        record.info.finish = 'stop';
      }
      publisher.records(state.session.directory, state.session.id, [record]);
    }
    publishChecklist(state.session, loaded, settledAt);
    const maxStep = entries.at(-1)?.step_index ?? state.lastSettledStep;
    for (const entry of entries) {
      if (entry.type === 'SYSTEM_MESSAGE' && entry.step_index <= maxStep) state.handledSystemSteps.add(entry.step_index);
    }
    state.lastSettledStep = Math.max(state.lastSettledStep, maxStep);
    const reply = published.findLast((record) => record.info.role === 'assistant');
    if (hasResponse) {
      const summaryPart = reply?.parts.findLast((part): part is NativeTextPart => (
        part.type === 'text' && !part.synthetic && !part.metadata?.nativeSubagentMessage
      ));
      const summary: AgyTurnFinishedSummary = {
        summary: outcome === 'success' ? (summaryPart?.text ?? '') : '',
        status: outcome === 'success' ? 'completed' : 'interrupted',
      };
      if (reply?.info.id !== undefined) summary.id = reply.info.id;
      try {
        await onTurnFinished(state.session.id, state.session.directory, summary);
      } catch {
        void 0;
      }
      if (!stillOwned()) return;
    }
    state.wakeup = null;
    if (hasResponse) {
      publisher.status(
        state.session.directory,
        state.session.id,
        'idle',
        reply ? { messageID: reply.info.id, turnOutcome: outcome } : undefined,
      );
    } else {
      publisher.status(state.session.directory, state.session.id, 'idle');
    }
    if (outcome === 'error' && errorText) publisher.error(state.session.directory, state.session.id, unknownError(errorText));
    await onSessionUpdated(state.session).catch(() => undefined);
    if (states.get(state.session.id) !== state) return;
    if (!state.exiting) {
      settleIdle(state.session);
      scheduleIdleClose(state.session);
      if (state.activeTasks.length === 0) stopMonitor(state);
      else ensureMonitor(state);
    }
  };

  const sync = async (state: ProcessBackgroundState, { force = false }: { force?: boolean } = {}): Promise<void> => {
    if (activeOwner(state.session.id) !== state) return;
    if (state.session.turn !== null) {
      const version = store.transcriptVersion(state.session.nativeId);
      if (!force && version === state.lastTranscriptVersion) return;
      const transcript = readTranscriptSafely(store, state.session.nativeId);
      if (!transcript) return;
      state.lastTranscriptVersion = version;
      const { snapshot, active } = buildSnapshot(state, transcript.entries, transcript.complete);
      publishActivity(state, active);
      publishTaskSnapshot(state, snapshot);
      return;
    }

    const version = store.transcriptVersion(state.session.nativeId);
    const versionChanged = version !== state.lastTranscriptVersion;
    if (!versionChanged && !force && !state.wakeup) return;
    const transcript = readTranscriptSafely(store, state.session.nativeId);
    if (!transcript) return;
    if (versionChanged) state.lastTranscriptVersion = version;
    const { entries, complete } = transcript;
    const { snapshot, active, records } = buildSnapshot(state, entries, complete);
    const previousActiveSteps = new Map(state.activeTaskParents);
    const currentActiveSteps = new Set(records.filter((record) => record.task.active).map((record) => record.stepIndex));
    for (const step of [...state.activeTaskParents.keys()]) {
      if (!currentActiveSteps.has(step)) state.activeTaskParents.delete(step);
    }

    const found = findUnhandledCompletion(state, records, previousActiveSteps);
    let firstTrigger = found.triggerStep;
    if (firstTrigger === null && (state.activeTasks.length > 0 || state.wakeup !== null)) {
      const nextStep = entries.find((entry) => (
        entry.step_index > state.lastSettledStep
        && entry.type !== 'EPHEMERAL_MESSAGE'
        && (entry.type === 'PLANNER_RESPONSE' || entry.type === 'ERROR_MESSAGE' || entry.type === 'GENERIC')
      ));
      if (nextStep) firstTrigger = nextStep.step_index;
    }

    publishActivity(state, active);
    publishTaskSnapshot(state, snapshot);

    if (firstTrigger !== null && !state.wakeup) {
      ensureWakeup(state, firstTrigger, found.affectedParents);
    } else if (state.wakeup && found.affectedParents.length > 0) {
      for (const parent of found.affectedParents) state.wakeup.affectedToolParents.add(parent);
    }

    const wakeup = state.wakeup;
    if (!wakeup) {
      if (active.length === 0) {
        stopMonitor(state);
        settleIdle(state.session);
        scheduleIdleClose(state.session);
      } else {
        clearIdleTimer(state.session);
        ensureMonitor(state);
      }
      return;
    }
    if (wakeup.settling) return;

    ensureMonitor(state);
    const runActivity = store.readRunActivity(state.session.nativeId);
    if (versionChanged || runActivity === 'running') wakeup.lastChangedAt = now();
    let history: AgyHistoryResult | null = null;
    if (versionChanged) {
      history = await store.loadHistory(state.session.id, state.session.nativeId, state.session.directory).catch(() => null);
      if (activeOwner(state.session.id) !== state || state.wakeup !== wakeup) return;
      recordTaskOwners(state, history, currentActiveSteps);
      publishWakeupRecords(state, wakeup, history, settledPlannerSteps(entries));
    }

    const steps = entries.filter((entry) => entry.step_index >= wakeup.triggerStep && entry.type !== 'EPHEMERAL_MESSAGE');
    const last = steps.at(-1);
    const hasResponse = steps.some((entry) => entry.type === 'PLANNER_RESPONSE' || entry.type === 'ERROR_MESSAGE');
    const terminalResponse = last !== undefined && (
      (last.type === 'PLANNER_RESPONSE' && last.status === 'DONE' && last.tool_calls.length === 0)
      || (last.type === 'PLANNER_RESPONSE' && last.status === 'ERROR')
      || last.type === 'ERROR_MESSAGE'
    );
    const quietFor = now() - wakeup.lastChangedAt;
    const readyToSettle = runActivity !== 'running' && (
      (terminalResponse && (runActivity === 'idle' || quietFor >= wakeupQuietMs))
      || (!hasResponse && runActivity === 'idle' && quietFor >= wakeupGraceMs)
    );
    if (readyToSettle) {
      await settleWakeup(state, 'success', history, entries, hasResponse);
    }
  };

  const assertSettingsMutable = (sessionId: string, reason: string): void => {
    if (activeOwner(sessionId)?.activeTasks.length) {
      throw new NativeAgentError(reason, { status: 409, code: 'NATIVE_CONNECTION_BUSY' });
    }
  };

  return {
    settleIdle,
    clearIdleTimer,
    scheduleIdleClose,
    publishChecklist,
    assertSettingsMutable,
    holdsProcess,
    isWaking,
    hasActiveTasks: (sessionId: string): boolean => (activeOwner(sessionId)?.activeTasks.length ?? 0) > 0,

    attach(session: AgySessionState, process: AgyProcessHandle): void {
      const existing = states.get(session.id);
      if (existing) {
        stopMonitor(existing);
        const hadActive = existing.activeTasks.length > 0 || existing.taskSnapshot?.state === 'active';
        if (existing.activeTasks.length > 0) {
          existing.activeTasks = [];
          existing.activeTaskParents.clear();
          publisher.backgroundTasks(existing.session.directory, existing.session.id, []);
        }
        existing.taskSnapshot = null;
        if (hadActive) {
          void store.taskSnapshot(session.id, session.nativeId, session.directory).then((history) => {
            if (history && states.get(session.id)?.taskSnapshot === null) {
              publisher.tasks(session.directory, session.id, history);
            }
          }).catch(() => undefined);
        }
      }
      const baselineStep = store.lastStepIndex(session.nativeId);
      const state: ProcessBackgroundState = {
        session,
        process,
        generation: `agy-live:${randomUUID()}`,
        baselineStep,
        lastSettledStep: baselineStep,
        lastMessageId: null,
        lastSelection: null,
        handledSystemSteps: new Set(),
        activeTasks: [],
        activeTaskParents: new Map(),
        taskSnapshot: null,
        monitor: null,
        lastTranscriptVersion: store.transcriptVersion(session.nativeId),
        wakeup: null,
        exiting: false,
      };
      states.set(session.id, state);
    },

    onToolReceipt(session: AgySessionState, process: AgyProcessHandle): void {
      const state = activeOwner(session.id);
      if (!state || state.process !== process) return;
      void enqueue(session, process, () => sync(state, { force: true }));
    },

    afterTurn(
      session: AgySessionState,
      process: AgyProcessHandle,
      { send, history, nextTurnQueued = false }: { send: RegistrySendRecordInput; history: AgyHistoryResult | null; nextTurnQueued?: boolean },
    ): AfterTurnOutcome {
      const state = activeOwner(session.id);
      if (!state || state.process !== process) return null;
      state.lastMessageId = send.messageId;
      state.lastSelection = selectionOf(send, session);
      const transcript = readTranscriptSafely(store, session.nativeId);
      if (!transcript) return null;
      const { entries, complete } = transcript;
      const { snapshot, active, records } = buildSnapshot(state, entries, complete);
      state.lastTranscriptVersion = store.transcriptVersion(session.nativeId);
      const previousTaskParents = new Map(state.activeTaskParents);
      const activeSteps = new Set(records.filter((record) => record.task.active).map((record) => record.stepIndex));
      state.activeTaskParents.clear();
      recordTaskOwners(state, history, activeSteps);

      if (nextTurnQueued) {
        state.wakeup = null;
        publishActivity(state, active);
        publishTaskSnapshot(state, snapshot);
        if (active.length > 0) ensureMonitor(state);
        return active.length > 0 ? 'holding' : 'idle';
      }

      const lastPlannerStep = entries.findLast((entry) => entry.type === 'PLANNER_RESPONSE')?.step_index ?? state.lastSettledStep;
      const unhandledAfterTurn = findUnhandledCompletion(
        state,
        records,
        previousTaskParents,
        Math.max(state.lastSettledStep, lastPlannerStep),
      );
      const pendingTrigger = unhandledAfterTurn.triggerStep;
      const settledThrough = pendingTrigger !== null ? pendingTrigger - 1 : (entries.at(-1)?.step_index ?? state.lastSettledStep);
      for (const entry of entries) {
        if (entry.type === 'SYSTEM_MESSAGE' && entry.step_index <= settledThrough) state.handledSystemSteps.add(entry.step_index);
      }
      state.lastSettledStep = Math.max(state.lastSettledStep, settledThrough);

      publishActivity(state, active);
      publishTaskSnapshot(state, snapshot);
      if (pendingTrigger !== null) {
        ensureWakeup(state, pendingTrigger, unhandledAfterTurn.affectedParents);
        ensureMonitor(state);
        void enqueue(session, process, () => sync(state, { force: true }));
        return 'waking';
      }
      if (active.length > 0) {
        clearIdleTimer(session);
        ensureMonitor(state);
        return 'holding';
      }
      stopMonitor(state);
      return 'idle';
    },

    onIdleUpdate(
      session: AgySessionState,
      process: AgyProcessHandle,
      update: Exclude<AgyAcpSessionUpdate, { sessionUpdate: 'usage_update' }>,
    ): void {
      const state = activeOwner(session.id);
      if (!state || state.process !== process || session.turn !== null) return;
      if (state.wakeup?.settling) {
        void enqueue(session, process, () => sync(state, { force: true }));
        return;
      }
      if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
        const match = update.messageId ? ACP_STEP_MESSAGE.exec(update.messageId) : null;
        const step = match?.[1] === undefined ? null : Number(match[1]);
        if (step !== null && step <= state.lastSettledStep) return;
        if (step !== null) {
          const wakeup = ensureWakeup(state, step);
          wakeup.lastChangedAt = now();
          ensureMonitor(state);
          let record = wakeup.streamed.get(step);
          if (!record) {
            record = {
              info: buildAssistantMessage({
                id: assistantId(session.nativeId, step),
                sessionID: session.id,
                parentID: wakeup.parentMessageId,
                created: now(),
                completed: null,
                ...wakeup.selection,
                cwd: session.directory,
              }),
              parts: [],
            };
            wakeup.streamed.set(step, record);
          }
          const isThought = update.sessionUpdate === 'agent_thought_chunk';
          const id = partId(session.nativeId, step, isThought ? 'reasoning' : 'text');
          let part = record.parts.find((candidate) => candidate.id === id);
          const delta = !part && !isThought ? update.content.text.replace(/^\s+/, '') : update.content.text;
          if (!part && delta !== '') {
            part = isThought
              ? buildReasoningPart({ id, sessionID: session.id, messageID: record.info.id, text: '', start: now(), end: null })
              : buildTextPart({ id, sessionID: session.id, messageID: record.info.id, text: '', start: now(), end: null });
            if (isThought) record.parts.unshift(part);
            else record.parts.push(part);
            publisher.records(session.directory, session.id, [record]);
          }
          if (part && delta !== '') {
            part.text += delta;
            publisher.delta(session.directory, {
              sessionID: session.id,
              messageID: record.info.id,
              partID: part.id,
              field: 'text',
              delta,
            });
          }
        }
      }
      void enqueue(session, process, () => sync(state, { force: true }));
    },

    markExiting(session: AgySessionState, process: AgyProcessHandle): void {
      const state = states.get(session.id);
      if (!state || state.process !== process) return;
      state.exiting = true;
      stopMonitor(state);
      if (state.activeTasks.length > 0) {
        state.activeTasks = [];
        state.activeTaskParents.clear();
        publisher.backgroundTasks(session.directory, session.id, []);
      }
    },

    async onProcessExit(session: AgySessionState, process: AgyProcessHandle, error: Error | null, abortRequested = session.abortRequested): Promise<void> {
      const state = states.get(session.id);
      if (!state || state.process !== process) return;
      state.exiting = true;
      stopMonitor(state);
      const hadTasks = state.activeTasks.length > 0 || state.taskSnapshot?.state === 'active';
      state.activeTasks = [];
      state.activeTaskParents.clear();
      if (state.wakeup) {
        const transcript = readTranscriptSafely(store, session.nativeId);
        const entries = transcript?.entries ?? [];
        const hasResponse = entries.some((entry) => entry.step_index >= (state.wakeup?.triggerStep ?? 0) && (entry.type === 'PLANNER_RESPONSE' || entry.type === 'ERROR_MESSAGE'));
        const outcome = abortRequested ? 'aborted' : 'error';
        await settleWakeup(state, outcome, null, entries, hasResponse, abortRequested ? undefined : error?.message ?? 'Antigravity process exited');
      }
      if (states.get(state.session.id) !== state) return;
      if (hadTasks) publisher.backgroundTasks(session.directory, session.id, []);
      state.taskSnapshot = null;
      states.delete(session.id);
      if (hadTasks) {
        const history = await store.taskSnapshot(session.id, session.nativeId, session.directory).catch(() => null);
        if (history && !states.has(session.id)) publisher.tasks(session.directory, session.id, history);
      }
      settleIdle(session);
    },

    liveRecords(sessionId: string): NativeMessageRecord[] | null {
      const wakeup = owned(sessionId)?.wakeup;
      return wakeup && wakeup.streamed.size > 0 ? [...wakeup.streamed.values()] : null;
    },

    sessionTasks(sessionId: string, directory: string): AgyTaskSnapshot | null {
      const state = activeOwner(sessionId);
      if (!state || !state.taskSnapshot || state.activeTasks.length === 0) return null;
      if (!sameDirectory(state.session.directory, directory)) return null;
      return structuredClone(state.taskSnapshot);
    },

    outputGeneration(sessionId: string, nativeId: string, generation: string): string {
      const state = activeOwner(sessionId);
      if (state && generation === state.generation) return `agy-history:${nativeId}`;
      return generation;
    },

    snapshot(): AgyBackgroundTaskDirectorySnapshot {
      return Object.fromEntries(
        [...states.values()]
          .filter((state) => !state.exiting && state.session.process === state.process && state.activeTasks.length > 0)
          .map((state) => [state.session.id, { directory: state.session.directory, tasks: structuredClone(state.activeTasks) }]),
      );
    },

    clear(): void {
      for (const state of states.values()) stopMonitor(state);
      states.clear();
    },
  };
};
