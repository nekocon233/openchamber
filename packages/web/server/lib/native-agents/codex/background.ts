import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

import type { JsonObject } from '../../shared/json-values.js';
import { invalidRequestError, NativeAgentError } from '../errors.js';
import { decodeNativeSessionId } from '../ids.js';
import type { CodexLiveConfig, CodexLivePublisher, LiveItem, LiveThread, LiveTurn } from './live-contracts.js';
import type { CodexSendRecord } from './projector.js';
import type { JsonRpcRequest } from './rpc.js';

const POLL_INTERVAL_MS = 3_000;
const WAKEUP_BATCH_MS = 250;
const MAX_HANDLED_IDS = 200;
const MAX_OUTPUT_TAIL_CHARS = 1_500;
const MAX_MISSING_POLLS = 2;

const terminalSchema = z.object({
  processId: z.string().min(1),
  itemId: z.string().min(1),
  command: z.string(),
  cwd: z.string(),
  osPid: z.number().int().nonnegative().nullable().optional(),
});

const terminalPageSchema = z.object({
  data: z.array(terminalSchema),
  nextCursor: z.string().nullish(),
});

const terminateResponseSchema = z.object({
  terminated: z.boolean().optional(),
}).passthrough();

const commandItemSchema = z.object({
  id: z.string().min(1),
  type: z.literal('commandExecution'),
  command: z.string().catch(''),
  cwd: z.string().catch(''),
  processId: z.string().min(1).nullish().catch(null),
  status: z.string().catch('unknown'),
  aggregatedOutput: z.string().nullish().catch(null),
  exitCode: z.number().int().nullish().catch(null),
  durationMs: z.number().nonnegative().nullish().catch(null),
});

export type CodexBackgroundActivity = {
  id: string;
  type: 'local_bash';
  description: string;
};

export type CodexBackgroundTaskEntry = {
  id: string;
  type: 'local_bash';
  description: string;
  active: boolean;
  ambient: false;
  status: 'running';
  canStop: true;
  outputAvailable: false;
  toolUseId?: string;
  startedAt?: number;
};

export type CodexTaskSnapshot = {
  state: 'active' | 'inactive';
  generation: string | null;
  revision: number;
  tasks: CodexBackgroundTaskEntry[];
  omitted: 0;
};

interface TrackedTerminal {
  processId: string;
  itemId: string;
  command: string;
  cwd: string;
  osPid: number | null;
  startedAt: number;
}

interface PendingTurnItem {
  turnId: string;
  itemId: string;
  processId: string | null;
  command: string;
  cwd: string;
  startedAt: number;
  missingPolls: number;
}

interface CompletedTerminal {
  processId: string | null;
  itemId: string | null;
  command: string;
  cwd: string;
  status: 'completed' | 'failed' | 'unknown';
  exitCode: number | null;
  output: string | null;
  durationMs: number | null;
}

interface ThreadBackgroundState {
  threadId: string;
  sessionId: string;
  directory: string;
  generation: string;
  revision: number;
  lastConfig: CodexLiveConfig | null;
  lastSend: CodexSendRecord | null;
  tasks: Map<string, TrackedTerminal>;
  pendingTurnItems: Map<string, PendingTurnItem>;
  lastActivity: CodexBackgroundActivity[];
  lastSnapshot: CodexTaskSnapshot | null;
  suppressed: Set<string>;
  inFlightStops: Map<string, number>;
  heldDuringStop: Map<string, CompletedTerminal>;
  handled: Set<string>;
  pendingCompletions: CompletedTerminal[];
  flushTimer: ReturnType<typeof setTimeout> | null;
  monitor: ReturnType<typeof setInterval> | null;
  activePoll: { generation: string } | null;
  pollQueued: boolean;
  baselineEstablished: boolean;
  waking: boolean;
}

