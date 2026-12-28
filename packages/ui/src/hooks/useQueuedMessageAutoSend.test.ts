import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, setSystemTime, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { z } from 'zod';
import { OpenCode } from '@opencode/client';
import type { Agent, Message, Session } from '@/lib/opencode/model';
import type { FollowUpQueueAPI } from '@/lib/api/types';
import { FOLLOW_UP_QUEUE_CLAIM_TTL_MS } from '@/lib/followUpQueue';
import { getMessageQueueKey, useMessageQueueStore, createMessageQueueStore, createMessageQueueTarget, type QueuedMessage } from '../stores/messageQueueStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { normalizeOpencodeError, opencodeClient } from '@/lib/opencode/client';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { setSyncRefs } from '@/sync/sync-refs';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useSelectionStore } from '@/sync/selection-store';

let visibleAgents: Agent[] = [];
const sendMessageCalls: unknown[][] = [];
// `leave` runs the send's requestLeaving, as the real send does right before its request goes out.
type SendResult = (leave: () => Promise<void>) => Promise<void>;
const leaveThenResolve: SendResult = (leave) => leave();
let sendMessageResult: SendResult = leaveThenResolve;
const sendProgressSchema = z.object({ progress: z.object({ requestLeaving: z.custom<() => Promise<void>>((value) => value instanceof Function) }).optional() });
const sendSkillsSchema = z.object({
  skills: z.object({
    names: z.array(z.string()),
    instructionFor: z.custom<(names: readonly string[]) => string | null>((value) => value instanceof Function),
  }),
});

const getVisibleAgentsMock = mock(() => visibleAgents);

mock.module('@/stores/useConfigStore', () => ({
  useConfigStore: {
    getState: () => ({
      getVisibleAgents: getVisibleAgentsMock,
    }),
  },
}));

mock.module('@/sync/session-ui-store', () => ({
  useSessionUIStore: {
    getState: () => ({
      sendMessage: (...args: unknown[]) => {
        sendMessageCalls.push(args);
        const progress = sendProgressSchema.safeParse(args[9]).data?.progress;
        return sendMessageResult(async () => { await progress?.requestLeaving(); });
      },
      sessionAbortFlags: new Map(),
    }),
  },
}));

import {
  buildQueuedAutoSendPayload,
  createQueuedAutoSendRetryScheduler,
  getQueuedAutoSendRetryDelayMs,
  isQueuedAutoSendBackedOff,
  resolveQueuedSessionStatusType,
  sendClaimedFollowUp,
  runQueuedAutoSendAction,
  sendQueuedAutoSendPayload,
  shouldDispatchQueuedAutoSend,
  useQueuedMessageAutoSend,
} from './useQueuedMessageAutoSend';

test('a VS Code queued compaction applies its captured model only when the foreground queue dispatches it', async () => {
  const calls: unknown[][] = [];
  const requestLeaving = async () => {};
  const queued: QueuedMessage = {
    id: 'queued-1', content: '/compact', text: '', createdAt: 1, action: 'compact',
    actionId: 'msg_00000000compact',
    actionSelection: 'captured',
    sendConfig: { providerID: 'provider', modelID: 'model', variant: 'high' },
  };
  const payload = buildQueuedAutoSendPayload([queued]);
  if (!payload) throw new Error('queued compaction payload missing');
  await runQueuedAutoSendAction(
    { runtimeKey: getRuntimeKey(), sessionId: 'session', directory: '/repo' },
    payload,
    requestLeaving,
    async (...args) => { calls.push(args); },
  );
  expect(calls).toEqual([[
    'session', { providerID: 'provider', modelID: 'model', variant: 'high' }, '/repo',
    { id: 'msg_00000000compact', mode: 'queue', selection: 'captured', requestLeaving },
  ]]);
});

test('a VS Code queued compaction refuses a stale runtime before switching a model or compacting', async () => {
  const original = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };
  const calls: unknown[][] = [];
  const payload = buildQueuedAutoSendPayload([{
    id: 'queued-stale', content: '/compact', text: '', createdAt: 1, action: 'compact',
    actionId: 'msg_00000000stale', actionSelection: 'captured',
    sendConfig: { providerID: 'provider', modelID: 'model-b', variant: 'high' },
  }]);
  if (!payload) throw new Error('queued compaction payload missing');
  const target = { runtimeKey: original.runtimeKey, sessionId: 'session', directory: '/repo' };
  useMessageQueueStore.setState({
    queuedMessages: { [getMessageQueueKey(target)]: [{
      id: 'queued-stale', content: '/compact', text: '', createdAt: 1, action: 'compact',
      actionId: 'msg_00000000stale', actionSelection: 'captured',
      sendConfig: { providerID: 'provider', modelID: 'model-b', variant: 'high' },
    }] },
  });
  try {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-b.test', runtimeKey: 'runtime-b' });
    expect(() => runQueuedAutoSendAction(
      target,
      payload,
      async () => {},
      async (...args) => { calls.push(args); },
    )).toThrow('another runtime');
    expect(calls).toEqual([]);
    expect(useMessageQueueStore.getState().getQueueForTarget(target).map((item) => item.id)).toEqual(['queued-stale']);
    expect(useMessageQueueStore.getState().getQueueForTarget({ ...target, runtimeKey: 'runtime-b' })).toEqual([]);
  } finally {
    useMessageQueueStore.setState({ queuedMessages: {} });
    switchRuntimeEndpoint(original);
  }
});

describe('queued auto-send retry scheduler', () => {
  test('wakes the queue when backoff expires', () => {
    const callbacks = new Map<number, () => void>();
    let nextTimer = 0;
    let wakeups = 0;
    const scheduler = createQueuedAutoSendRetryScheduler(
      () => { wakeups += 1; },
      () => 1_000,
      (callback, delay) => {
        callbacks.set(++nextTimer, callback);
        expect(delay).toBe(500);
        return nextTimer as unknown as ReturnType<typeof setTimeout>;
      },
      (timer) => { callbacks.delete(timer as unknown as number); },
    );

    scheduler.schedule(1_500);
    expect(callbacks.size).toBe(1);
    callbacks.values().next().value?.();
    expect(wakeups).toBe(1);
  });

  test('keeps the earliest retry and cancels it on dispose', () => {
    const callbacks = new Map<number, () => void>();
    let nextTimer = 0;
    const delays: number[] = [];
    const scheduler = createQueuedAutoSendRetryScheduler(
      () => undefined,
      () => 1_000,
      (callback, delay) => {
        callbacks.set(++nextTimer, callback);
        delays.push(delay);
        return nextTimer as unknown as ReturnType<typeof setTimeout>;
      },
      (timer) => { callbacks.delete(timer as unknown as number); },
    );

    scheduler.schedule(3_000);
    scheduler.schedule(4_000);
    scheduler.schedule(2_000);

    expect(delays).toEqual([2_000, 1_000]);
    expect(callbacks.size).toBe(1);
    scheduler.dispose();
    expect(callbacks.size).toBe(0);
  });
});

describe('shouldDispatchQueuedAutoSend', () => {
  test('dispatches only after an active session becomes idle', () => {
    expect(shouldDispatchQueuedAutoSend('busy', 'idle', false)).toBe(true);
    expect(shouldDispatchQueuedAutoSend('retry', 'idle', false)).toBe(true);
  });

  test('does not dispatch when idle is only first seen or status is missing', () => {
    expect(shouldDispatchQueuedAutoSend(undefined, 'idle', false)).toBe(false);
    expect(shouldDispatchQueuedAutoSend('idle', 'idle', false)).toBe(false);
  });

  test('dispatches when idle→idle and queue has items', () => {
    expect(shouldDispatchQueuedAutoSend('idle', 'idle', true)).toBe(true);
  });
});

describe('queued auto-send retry backoff', () => {
  test('delay grows exponentially and is capped', () => {
    expect(getQueuedAutoSendRetryDelayMs(1)).toBe(2000);
    expect(getQueuedAutoSendRetryDelayMs(2)).toBe(4000);
    expect(getQueuedAutoSendRetryDelayMs(3)).toBe(8000);
    expect(getQueuedAutoSendRetryDelayMs(10)).toBe(60000);
    expect(getQueuedAutoSendRetryDelayMs(100)).toBe(60000);
  });

  test('backs off only the failed message within its window', () => {
    const failure = { messageId: 'queued-1', failures: 1, nextAttemptAt: 10_000 };

    expect(isQueuedAutoSendBackedOff(failure, 'queued-1', 9_999)).toBe(true);
    expect(isQueuedAutoSendBackedOff(failure, 'queued-1', 10_000)).toBe(false);
    expect(isQueuedAutoSendBackedOff(failure, 'queued-2', 9_999)).toBe(false);
    expect(isQueuedAutoSendBackedOff(undefined, 'queued-1', 0)).toBe(false);
  });
});

describe('resolveQueuedSessionStatusType', () => {
  const DIRECTORY = '/repo';
  const session = (id: string, parentID: string): Session => ({
    id, parentID, projectID: 'project', directory: DIRECTORY, title: id, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  });

  const assistantMessage = (id: string, completed?: number): Message => ({
    id,
    role: 'assistant',
    sessionID: 'ses_1',
    time: { created: 1, ...(completed !== undefined ? { completed } : {}) },
  } as Message);

  let childStores: ChildStoreManager;

  beforeEach(() => {
    childStores = new ChildStoreManager();
    const store = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    store.setState({ status: 'complete', session_status: {}, message: {} });
    setSyncRefs({} as never, childStores, DIRECTORY);
  });

  test('treats a session with an in-flight assistant turn as busy even when the status entry is missing', () => {
    // The server status map only lists busy/retry sessions, so a missed busy
    // event leaves NO status entry while the turn is still streaming. The
    // queue gate must not read that absence as idle: queued prompts would be
    // dispatched into the running turn and merged into one model response.
    childStores.ensureChild(DIRECTORY, { bootstrap: false }).setState({
      message: { ses_1: [assistantMessage('msg_streaming')] },
    });

    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('busy');
  });

  test('resolves an explicit busy or retry status entry', () => {
    const store = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    store.setState({ session_status: { ses_1: { type: 'busy' } } });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('busy');
    store.setState({ session_status: { ses_1: { type: 'retry', attempt: 2, message: 'boom', next: 30 } } });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('retry');
  });

  test('resolves idle when the trailing assistant message has completed', () => {
    const store = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    store.setState({ message: { ses_1: [assistantMessage('msg_done', 5)] } });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('idle');
  });

  test('holds an idle parent until its background subagents finish', () => {
    const store = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    store.setState({
      session: [session('ses_child', 'ses_1'), session('ses_grandchild', 'ses_child')],
      session_status: { ses_child: { type: 'busy' }, ses_grandchild: { type: 'busy' } },
    });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('busy');
    store.setState({ session_status: {} });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('idle');
  });

  test('resolves an explicit idle entry and unknown sessions as idle', () => {
    const store = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    store.setState({ session_status: { ses_1: { type: 'idle' } } });
    expect(resolveQueuedSessionStatusType('ses_1', DIRECTORY)).toBe('idle');
    expect(resolveQueuedSessionStatusType('ses_unknown', DIRECTORY)).toBe('idle');
  });
});