export interface CreateCodexBackgroundTerminalsOptions {
  request: JsonRpcRequest;
  publisher: Pick<CodexLivePublisher, 'backgroundTasks' | 'tasks'>;
  getThread: (threadId: string) => LiveThread | undefined;
  readWakeupEnabled?: (() => Promise<boolean> | boolean) | undefined;
  onWake?: ((live: LiveThread, prompt: string, config: CodexLiveConfig, send: CodexSendRecord, generationCurrent: () => boolean) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
  pollIntervalMs?: number | undefined;
  batchMs?: number | undefined;
}

const sameDirectory = (left: string, right: string): boolean => path.resolve(left) === path.resolve(right);

const sameActivity = (left: readonly CodexBackgroundActivity[], right: readonly CodexBackgroundActivity[]): boolean => (
  left.length === right.length
  && left.every((task, index) => {
    const other = right[index];
    return other !== undefined && task.id === other.id && task.type === other.type && task.description === other.description;
  })
);

const sameSnapshot = (left: CodexTaskSnapshot | null, right: CodexTaskSnapshot): boolean => (
  left !== null
  && left.state === right.state
  && left.generation === right.generation
  && left.tasks.length === right.tasks.length
  && left.tasks.every((task, index) => {
    const other = right.tasks[index];
    return other !== undefined && task.id === other.id && task.description === other.description && task.toolUseId === other.toolUseId;
  })
);

const rememberBounded = (set: Set<string>, value: string | null | undefined): void => {
  if (!value) return;
  set.delete(value);
  set.add(value);
  while (set.size > MAX_HANDLED_IDS) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
};

const formatOutputTail = (output: string | null): string | null => {
  if (!output) return null;
  const trimmed = output.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_OUTPUT_TAIL_CHARS) return trimmed;
  return `...[truncated]\n${trimmed.slice(-MAX_OUTPUT_TAIL_CHARS)}`;
};