describe('buildQueuedAutoSendPayload', () => {
  beforeEach(() => {
    visibleAgents = [];
    sendMessageCalls.length = 0;
  });

  test('returns only the first queued message for auto-send', () => {
    const queue: QueuedMessage[] = [
      {
        id: 'queued-1',
        messageId: null,
        content: 'first queued message',
        createdAt: 1,
        status: 'queued',
      },
      {
        id: 'queued-2',
        messageId: null,
        content: 'second queued message',
        createdAt: 2,
        status: 'queued',
      },
    ];

    const payload = buildQueuedAutoSendPayload(queue);

    expect(payload).not.toBeNull();
    expect(payload?.queuedMessageId).toBe('queued-1');
    expect(payload?.primaryText).toBe('first queued message');
    expect(payload?.primaryAttachments).toEqual([]);
  });

  test('delivers the captured mention and context instead of re-parsing the content', () => {
    const metadata = { openchamberContext: { kind: 'repository-issue' as const, number: 3, title: 'Bug', url: 'https://x/issues/3' } };
    const queue: QueuedMessage[] = [
      {
        id: 'queued-mention',
        messageId: null,
        content: 'please take this',
        createdAt: 1,
        status: 'queued',
        agentMentionName: 'Builder',
        additionalParts: [
          { text: 'issue body', synthetic: true, metadata },
          { text: 'use the skill', synthetic: true },
        ],
      },
    ];

    const payload = buildQueuedAutoSendPayload(queue);

    expect(payload).not.toBeNull();
    expect(payload?.agentMentionName).toBe('Builder');
    expect(payload?.primaryText).toBe('please take this');
    expect(payload?.additionalParts).toEqual([
      { text: 'issue body', synthetic: true, metadata },
      { text: 'use the skill', synthetic: true },
    ]);
  });

  test('preserves attachment-only queued messages as sendable payloads', () => {
    const queue: QueuedMessage[] = [
      {
        id: 'queued-attachments',
        messageId: null,
        content: '',
        createdAt: 1,
        status: 'queued',
        attachments: [
          {
            id: 'file-1',
            filename: 'notes.txt',
            mimeType: 'text/plain',
            size: 5,
            source: 'local',
            file: new File(['hello'], 'notes.txt', { type: 'text/plain' }),
            dataUrl: 'data:text/plain;base64,aGVsbG8=',
          },
        ],
      },
      {
        id: 'queued-2',
        messageId: null,
        content: 'later queued message',
        createdAt: 2,
        status: 'queued',
      },
    ];

    const payload = buildQueuedAutoSendPayload(queue);

    expect(payload).not.toBeNull();
    expect(payload?.queuedMessageId).toBe('queued-attachments');
    expect(payload?.primaryText).toBe('');
    expect(payload?.primaryAttachments).toHaveLength(1);
    expect(payload?.primaryAttachments[0]?.filename).toBe('notes.txt');
  });

  test('retains raw queued content and attachments for history submissions', async () => {
    const attachment = {
      id: 'file-1',
      filename: 'notes.txt',
      mimeType: 'text/plain',
      size: 5,
      source: 'local' as const,
      file: new File(['hello'], 'notes.txt', { type: 'text/plain' }),
      dataUrl: 'data:text/plain;base64,aGVsbG8=',
    };

    const payload = buildQueuedAutoSendPayload([
      {
        id: 'queued-raw',
        messageId: 'msg_queued',
        content: '/plan feature from raw queue',
        createdAt: 1,
        status: 'queued',
        attachments: [attachment],
      },
    ]);

    expect(payload).not.toBeNull();
    expect(payload?.historySubmissions).toEqual([
      {
        text: '/plan feature from raw queue',
        attachmentKeys: ['local|notes.txt|text/plain|5|data'],
        restorableAttachments: [],
      },
    ]);

    await sendQueuedAutoSendPayload({
      runtimeKey: 'runtime-original',
      sessionId: 'session-original',
      directory: '/repo',
    }, {
      ...payload!,
      primaryText: 'sanitized transport text',
    }, {
      providerID: 'provider-1',
      modelID: 'model-1',
      agent: 'agent-1',
      variant: 'variant-1',
      subagentModel: null,
    }, { runtimeKey: 'runtime-original', generation: 4 }, 'auto');

    expect(sendMessageCalls[0]?.[0]).toBe('sanitized transport text');
    expect(sendMessageCalls[0]?.[9]).toEqual({
      messageId: 'msg_queued',
      expectedRuntime: { runtimeKey: 'runtime-original', generation: 4 },
      preserveModelSelection: true,
      subagentModel: null,
      interruptAntigravity: false,
      expectedNativeSource: undefined,
      queuedGoal: null,
      target: {
        runtimeKey: 'runtime-original',
        sessionId: 'session-original',
        directory: '/repo',
      },
        historySubmissions: [
          {
            text: '/plan feature from raw queue',
            attachmentKeys: ['local|notes.txt|text/plain|5|data'],
            restorableAttachments: [],
          },
        ],
    });
  });

  test('auto-send hands the queued skills to the send, which attaches the ones OpenCode knows', async () => {
    const payload = buildQueuedAutoSendPayload([
      { id: 'queued-skill', content: 'go $setup', text: 'go $setup', skills: ['setup'], createdAt: 1 },
    ]);
    await sendQueuedAutoSendPayload({ runtimeKey: 'runtime-original', sessionId: 'session-original', directory: '/repo' }, payload!, {
      providerID: 'provider-1',
      modelID: 'model-1',
    }, { runtimeKey: 'runtime-original', generation: 1 }, 'auto');

    const { skills } = sendSkillsSchema.parse(sendMessageCalls.at(-1)?.[9]);
    expect(skills.names).toEqual(['setup']);
    expect(skills.instructionFor(['setup'])).toContain('$setup');
  });

  test('auto-send targets the queued session explicitly', async () => {
    const payload = buildQueuedAutoSendPayload([
      {
        id: 'queued-1',
        messageId: 'msg_final',
        content: 'queued message',
        createdAt: 1,
        status: 'queued',
      },
    ]);

    expect(payload).not.toBeNull();
    await sendQueuedAutoSendPayload({
      runtimeKey: 'runtime-original',
      sessionId: 'session-original',
      directory: '/repo',
    }, payload!, {
      providerID: 'provider-1',
      modelID: 'model-1',
      agent: 'agent-1',
      variant: 'variant-1',
    }, { runtimeKey: 'runtime-original', generation: 8 }, 'auto');

    expect(sendMessageCalls.length).toBe(1);
    expect(sendMessageCalls[0]).toEqual([
      'queued message',
      'provider-1',
      'model-1',
      'agent-1',
      [],
      undefined,
      undefined,
      'variant-1',
      'normal',
      {
        messageId: 'msg_final',
        expectedRuntime: { runtimeKey: 'runtime-original', generation: 8 },
        preserveModelSelection: true, interruptAntigravity: false,
        queuedGoal: null, subagentModel: undefined, expectedNativeSource: undefined,
        target: {
          runtimeKey: 'runtime-original',
          sessionId: 'session-original',
          directory: '/repo',
        },
        historySubmissions: [
          {
            text: 'queued message',
            attachmentKeys: [],
            restorableAttachments: [],
          },
        ],
      },
    ]);
  });
});
// VS Code has no host queue: every editor panel runs the lane store's local fallback over the storage
// the panels share, hears the other panels' writes as storage events, and sends a row only under the
// claim it takes in that storage under a Web Lock (`packages/ui/src/stores/DOCUMENTATION.md`).
const realQueueModule = await import('../stores/messageQueueStore');
const realQueueStore = realQueueModule.useMessageQueueStore;
type PanelStore = ReturnType<typeof createMessageQueueStore>;

/** One storage for every panel; a write reaches the other panels as a storage event, as in browsers. */
const createPanelStorage = () => {
  const values = new Map<string, string>();
  const listeners = new Map<string, (key: string, newValue: string | null) => void>();
  let failWrites = false;
  let muted: string | null = null;
  const notify = (writer: string, key: string, newValue: string | null) => {
    for (const [panel, listener] of listeners) {
      if (panel !== writer && panel !== muted) listener(key, newValue);
    }
  };
  return {
    read: (key: string) => values.get(key) ?? null,
    clear: () => values.clear(),
    failWrites: (fail: boolean) => { failWrites = fail; },
    /** The panel misses the other panels' writes, so it keeps whatever copy it holds. */
    mute: (panel: string | null) => { muted = panel; },
    subscribe: (panel: string) => (listener: (key: string, newValue: string | null) => void) => {
      listeners.set(panel, listener);
      return () => { listeners.delete(panel); };
    },
    view: (panel: string): Storage => ({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        if (failWrites) throw new Error('quota exceeded');
        values.set(key, value);
        notify(panel, key, value);
      },
      removeItem: (key) => {
        values.delete(key);
        notify(panel, key, null);
      },
      clear: () => values.clear(),
      key: (index) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    }),
  };
};

describe('auto-send in VS Code editor panels, which share one stored queue', () => {
  const DIRECTORY = '/repo';
  const SESSION = 'ses_queued';
  const sendConfig = { providerID: 'provider-1', modelID: 'model-1' };
  const unsupportedQueue: FollowUpQueueAPI = { supported: false, load: async () => null, mutate: async () => null };
  const failFirstSend = () => {
    let call = 0;
    sendMessageResult = (leave) => (call++ === 0 ? Promise.reject(new Error('offline')) : leave());
  };
  // The request left and its acknowledgement never came back.
  const lostAcknowledgement: SendResult = (leave) => leave().then(() => Promise.reject(new TypeError('Failed to fetch')));
  // The request left and OpenCode answered 200 with a body the SDK cannot read.
  const malformedAcknowledgement: SendResult = (leave) => leave().then(async () => {
    const sdk = OpenCode.make({ baseUrl: 'https://local.test', fetch: async () => new Response('{', { status: 200, headers: { 'content-type': 'application/json' } }) });
    try {
      await sdk.session.get({ sessionID: SESSION });
    } catch (failure) {
      throw normalizeOpencodeError('session.prompt', failure);
    }
    throw new Error('expected a malformed response');
  });
  const refused: SendResult = (leave) => leave().then(() => Promise.reject(Object.assign(new Error('Bad Request'), { status: 400 })));
  const retryAfterBackoff = async () => {
    await act(async () => { jest.advanceTimersByTime(2_000); });
    await settle();
  };
  const messageIdOf = (call: unknown[]) => z.object({ messageId: z.string() }).parse(call[9]).messageId;
  const sent = () => sendMessageCalls.map((call) => ({ text: call[0], message: messageIdOf(call) }));
  const deferred = () => {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve: () => resolve() };
  };

  let shared = createPanelStorage();
  let lockTail: Promise<unknown> = Promise.resolve();
  // One holder at a time, in request order, as Web Locks grant a name.
  const runWithLocalLock = <T,>(_key: string, task: () => Promise<T> | T): Promise<T> => {
    const result = lockTail.then(task, task);
    lockTail = result.then(() => undefined, () => undefined);
    return result;
  };
  const createPanel = (name: string): PanelStore => createMessageQueueStore({
    serverOwnsQueue: () => false,
    getAPI: () => unsupportedQueue,
    storage: shared.view(name),
    verifyStorageWrite: (key, value) => shared.read(key) === value,
    now: () => Date.now(),
    runWithLocalLock,
    hasCrossContextLocalLock: () => true,
    subscribeStorage: shared.subscribe(name),
    scheduleRetry: () => () => {},
  });
  // The panel whose auto-send runs here, and another editor panel over the same storage.
  let panel: PanelStore;
  let otherPanel: PanelStore;
  const resetPanels = () => {
    shared = createPanelStorage();
    lockTail = Promise.resolve();
    panel = createPanel('this');
    otherPanel = createPanel('other');
    mock.module('@/stores/messageQueueStore', () => ({ ...realQueueModule, useMessageQueueStore: panel }));
  };

  let globals: Map<string, PropertyDescriptor | undefined>;
  let runtime: SyncRuntime;
  let root: Root;

  const AutoSend = () => {
    useQueuedMessageAutoSend(true);
    return null;
  };
  const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
  const mountAutoSend = async (panels = 1) => {
    const element = React.createElement(SyncRuntimeContext.Provider, { value: runtime }, ...Array.from({ length: panels }, (_, index) => React.createElement(AutoSend, { key: index })));
    await act(async () => root.render(element));
    await settle();
  };
  const finishTurn = async () => {
    const store = runtime.childStores.ensureChild(DIRECTORY, { bootstrap: false });
    await act(async () => store.setState({ session_status: { [SESSION]: { type: 'busy' } } }));
    await act(async () => store.setState({ session_status: { [SESSION]: { type: 'idle' } } }));
    await settle();
  };
  const busySession = () => act(async () => runtime.childStores.ensureChild(DIRECTORY, { bootstrap: false }).setState({ session_status: { [SESSION]: { type: 'busy' } } }));
  const target = () => createMessageQueueTarget(SESSION, DIRECTORY)!;
  // The composer queues an OpenCode follow-up as `queued`; a `staged` row waits for the user.
  const queue = async (content: string) => {
    const queued = await panel.getState().addToQueue(target(), { content, sendConfig, status: 'queued' });
    return queued.id;
  };
  const listed = () => panel.getState().getQueueForTarget(target()).map(({ content }) => content);
  // What another panel's send does with a row it delivers.
  const deliverElsewhere = async (id: string, mode: 'auto' | 'manual' = 'auto') => {
    const claim = await otherPanel.getState().claim(target(), id, mode);
    if (!claim) throw new Error('expected the other panel to claim the row');
    await otherPanel.getState().complete(target(), id, claim.claimId, claim.context);
  };
  // Waits for every queued lock holder, so a fire-and-forget write has landed.
  const drainLocks = async () => {
    await settle();
    await runWithLocalLock('drain', () => undefined);
    await settle();
  };

  beforeEach(() => {
    const dom = new Window({ url: 'https://local.test/' });
    Object.assign(dom, { __VSCODE_CONFIG__: { workspaceFolder: DIRECTORY, workspaceFolders: [DIRECTORY] } });
    globals = new Map();
    for (const [name, value] of Object.entries({ window: dom, document: dom.document, navigator: dom.navigator, IS_REACT_ACT_ENVIRONMENT: true })) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    sendMessageCalls.length = 0;
    sendMessageResult = leaveThenResolve;
    resetPanels();
    const childStores = new ChildStoreManager();
    childStores.ensureChild(DIRECTORY, { bootstrap: false }).setState({ status: 'complete', session_status: {}, message: {} });
    // SAFETY: auto-send reads only directory state through the sync refs and never calls the SDK.
    setSyncRefs({} as never, childStores, DIRECTORY);
    const runtimeKey = 'queued-auto-send-test';
    runtime = {
      childStores,
      runtimeKey,
      sdk: OpenCode.make({ baseUrl: 'https://local.test', fetch: async () => { throw new Error('not used'); } }),
      messageLoader: new SessionMessageLoader(childStores, {
        sdk: { getSessionMessages: async () => { throw new Error('not used'); } },
        runtimeKey,
      }),
      currentDirectory: { get: () => DIRECTORY, subscribe: () => () => {} },
    };
    useDirectoryStore.setState({ currentDirectory: DIRECTORY });
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    setSystemTime();
    await act(async () => root.unmount());
    runtime.messageLoader.dispose();
    runtime.childStores.disposeAll();
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  afterAll(() => {
    mock.module('@/stores/messageQueueStore', () => ({ ...realQueueModule, useMessageQueueStore: realQueueStore }));
  });

  test('sends a message this panel just queued once and takes it out of the queue', async () => {
    await queue('follow-up');

    await mountAutoSend();

    expect(sent().map(({ text }) => text)).toEqual(['follow-up']);
    expect(listed()).toEqual([]);
    // Another panel, or this one after a reload, finds nothing left to send.
    otherPanel.getState().watchSession(target());
    await otherPanel.getState().initialize();
    expect(otherPanel.getState().getQueueForTarget(target())).toEqual([]);
  });

  test('waits for authoritative idle, then claims and delivers a captured queued compaction end to end', async () => {
    const store = runtime.childStores.ensureChild(DIRECTORY, { bootstrap: false });
    const session: Session = {
      id: SESSION,
      projectID: 'project',
      directory: DIRECTORY,
      title: 'Queued compaction fixture',
      model: { providerID: 'provider', id: 'model-a', variant: 'low' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1, updated: 1 },
    };
    await act(async () => store.setState({
      session: [session],
      session_status: { [SESSION]: { type: 'busy' } },
    }));
    useSelectionStore.getState().pickSessionModel(SESSION, 'provider', 'model-c');
    const target = createMessageQueueTarget(SESSION, DIRECTORY)!;
    await useMessageQueueStore.getState().addToQueue(target, {
      action: 'compact',
      actionSelection: 'captured',
      content: '/compact',
      text: '',
      sendConfig: { providerID: 'provider', modelID: 'model-b', variant: 'high' },
    });
    const [queued] = useMessageQueueStore.getState().getQueueForTarget(target);
    if (!queued?.actionId) throw new Error('queued compaction action id missing');
    const switched: unknown[][] = [];
    const compacted: unknown[][] = [];
    const getSession = spyOn(opencodeClient, 'getSession').mockResolvedValue(session);
    const switchModel = spyOn(opencodeClient, 'switchSessionModel').mockImplementation(async (...args) => { switched.push(args); });
    const compact = spyOn(opencodeClient, 'compactSession').mockImplementation(async (...args) => { compacted.push(args); });
    try {
      await mountAutoSend();
      expect(switched).toEqual([]);
      expect(compacted).toEqual([]);
      expect(useMessageQueueStore.getState().getQueueForTarget(target).map(({ id }) => id)).toEqual([queued.id]);

      await act(async () => store.setState({ session_status: { [SESSION]: { type: 'idle' } } }));
      await settle();

      expect(switched).toEqual([[SESSION, { providerID: 'provider', id: 'model-b', variant: 'high' }, DIRECTORY]]);
      expect(compacted).toEqual([[SESSION, DIRECTORY, { id: queued.actionId, delivery: 'queue' }]]);
      expect(useMessageQueueStore.getState().getQueueForTarget(target)).toEqual([]);
      expect(await useMessageQueueStore.getState().claim(target, queued.id, 'auto')).toBeNull();
    } finally {
      getSession.mockRestore();
      switchModel.mockRestore();
      compact.mockRestore();
      useSelectionStore.getState().clearSessionSelections(SESSION);
    }
  });

  const queuedSession: Session = {
    id: SESSION, projectID: 'project', directory: DIRECTORY, title: 'Queued compaction fixture',
    model: { providerID: 'provider', id: 'model-a', variant: 'low' }, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 },
  };
  const queueCompaction = async () => {
    const target = createMessageQueueTarget(SESSION, DIRECTORY)!;
    await useMessageQueueStore.getState().addToQueue(target, {
      action: 'compact', actionSelection: 'captured', content: '/compact', text: '',
      sendConfig: { providerID: 'provider', modelID: 'model-a', variant: 'high' },
    });
    return target;
  };
  // OpenCode as it treats a compaction id: pending repeats are answered, a repeat after it ran is refused with 409.
  const fakeCompactions = () => {
    const pending = new Set<string>();
    const recorded = new Set<string>();
    const switched: unknown[] = [];
    const state = { posts: 0, runs: 0, switched, loseResponse: false, lookupFails: false, pending };
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    const record = (id: string) => ({ id, sessionID: SESSION, type: 'compaction', time: { created: 1 } });
    const sdk = OpenCode.make({
      baseUrl: 'https://local.test',
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (pathname.endsWith('/model')) {
          state.switched.push(await request.json());
          return new Response(null, { status: 204 });
        }
        if (pathname.endsWith('/compact')) {
          const { id } = z.object({ id: z.string() }).parse(await request.json());
          state.posts += 1;
          if (recorded.has(id)) return json({ _tag: 'ConflictError', message: 'conflict', resource: id }, 409);
          state.runs += 1;
          recorded.add(id);
          if (state.loseResponse) throw new TypeError('Failed to fetch');
          return json({ data: { ...record(id), payload: {}, delivery: 'queue' } });
        }
        if (state.lookupFails) return json({ _tag: 'UnknownError', message: 'unavailable' }, 500);
        if (pathname.endsWith('/inbox')) return json({ data: [...pending].map((id) => ({ ...record(id), payload: {}, delivery: 'queue' })) });
        const id = pathname.split('/').at(-1) ?? '';
        if (pathname.includes('/message/') && recorded.has(id)) return json({ data: { ...record(id), status: 'completed', reason: 'manual', summary: 'done', recent: '' } });
        return json({ _tag: 'MessageNotFoundError', sessionID: SESSION, messageID: id, message: 'missing' }, 404);
      },
    });
    const spies = [
      spyOn(opencodeClient, 'getSession').mockResolvedValue(queuedSession),
      spyOn(opencodeClient, 'getScopedSdkClient').mockReturnValue(sdk),
    ];
    return { state, restore: () => spies.forEach((spy) => spy.mockRestore()) };
  };

  test('a compaction that ran while its response was lost is not repeated, and the next message goes', async () => {
    const { state, restore } = fakeCompactions();
    jest.useFakeTimers();
    try {
      state.loseResponse = true;
      state.lookupFails = true;
      const target = await queueCompaction();
      queue('next follow-up');

      await mountAutoSend();
      expect(sent()).toEqual([]);
      await retryAfterBackoff();
      // OpenCode cannot say what happened: nothing is posted again and the next message is not held.
      expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
      expect(useMessageQueueStore.getState().getQueueForTarget(target)).toHaveLength(1);

      state.lookupFails = false;
      await finishTurn();
      expect(useMessageQueueStore.getState().getQueueForTarget(target)).toEqual([]);
      expect(state).toMatchObject({ posts: 1, runs: 1, switched: [{ model: { id: 'model-a', variant: 'high' } }] });
    } finally {
      jest.useRealTimers();
      restore();
    }
  });

  for (const where of ['recorded', 'pending'] as const) {
    test(`a panel that closed after its compaction left settles the ${where} compaction without posting or switching the model`, async () => {
      const { state, restore } = fakeCompactions();
      try {
        const target = await queueCompaction();
        queue('next follow-up');
        const [row] = useMessageQueueStore.getState().getQueueForTarget(target);
        if (!row?.actionId) throw new Error('queued compaction action id missing');
        if (where === 'pending') state.pending.add(row.actionId);
        else await opencodeClient.compactSession(SESSION, DIRECTORY, { id: row.actionId, delivery: 'queue' });
        const posts = state.posts;
        window.localStorage.setItem('openchamber.queuedDeliveries.v1', JSON.stringify({
          floor: 0,
          live: { [row.id]: { state: 'dispatched', since: Date.now(), at: Date.now(), key: 'closedpanelkey1', route: { kind: 'prompt' } } },
          settled: [],
        }));

        await mountAutoSend();

        expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
        expect(useMessageQueueStore.getState().getQueueForTarget(target)).toEqual([]);
        expect(state.posts).toBe(posts);
        expect(state.switched).toEqual([]);
      } finally {
        restore();
      }
    });
  }

  test('a compaction queued at High runs at High and leaves a later unsent Low pick for the next send', async () => {
    const { state, restore } = fakeCompactions();
    const store = runtime.childStores.ensureChild(DIRECTORY, { bootstrap: false });
    const selection = useSelectionStore.getState();
    try {
      await act(async () => store.setState({ session: [queuedSession], session_status: { [SESSION]: { type: 'busy' } } }));
      await queueCompaction();
      selection.pickSessionModel(SESSION, 'provider', 'model-a');
      selection.saveAgentModelVariantForSession(SESSION, 'build', 'provider', 'model-a', 'low');
      const pick = selection.getSessionModelPick(SESSION);
      expect(pick).not.toBeNull();

      await mountAutoSend();
      await act(async () => store.setState({ session_status: { [SESSION]: { type: 'idle' } } }));
      await settle();

      expect(state).toMatchObject({ runs: 1, switched: [{ model: { providerID: 'provider', id: 'model-a', variant: 'high' } }] });
      expect(selection.getSessionModelPick(SESSION)).toEqual(pick);
      expect(selection.getAgentModelVariantForSession(SESSION, 'build', 'provider', 'model-a')).toBe('low');
    } finally {
      selection.clearSessionSelections(SESSION);
      restore();
    }
  });

  test('does not send a message another panel already delivered, and stops listing it', async () => {
    const id = await queue('follow-up');
    await deliverElsewhere(id);

    await mountAutoSend();

    expect(sendMessageCalls).toEqual([]);
    expect(listed()).toEqual([]);
  });

  test('a panel whose catalog lookup fails still drops a slash message another panel delivered', async () => {
    const listCommands = spyOn(opencodeClient, 'listCommands').mockRejectedValue(new Error('offline'));
    try {
      const id = await queue('/deploy now');
      await deliverElsewhere(id);

      await mountAutoSend();

      expect(sendMessageCalls).toEqual([]);
      expect(listed()).toEqual([]);
    } finally {
      listCommands.mockRestore();
    }
  });

  test('sends the next message after dropping one another panel took out', async () => {
    const id = await queue('removed in the other panel');
    await queue('next follow-up');
    await deliverElsewhere(id);

    await mountAutoSend();

    expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
  });

  test('two panels that start before either send settles send a message once, and the next follows under a new id', async () => {
    for (const panelFirst of [true, false]) {
      await act(async () => root.render(null));
      sendMessageCalls.length = 0;
      resetPanels();
      const pending = deferred();
      let call = 0;
      sendMessageResult = (leave) => leave().then(() => (panelFirst && call++ === 0 ? pending.promise : undefined));
      const id = await queue('follow-up');
      await queue('next follow-up');

      const claimElsewhere = () => otherPanel.getState().claim(target(), id, 'auto');
      let first: string;
      if (panelFirst) {
        await mountAutoSend();
        // This panel's claim holds while its send is under way.
        expect(await claimElsewhere()).toBeNull();
        expect(sent().map(({ text }) => text)).toEqual(['follow-up']);
        first = sent()[0]!.message;
        // The turn takes time, so the next message gets its id at a later millisecond.
        setSystemTime(Date.now() + 5);
        pending.resolve();
        await settle();
      } else {
        const other = await claimElsewhere();
        if (!other) throw new Error('expected the other panel to claim it');
        setSystemTime(Date.now() + 5);
        await mountAutoSend();
        first = other.item.messageId;
        await otherPanel.getState().complete(target(), id, other.claimId, other.context);
      }
      await finishTurn();
      await settle();
      setSystemTime();

      expect(sent().filter(({ text }) => text === 'follow-up')).toHaveLength(panelFirst ? 1 : 0);
      const next = sent().filter(({ text }) => text === 'next follow-up');
      expect(next).toHaveLength(1);
      expect(next[0]!.message > first).toBe(true);
      expect(listed()).toEqual([]);
    }
  });

  test('a send that hangs in another panel is not sent again while that panel holds its claim, and the rows after it go', async () => {
    const id = await queue('follow-up');
    await queue('next follow-up');
    const hanging = await otherPanel.getState().claim(target(), id, 'auto');
    if (!hanging) throw new Error('expected a claim');

    await mountAutoSend();
    await finishTurn();

    expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
    expect(listed()).toEqual(['follow-up']);
  });

  test('a failed send is held for the user, whose Send retries it under the same id; a slash message too', async () => {
    for (const content of ['follow-up', '/deploy to staging']) {
      await act(async () => root.render(null));
      sendMessageCalls.length = 0;
      resetPanels();
      jest.useFakeTimers();
      try {
        failFirstSend();
        const id = await queue(content);

        await mountAutoSend();
        await retryAfterBackoff();
        // No panel sends it again on its own: the row waits as staged.
        expect(sent()).toHaveLength(1);
        expect(panel.getState().getQueueForTarget(target()).map(({ status }) => status)).toEqual(['staged']);

        await act(async () => { await sendClaimedFollowUp(target(), id, 'manual'); });
        const [failed, retried] = sent();
        expect(retried).toEqual(failed);
        expect(listed()).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    }
  });

  test('a message removed while another panel holds the queue lock is not sent once the lock frees, and the next one is', async () => {
    const id = await queue('removed while waiting');
    await queue('next follow-up');
    let release = () => {};
    const held = runWithLocalLock('held elsewhere', () => new Promise<void>((done) => { release = done; }));
    panel.getState().removeFromQueue(target(), id);

    await mountAutoSend();
    release();
    await held;
    await drainLocks();
    // The claim that waited behind the removal finds the row gone; the next row goes at the next idle.
    await finishTurn();

    expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
  });

  test('a message whose request never left, or that OpenCode refused, is held for the user by every panel; a command too', async () => {
    for (const content of ['follow-up', '/review the diff']) {
      for (const firstAttempt of [(): Promise<void> => Promise.reject(new TypeError('Failed to fetch')), refused]) {
        await act(async () => root.render(null));
        sendMessageCalls.length = 0;
        resetPanels();
        jest.useFakeTimers();
        try {
          let call = 0;
          sendMessageResult = (leave) => (call++ === 0 ? firstAttempt(leave) : leave());
          await queue(content);

          await mountAutoSend(2);
          await retryAfterBackoff();

          expect(sent().map(({ text }) => text)).toEqual([content]);
          expect(listed()).toEqual([content]);
        } finally {
          jest.useRealTimers();
        }
      }
    }
  });

  test('a message whose acknowledgement was lost or unreadable is not sent again on its own by any panel, and the rows after it go', async () => {
    for (const [content, firstAttempt] of [['follow-up', lostAcknowledgement], ['/review the diff', lostAcknowledgement], ['follow-up', malformedAcknowledgement]] as const) {
      await act(async () => root.render(null));
      sendMessageCalls.length = 0;
      resetPanels();
      jest.useFakeTimers();
      try {
        let call = 0;
        sendMessageResult = (leave) => (call++ === 0 ? firstAttempt(leave) : leave());
        await queue(content);
        await queue('next follow-up');

        await mountAutoSend(2);
        await retryAfterBackoff();
        await act(async () => { jest.advanceTimersByTime(120_000); });
        await settle();

        expect(sent().map(({ text }) => text)).toEqual([content, 'next follow-up']);
        expect(listed()).toEqual([content]);
      } finally {
        jest.useRealTimers();
      }
    }
  });

  test('a claim that cannot be saved starts no send and keeps the message queued', async () => {
    await queue('follow-up');
    shared.failWrites(true);
    try {
      await mountAutoSend();
    } finally {
      shared.failWrites(false);
    }

    expect(sendMessageCalls).toEqual([]);
    expect(listed()).toEqual(['follow-up']);
  });

  test('a row never attempted is still sent, also when the stored queue lost it', async () => {
    for (const storedQueueLost of [false, true]) {
      await act(async () => root.render(null));
      sendMessageCalls.length = 0;
      resetPanels();
      await busySession();
      await queue('waited a long time');
      await mountAutoSend(2);
      if (storedQueueLost) shared.clear();

      await finishTurn();

      expect(sent().map(({ text }) => text)).toEqual(['waited a long time']);
      expect(listed()).toEqual([]);
    }
  });

  test('a panel holding a copy of a row another panel delivered or removed does not send it', async () => {
    for (const settleRow of [
      (id: string) => deliverElsewhere(id),
      async (id: string) => {
        otherPanel.getState().removeFromQueue(target(), id);
        await drainLocks();
      },
    ]) {
      await act(async () => root.render(null));
      sendMessageCalls.length = 0;
      resetPanels();
      await busySession();
      const id = await queue('settled elsewhere');
      await queue('next follow-up');
      await mountAutoSend(2);
      shared.mute('this');
      await settleRow(id);
      shared.mute(null);

      // The claim on the stale copy finds the row gone and drops it; the next row goes at the next idle.
      await finishTurn();
      await finishTurn();

      expect(sent().map(({ text }) => text)).toEqual(['next follow-up']);
    }
  });

  test('a row another panel claimed for its Send and closed before sending is sent once its claim runs out, under the id that claim gave it', async () => {
    jest.useFakeTimers();
    try {
      const id = await queue('taken elsewhere');
      const claim = await otherPanel.getState().claim(target(), id, 'manual');
      if (!claim) throw new Error('expected a claim');

      await mountAutoSend();
      expect(sendMessageCalls).toEqual([]);

      await act(async () => { jest.advanceTimersByTime(FOLLOW_UP_QUEUE_CLAIM_TTL_MS + 1); });
      await finishTurn();

      expect(sent()).toEqual([{ text: 'taken elsewhere', message: claim.item.messageId }]);
      expect(listed()).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a command whose acknowledgement was lost in another panel stays held here', async () => {
    const id = await queue('/review the diff');
    // What the other panel's failed send leaves behind: its claim released as staged.
    const claim = await otherPanel.getState().claim(target(), id, 'auto');
    if (!claim) throw new Error('expected a claim');
    await otherPanel.getState().release(target(), id, claim.claimId, 'staged', claim.context);

    await mountAutoSend();
    await finishTurn();

    expect(sendMessageCalls).toEqual([]);
    expect(listed()).toEqual(['/review the diff']);
  });

  test('a panel drops a row another panel sent by hand', async () => {
    const id = await queue('sent by hand elsewhere');
    await queue('next');
    await deliverElsewhere(id, 'manual');

    await mountAutoSend();

    expect(sent().map(({ text }) => text)).toEqual(['next']);
  });
});

describe('sendClaimedFollowUp during a running native relay', () => {
  const RELAY_SESSION = 'ncv_99999999-9999-4999-8999-999999999999';
  const DIRECTORY = '/tmp/relay-auto-send';

  test('releases auto claims and refuses manual sends while a relay is running', async () => {
    const { sendClaimedFollowUp } = await import('./useQueuedMessageAutoSend');
    const { getRegisteredRuntimeAPIs, registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
    const { NativeAgentsRequestError } = await import('@/lib/native-agents/errors');
    const { createTestNativeAgentsAPI, createTestRuntimeAPIs } = await import('@/lib/native-agents/test-utils/runtime');
    const previousAPIs = getRegisteredRuntimeAPIs();
    const target = createMessageQueueTarget(RELAY_SESSION, DIRECTORY)!;
    const beforeSendCount = sendMessageCalls.length;
    registerRuntimeAPIs(createTestRuntimeAPIs(createTestNativeAgentsAPI({
      getSession: async (id: string, directory: string) => ({
        id,
        projectID: 'proj',
        directory,
        title: 'Relay',
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1, updated: 1 },
        metadata: {
          openchamber: {
            native: {
              kind: 'unified',
              backend: 'antigravity',
              revision: 1,
              recordRevision: 1,
              historyRevision: 0,
              sourceSessionID: 'nag_source',
              switchReady: true,
              preparing: false,
              relay: {
                runId: '33333333-3333-4333-8333-333333333333',
                status: 'proposing',
                round: 1,
                step: 1,
                activeIndex: 0,
                participants: [
                  { model: { providerID: 'antigravity-native', modelID: 'gemini-4-neon' } },
                  { model: { providerID: 'codex-native', modelID: 'gpt-6.3-astra' } },
                ],
                consecutiveAgrees: 0,
                updatedAt: 1,
                revision: 1,
              },
            },
          },
        },
      }),
    })));
    try {
      await useMessageQueueStore.getState().addToQueue(target, {
        content: 'wait for relay',
        status: 'queued',
        sendConfig: { providerID: 'antigravity-native', modelID: 'gemini-4-neon' },
      });
      const [row] = useMessageQueueStore.getState().getQueueForTarget(target);
      if (!row) throw new Error('expected queued row');

      expect(await sendClaimedFollowUp(target, row.id, 'auto')).toBe(false);
      expect(sendMessageCalls.length).toBe(beforeSendCount);
      expect(useMessageQueueStore.getState().getQueueForTarget(target)[0]?.status).toBe('queued');

      let manualError: unknown;
      try {
        await sendClaimedFollowUp(target, row.id, 'manual');
      } catch (error) {
        manualError = error;
      }
      expect(manualError).toBeInstanceOf(NativeAgentsRequestError);
      expect(manualError instanceof NativeAgentsRequestError ? manualError.code : null).toBe('NATIVE_RELAY_BUSY');
      expect(sendMessageCalls.length).toBe(beforeSendCount);
      expect(useMessageQueueStore.getState().getQueueForTarget(target)[0]?.status).toBe('queued');
    } finally {
      useMessageQueueStore.getState().clearQueue(target);
      registerRuntimeAPIs(previousAPIs);
    }
  });
});