const fenceFor = (text: string): string => {
  let max = 2;
  for (const match of text.matchAll(/`+/g)) max = Math.max(max, match[0].length);
  return '`'.repeat(max + 1);
};

const formatWakeupPrompt = (completions: readonly CompletedTerminal[]): string => {
  const header = completions.length === 1
    ? '[Background command ended]'
    : `[${completions.length} background commands ended]`;
  const lines = completions.map((entry) => {
    const label = entry.command.trim() || entry.processId || entry.itemId || 'command';
    const meta: string[] = [];
    if (entry.processId) meta.push(`processId=${entry.processId}`);
    if (entry.cwd) meta.push(`cwd=${entry.cwd}`);
    if (entry.exitCode !== null) meta.push(`exitCode=${entry.exitCode}`);
    else if (entry.status === 'unknown') meta.push('exitCode=unavailable (disappeared from background terminal list)');
    else meta.push(`status=${entry.status}`);
    if (entry.durationMs !== null) meta.push(`durationMs=${Math.round(entry.durationMs)}`);
    const tail = formatOutputTail(entry.output);
    if (!tail) return `- ${label} (${meta.join(', ')})`;
    const fence = fenceFor(tail);
    return `- ${label} (${meta.join(', ')})\nOutput tail:\n${fence}\n${tail}\n${fence}`;
  });
  return `${header}\n${lines.join('\n')}\nInspect the result and continue if needed.`;
};

const statusOfCompletion = (raw: string): 'completed' | 'failed' | 'unknown' => {
  if (raw === 'completed') return 'completed';
  if (raw === 'failed') return 'failed';
  return 'unknown';
};

export const createCodexBackgroundTerminals = ({
  request,
  publisher,
  getThread,
  readWakeupEnabled = () => false,
  onWake = async () => undefined,
  now = Date.now,
  pollIntervalMs = POLL_INTERVAL_MS,
  batchMs = WAKEUP_BATCH_MS,
}: CreateCodexBackgroundTerminalsOptions) => {
  const states = new Map<string, ThreadBackgroundState>();

  const getOrCreate = (live: LiveThread): ThreadBackgroundState => {
    let state = states.get(live.threadId);
    if (!state) {
      state = {
        threadId: live.threadId,
        sessionId: live.sessionId,
        directory: live.directory,
        generation: `codex-bg:${randomUUID()}`,
        revision: 0,
        lastConfig: null,
        lastSend: null,
        tasks: new Map(),
        pendingTurnItems: new Map(),
        lastActivity: [],
        lastSnapshot: null,
        suppressed: new Set(),
        inFlightStops: new Map(),
        heldDuringStop: new Map(),
        handled: new Set(),
        pendingCompletions: [],
        flushTimer: null,
        monitor: null,
        activePoll: null,
        pollQueued: false,
        baselineEstablished: false,
        waking: false,
      };
      states.set(live.threadId, state);
    }
    return state;
  };

  const stopMonitor = (state: ThreadBackgroundState): void => {
    if (state.monitor !== null) {
      clearInterval(state.monitor);
      state.monitor = null;
    }
  };

  const clearFlush = (state: ThreadBackgroundState): void => {
    if (state.flushTimer !== null) {
      clearTimeout(state.flushTimer);
      state.flushTimer = null;
    }
  };

  const isInFlightStop = (state: ThreadBackgroundState, processId: string | null, itemId: string | null): boolean => (
    Boolean((processId && (state.inFlightStops.get(processId) ?? 0) > 0) || (itemId && (state.inFlightStops.get(itemId) ?? 0) > 0))
  );

  const adjustInFlightStops = (state: ThreadBackgroundState, ids: readonly string[], delta: 1 | -1): void => {
    for (const id of ids) {
      if (!id) continue;
      const next = (state.inFlightStops.get(id) ?? 0) + delta;
      if (next > 0) state.inFlightStops.set(id, next);
      else state.inFlightStops.delete(id);
    }
  };

  const completionKey = (entry: { processId: string | null; itemId: string | null }): string | null => entry.processId ?? entry.itemId;

  const publish = (state: ThreadBackgroundState): void => {
    const activity: CodexBackgroundActivity[] = [];
    const entries: CodexBackgroundTaskEntry[] = [];
    for (const task of state.tasks.values()) {
      const description = task.command.trim() || task.processId;
      activity.push({ id: task.processId, type: 'local_bash', description });
      entries.push({
        id: task.processId,
        type: 'local_bash',
        description,
        active: true,
        ambient: false,
        status: 'running',
        canStop: true,
        outputAvailable: false,
        toolUseId: task.itemId,
        startedAt: task.startedAt,
      });
    }
    if (!sameActivity(state.lastActivity, activity)) {
      state.lastActivity = activity;
      publisher.backgroundTasks(state.directory, state.sessionId, activity);
    }
    const snapshot: CodexTaskSnapshot = entries.length > 0
      ? { state: 'active', generation: state.generation, revision: state.revision + 1, tasks: entries, omitted: 0 }
      : { state: 'inactive', generation: null, revision: state.revision + 1, tasks: [], omitted: 0 };
    if (!sameSnapshot(state.lastSnapshot, snapshot)) {
      state.revision += 1;
      snapshot.revision = state.revision;
      state.lastSnapshot = snapshot;
      publisher.tasks(state.directory, state.sessionId, snapshot);
    }
  };

  const listTerminals = async (threadId: string): Promise<TrackedTerminal[]> => {
    const found: TrackedTerminal[] = [];
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const params: JsonObject = { threadId, limit: 100 };
      if (cursor !== null) params.cursor = cursor;
      const page = terminalPageSchema.parse(await request('thread/backgroundTerminals/list', params));
      for (const item of page.data) {
        found.push({
          processId: item.processId,
          itemId: item.itemId,
          command: item.command,
          cwd: item.cwd,
          osPid: item.osPid ?? null,
          startedAt: now(),
        });
      }
      const next = page.nextCursor ?? null;
      if (next !== null) {
        if (cursors.has(next)) throw new Error('Codex background terminal list cursor did not advance');
        cursors.add(next);
      }
      cursor = next;
    } while (cursor !== null);
    return found;
  };

  const scheduleFlush = (state: ThreadBackgroundState, generation: string): void => {
    if (state.pendingCompletions.length === 0 || state.generation !== generation) return;
    clearFlush(state);
    state.flushTimer = setTimeout(() => {
      state.flushTimer = null;
      void flushWakeups(state, generation);
    }, batchMs);
    state.flushTimer.unref?.();
  };

  const flushWakeups = async (state: ThreadBackgroundState, generation: string): Promise<void> => {
    if (state.waking || state.generation !== generation) return;
    if (state.pendingCompletions.length === 0 || !state.lastConfig || !state.lastSend) return;
    const live = getThread(state.threadId);
    if (!live || live.childSession || live.busy || live.turn || live.pendingPrompts > 0 || !live.loaded) return;
    const batch = state.pendingCompletions.splice(0);
    let enabled = false;
    try { enabled = await readWakeupEnabled(); }
    catch {
      return;
    }
    if (!enabled || state.generation !== generation) return;
    const current = getThread(state.threadId);
    if (!current || current.childSession || current.busy || current.turn || current.pendingPrompts > 0 || !current.loaded) return;
    state.waking = true;
    try {
      await onWake(current, formatWakeupPrompt(batch), state.lastConfig, state.lastSend, () => state.generation === generation);
    } catch (error) {
      console.warn('[native-agents] Codex background wakeup failed:', state.sessionId, error instanceof Error ? error.message : String(error));
    } finally {
      if (state.generation === generation) {
        state.waking = false;
        if (state.pendingCompletions.length > 0 && state.flushTimer === null) scheduleFlush(state, generation);
      }
    }
  };

  const queueWake = (state: ThreadBackgroundState, completion: CompletedTerminal): void => {
    if (isInFlightStop(state, completion.processId, completion.itemId)) {
      const key = completionKey(completion);
      if (key) state.heldDuringStop.set(key, completion);
      return;
    }
    state.pendingCompletions.push(completion);
    scheduleFlush(state, state.generation);
  };

  const releaseHeldStops = (state: ThreadBackgroundState, ids: readonly string[], discard: boolean): void => {
    const idSet = new Set(ids);
    for (const [key, completion] of [...state.heldDuringStop]) {
      if (!idSet.has(key) && !(completion.processId && idSet.has(completion.processId)) && !(completion.itemId && idSet.has(completion.itemId))) continue;
      if (!discard && isInFlightStop(state, completion.processId, completion.itemId)) continue;
      state.heldDuringStop.delete(key);
      if (!discard && !isSuppressed(state, completion.processId, completion.itemId)) {
        state.pendingCompletions.push(completion);
      }
    }
    if (!discard && state.pendingCompletions.length > 0) scheduleFlush(state, state.generation);
  };

  const isSuppressed = (state: ThreadBackgroundState, processId: string | null, itemId: string | null): boolean => {
    let suppressed = false;
    if (processId && state.suppressed.delete(processId)) suppressed = true;
    if (itemId && state.suppressed.delete(itemId)) suppressed = true;
    return suppressed;
  };

  const ensureMonitor = (state: ThreadBackgroundState): void => {
    if (state.monitor !== null) return;
    state.monitor = setInterval(() => {
      const live = getThread(state.threadId);
      if (!live || !live.loaded || (state.tasks.size === 0 && state.pendingTurnItems.size === 0)) {
        stopMonitor(state);
        return;
      }
      void poll(live);
    }, pollIntervalMs);
    state.monitor.unref?.();
  };

  const poll = async (live: LiveThread): Promise<void> => {
    if (live.childSession || !live.loaded) return;
    const state = getOrCreate(live);
    if (state.activePoll) {
      state.pollQueued = true;
      return;
    }
    const token = { generation: state.generation };
    state.activePoll = token;
    try {
      do {
        state.pollQueued = false;
        const generation = token.generation;
        if (state.generation !== generation) return;
        let listed: TrackedTerminal[];
        try {
          listed = await listTerminals(live.threadId);
        } catch {
          if (state.generation !== generation) return;
          if (state.tasks.size === 0 && state.pendingTurnItems.size === 0) stopMonitor(state);
          else ensureMonitor(state);
          return;
        }
        const current = getThread(live.threadId);
        if (state.generation !== generation || !current || !current.loaded) return;

        const next = new Map<string, TrackedTerminal>();
        const listedItemIds = new Set<string>();
        for (const terminal of listed) {
          if (state.handled.has(terminal.processId) || state.handled.has(terminal.itemId)) continue;
          listedItemIds.add(terminal.itemId);
          const existing = state.tasks.get(terminal.processId);
          const pending = state.pendingTurnItems.get(terminal.itemId);
          next.set(terminal.processId, {
            ...terminal,
            startedAt: existing?.startedAt ?? pending?.startedAt ?? terminal.startedAt,
          });
          if (pending) state.pendingTurnItems.delete(terminal.itemId);
        }

        for (const [itemId, pending] of [...state.pendingTurnItems]) {
          if (listedItemIds.has(itemId)) continue;
          pending.missingPolls += 1;
          if (pending.missingPolls >= MAX_MISSING_POLLS) state.pendingTurnItems.delete(itemId);
        }

        if (state.baselineEstablished) {
          for (const [processId, previous] of state.tasks) {
            if (next.has(processId)) continue;
            if (state.handled.has(processId) || state.handled.has(previous.itemId)) continue;
            rememberBounded(state.handled, processId);
            rememberBounded(state.handled, previous.itemId);
            if (!isSuppressed(state, processId, previous.itemId) && !current.busy && !current.turn && current.pendingPrompts === 0) {
              queueWake(state, {
                processId,
                itemId: previous.itemId,
                command: previous.command,
                cwd: previous.cwd,
                status: 'unknown',
                exitCode: null,
                output: null,
                durationMs: null,
              });
            }
          }
        }

        state.tasks = next;
        state.baselineEstablished = true;
        publish(state);
        if (next.size === 0 && state.pendingTurnItems.size === 0) stopMonitor(state);
        else ensureMonitor(state);
      } while (state.pollQueued && state.activePoll === token);
    } finally {
      if (state.activePoll === token) state.activePoll = null;
    }
  };

  const findTrackedByCompletion = (state: ThreadBackgroundState, processId: string | null, itemId: string) => {
    if (processId && state.tasks.has(processId)) return { task: state.tasks.get(processId) ?? null, pending: null };
    for (const task of state.tasks.values()) {
      if (task.itemId === itemId) return { task, pending: null };
    }
    const pending = state.pendingTurnItems.get(itemId) ?? null;
    return { task: null, pending };
  };

  const threadIdFor = (sessionId: string): string => {
    const decoded = decodeNativeSessionId(sessionId);
    if (!decoded || decoded.backend !== 'codex') throw invalidRequestError(`Not a Codex session: ${sessionId}`);
    return decoded.threadId;
  };

  const resetState = (state: ThreadBackgroundState): void => {
    state.generation = `codex-bg:${randomUUID()}`;
    stopMonitor(state);
    clearFlush(state);
    state.pendingCompletions = [];
    state.pendingTurnItems.clear();
    state.suppressed.clear();
    state.inFlightStops.clear();
    state.heldDuringStop.clear();
    state.handled.clear();
    state.baselineEstablished = false;
    state.activePoll = null;
    state.pollQueued = false;
    state.waking = false;
    if (state.tasks.size > 0 || state.lastActivity.length > 0 || state.lastSnapshot?.state === 'active') {
      state.tasks.clear();
      publish(state);
    } else {
      state.tasks.clear();
    }
  };

  return {
    onTurnStarted(live: LiveThread): void {
      const state = states.get(live.threadId);
      if (!state) return;
      state.pendingCompletions = [];
      clearFlush(state);
    },

    observeTurnSettled(live: LiveThread, turn: LiveTurn, send: CodexSendRecord | null, interrupted: boolean): void {
      if (live.childSession) return;
      const state = getOrCreate(live);
      state.sessionId = live.sessionId;
      state.directory = live.directory;
      if (live.config) state.lastConfig = { ...live.config };
      if (send) state.lastSend = { ...send };
      for (const itemId of turn.order) {
        const times = turn.itemTimes.get(itemId);
        if (times && times.end !== null) continue;
        const parsed = commandItemSchema.safeParse(turn.items.get(itemId));
        if (!parsed.success) continue;
        const pending: PendingTurnItem = {
          turnId: turn.id,
          itemId: parsed.data.id,
          processId: parsed.data.processId ?? null,
          command: parsed.data.command,
          cwd: parsed.data.cwd,
          startedAt: times?.start ?? now(),
          missingPolls: 0,
        };
        state.pendingTurnItems.set(pending.itemId, pending);
        if (interrupted) {
          if (pending.processId) state.suppressed.add(pending.processId);
          state.suppressed.add(pending.itemId);
        }
      }
      if (live.loaded && (state.tasks.size > 0 || state.pendingTurnItems.size > 0)) void poll(live);
    },

    onCommandCompleted(live: LiveThread, _turnId: string, rawItem: LiveItem): void {
      if (live.childSession) return;
      const parsed = commandItemSchema.safeParse(rawItem);
      if (!parsed.success) return;
      const state = states.get(live.threadId);
      if (!state) return;
      const item = parsed.data;
      const { task, pending } = findTrackedByCompletion(state, item.processId ?? null, item.id);
      if (!task && !pending) return;
      const processId = item.processId ?? task?.processId ?? pending?.processId ?? null;
      if (processId) state.tasks.delete(processId);
      state.pendingTurnItems.delete(item.id);
      rememberBounded(state.handled, processId);
      rememberBounded(state.handled, item.id);
      const suppressed = isSuppressed(state, processId, item.id);
      publish(state);
      if (state.tasks.size === 0 && state.pendingTurnItems.size === 0) stopMonitor(state);
      if (suppressed || live.busy || live.turn || live.pendingPrompts > 0 || item.status === 'interrupted') return;
      queueWake(state, {
        processId,
        itemId: item.id,
        command: item.command || task?.command || pending?.command || '',
        cwd: item.cwd || task?.cwd || pending?.cwd || live.directory,
        status: statusOfCompletion(item.status),
        exitCode: item.exitCode ?? null,
        output: item.aggregatedOutput ?? null,
        durationMs: item.durationMs ?? null,
      });
    },

    async stopAll(live: LiveThread): Promise<boolean> {
      const state = getOrCreate(live);
      const hadTracked = state.tasks.size > 0 || state.pendingTurnItems.size > 0;
      if (!live.loaded && !hadTracked) return false;
      let listed: TrackedTerminal[] | null = null;
      if (live.loaded) {
        try { listed = await listTerminals(live.threadId); }
        catch { listed = null; }
      }
      if (!hadTracked && (!listed || listed.length === 0)) return false;
      const ids = new Set<string>();
      for (const task of state.tasks.values()) { ids.add(task.processId); ids.add(task.itemId); }
      for (const pending of state.pendingTurnItems.values()) {
        if (pending.processId) ids.add(pending.processId);
        ids.add(pending.itemId);
      }
      for (const terminal of listed ?? []) { ids.add(terminal.processId); ids.add(terminal.itemId); }
      const idList = [...ids];
      const generation = state.generation;
      adjustInFlightStops(state, idList, 1);
      let cleaned = false;
      try {
        await request('thread/backgroundTerminals/clean', { threadId: live.threadId });
        cleaned = true;
      } finally {
        if (state.generation === generation) {
          adjustInFlightStops(state, idList, -1);
          releaseHeldStops(state, idList, cleaned);
        }
      }
      if (state.generation !== generation) return true;
      for (const id of idList) {
        rememberBounded(state.suppressed, id);
        rememberBounded(state.handled, id);
      }
      state.pendingCompletions = [];
      clearFlush(state);
      state.tasks.clear();
      state.pendingTurnItems.clear();
      stopMonitor(state);
      publish(state);
      return true;
    },

    async stopTask(sessionId: string, directory: string, taskId: string, generation: string): Promise<{ accepted: true }> {
      const state = states.get(threadIdFor(sessionId));
      if (!state) throw new NativeAgentError('Codex background terminal list is not active', { status: 409, code: 'NATIVE_TASK_QUERY_CLOSED' });
      if (!sameDirectory(state.directory, directory)) throw invalidRequestError('Task directory does not match its session');
      if (state.tasks.size === 0) throw new NativeAgentError('Codex background terminal list is not active', { status: 409, code: 'NATIVE_TASK_QUERY_CLOSED' });
      if (state.generation !== generation) throw new NativeAgentError('Codex background terminal list changed', { status: 409, code: 'NATIVE_TASK_GENERATION_MISMATCH' });
      const task = state.tasks.get(taskId);
      if (!task) throw new NativeAgentError('Codex background terminal was not found', { status: 404, code: 'NATIVE_TASK_NOT_FOUND' });
      const idList = [task.processId, task.itemId];
      adjustInFlightStops(state, idList, 1);
      let terminated = false;
      try {
        const result = terminateResponseSchema.parse(await request('thread/backgroundTerminals/terminate', { threadId: state.threadId, processId: taskId }));
        terminated = result.terminated !== false;
      } finally {
        if (state.generation === generation) {
          adjustInFlightStops(state, idList, -1);
          releaseHeldStops(state, idList, terminated);
        }
      }
      if (state.generation !== generation) return { accepted: true };
      if (!terminated) {
        const live = getThread(state.threadId);
        if (live) void poll(live);
        return { accepted: true };
      }
      rememberBounded(state.suppressed, task.processId);
      rememberBounded(state.suppressed, task.itemId);
      state.pendingCompletions = state.pendingCompletions.filter((entry) => entry.processId !== taskId && entry.itemId !== task.itemId);
      if (state.pendingCompletions.length === 0) clearFlush(state);
      rememberBounded(state.handled, task.processId);
      rememberBounded(state.handled, task.itemId);
      state.tasks.delete(taskId);
      state.pendingTurnItems.delete(task.itemId);
      if (state.tasks.size === 0 && state.pendingTurnItems.size === 0) stopMonitor(state);
      publish(state);
      return { accepted: true };
    },

    sessionTasks(sessionId: string, directory: string): CodexTaskSnapshot {
      const state = states.get(threadIdFor(sessionId));
      if (!state) return { state: 'inactive', generation: null, revision: 0, tasks: [], omitted: 0 };
      if (!sameDirectory(state.directory, directory)) throw invalidRequestError('Task directory does not match its session');
      if (state.lastSnapshot) return structuredClone(state.lastSnapshot);
      return { state: 'inactive', generation: null, revision: state.revision, tasks: [], omitted: 0 };
    },

    backgroundTaskSnapshot() {
      const snapshot: Record<string, { directory: string; tasks: CodexBackgroundActivity[] }> = {};
      for (const state of states.values()) {
        if (state.lastActivity.length === 0) continue;
        snapshot[state.sessionId] = { directory: state.directory, tasks: state.lastActivity.map((task) => ({ ...task })) };
      }
      return snapshot;
    },

    resetThread(threadId: string): void {
      const state = states.get(threadId);
      if (!state) return;
      resetState(state);
    },

    resetAll(): void {
      for (const state of states.values()) resetState(state);
    },
  };
};
