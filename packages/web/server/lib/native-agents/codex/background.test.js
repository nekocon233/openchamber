import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNativeEventPublisher } from '../publisher.js';
import { createQuestionRegistry } from '../questions.js';
import { createCodexLiveThreads } from './live.js';

const DIRECTORY = '/work/project';
const THREAD_ID = '01a0d2a6-b55b-7162-a837-c62053537e00';
const SESSION_ID = `ncx_${THREAD_ID}`;
const TURN_ID = '01a0d2a6-b5a1-7672-908a-eedff3ad5fa9';
const MESSAGE_ID = 'ncx_u_5b0e1c52-2f1f-4c3a-9d8e-0a7b6c5d4e3f';
const CONFIG = { model: 'gpt-5.5', effort: 'low', serviceTier: 'default', mode: 'default' };
const SEND = { modelID: 'gpt-5.5', variant: 'low', agent: 'build' };

const createHarness = ({
  wakeupEnabled = () => true,
  initialTerminals = [],
  listError = null,
  terminateError = null,
  terminateResult = { terminated: true },
  cleanError = null,
  listImpl = null,
  onWake = null,
} = {}) => {
  const events = [];
  const requests = [];
  const wakes = [];
  let terminals = [...initialTerminals];
  let failList = listError;
  let failTerminate = terminateError;
  let failClean = cleanError;
  const publisher = createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) });
  const questions = createQuestionRegistry({ publish: (directory, payload) => events.push({ directory, payload }) });
  const request = async (method, params) => {
    requests.push({ method, params });
    if (method === 'thread/resume') return {};
    if (method === 'turn/start') return { turn: { id: TURN_ID, status: 'inProgress', items: [] } };
    if (method === 'thread/backgroundTerminals/list') {
      if (listImpl) return listImpl(params);
      if (failList) throw failList;
      return { data: terminals, nextCursor: null };
    }
    if (method === 'thread/backgroundTerminals/terminate') {
      if (failTerminate) throw failTerminate;
      if (terminateResult.terminated !== false) {
        terminals = terminals.filter((item) => item.processId !== params.processId);
      }
      return terminateResult;
    }
    if (method === 'thread/backgroundTerminals/clean') {
      if (failClean) throw failClean;
      terminals = [];
      return {};
    }
    return {};
  };
  const live = createCodexLiveThreads({
    request,
    publisher,
    questions,
    readBackgroundWakeupEnabled: wakeupEnabled,
    onBackgroundWake: async (input) => {
      wakes.push(input);
      if (onWake) await onWake(input, live);
    },
  });
  const startAndFinishTurn = async ({ status = 'completed', item = null } = {}) => {
    await live.prompt({
      sessionId: SESSION_ID,
      directory: DIRECTORY,
      messageId: MESSAGE_ID,
      input: [{ type: 'text', text: 'run bg' }],
      config: CONFIG,
      send: SEND,
    });
    if (item) {
      live.handleNotification('item/started', { threadId: THREAD_ID, turnId: TURN_ID, item });
    }
    live.handleNotification('turn/completed', {
      threadId: THREAD_ID,
      turn: { id: TURN_ID, status, error: null },
    });
  };
  return {
    live,
    events,
    requests,
    wakes,
    setTerminals: (next) => { terminals = [...next]; },
    setListError: (error) => { failList = error; },
    setTerminateError: (error) => { failTerminate = error; },
    setCleanError: (error) => { failClean = error; },
    ofType: (type) => events.map((event) => event.payload).filter((payload) => payload.type === type),
    startAndFinishTurn,
  };
};

const BG_ITEM = {
  id: 'call_1',
  type: 'commandExecution',
  command: "/bin/bash -lc 'sleep 1 && echo done'",
  cwd: DIRECTORY,
  processId: '84893',
  status: 'inProgress',
};

const BG_TERMINAL = {
  itemId: 'call_1',
  processId: '84893',
  command: 'sleep 1 && echo done',
  cwd: DIRECTORY,
  osPid: null,
};

const settle = async () => {
  await vi.advanceTimersByTimeAsync(1);
};

describe('Codex background terminal tracking and wakeups', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('publishes running background terminals and wakes once with exit code and output when enabled', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();

    expect(h.live.backgroundTaskSnapshot()).toEqual({
      [SESSION_ID]: { directory: DIRECTORY, tasks: [{ id: '84893', type: 'local_bash', description: 'sleep 1 && echo done' }] },
    });
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY)).toMatchObject({
      state: 'active',
      tasks: [{ id: '84893', type: 'local_bash', status: 'running', canStop: true, outputAvailable: false }],
    });

    h.setTerminals([]);
    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'failed', exitCode: 7, aggregatedOutput: 'boom\n', durationMs: 1200 },
    });
    await vi.advanceTimersByTimeAsync(300);

    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].prompt).toContain('exitCode=7');
    expect(h.wakes[0].prompt).toContain('boom');
    expect(h.wakes[0].config).toEqual(CONFIG);
    expect(h.live.backgroundTaskSnapshot()).toEqual({});
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY)).toMatchObject({ state: 'inactive', generation: null, tasks: [] });
  });

  it('tracks terminals without waking when the setting is off', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL], wakeupEnabled: () => false });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');

    h.setTerminals([]);
    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'completed', exitCode: 0, aggregatedOutput: 'ok\n' },
    });
    await vi.advanceTimersByTimeAsync(400);

    expect(h.live.backgroundTaskSnapshot()).toEqual({});
    expect(h.ofType('session.tasks.updated').at(-1)?.properties.snapshot.state).toBe('inactive');
    expect(h.wakes).toHaveLength(0);
  });

  it('does not wake on user-stopped terminals or interrupted turns', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();

    const snapshot = h.live.sessionTasks(SESSION_ID, DIRECTORY);
    await expect(h.live.stopTask(SESSION_ID, '/other', '84893', snapshot.generation)).rejects.toMatchObject({ code: 'NATIVE_INVALID_REQUEST' });
    await expect(h.live.stopTask(SESSION_ID, DIRECTORY, '84893', 'stale')).rejects.toMatchObject({ code: 'NATIVE_TASK_GENERATION_MISMATCH' });
    expect(await h.live.stopTask(SESSION_ID, DIRECTORY, '84893', snapshot.generation)).toEqual({ accepted: true });

    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'failed', exitCode: 137 },
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(h.wakes).toHaveLength(0);
    expect(h.live.backgroundTaskSnapshot()).toEqual({});

    const aborted = createHarness({ initialTerminals: [BG_TERMINAL] });
    await aborted.startAndFinishTurn({ status: 'interrupted', item: BG_ITEM });
    await settle();
    expect(aborted.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');
    aborted.setTerminals([]);
    aborted.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'failed', exitCode: 137 },
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(aborted.wakes).toHaveLength(0);
  });

  it('suppresses wakeups on stopBackgroundTasks only after clean succeeds', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();

    h.setCleanError(new Error('clean failed'));
    await expect(h.live.stopBackgroundTasks(SESSION_ID)).rejects.toThrow('clean failed');
    h.setCleanError(null);
    expect(await h.live.stopBackgroundTasks(SESSION_ID)).toBe(true);
    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'failed', exitCode: 137 },
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(h.wakes).toHaveLength(0);
    expect(h.requests.some((entry) => entry.method === 'thread/backgroundTerminals/clean')).toBe(true);
  });

  it('keeps wakeups enabled if terminate fails and preserves state on failed list polls', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();

    const snapshot = h.live.sessionTasks(SESSION_ID, DIRECTORY);
    h.setTerminateError(new Error('terminate failed'));
    await expect(h.live.stopTask(SESSION_ID, DIRECTORY, '84893', snapshot.generation)).rejects.toThrow('terminate failed');
    h.setTerminals([]);
    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'completed', exitCode: 0, aggregatedOutput: 'done' },
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(h.wakes).toHaveLength(1);

    const flaky = createHarness({ initialTerminals: [BG_TERMINAL] });
    await flaky.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(flaky.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');
    flaky.setListError(new Error('transient'));
    await vi.advanceTimersByTimeAsync(3_050);
    expect(flaky.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');
    expect(flaky.wakes).toHaveLength(0);
    flaky.live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    expect(flaky.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('inactive');
  });

  it('ignores stale poll rejections after reset and retries an initially failed poll', async () => {
    vi.useFakeTimers();
    let rejectFirst;
    let call = 0;
    const h = createHarness({
      listImpl: () => {
        call += 1;
        if (call === 1) return new Promise((_, reject) => { rejectFirst = reject; });
        return Promise.resolve({ data: [BG_TERMINAL], nextCursor: null });
      },
    });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    h.live.resetBackgroundTerminals(SESSION_ID);
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');
    rejectFirst(new Error('stale'));
    await settle();
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');

    const retry = createHarness({ initialTerminals: [BG_TERMINAL], listError: new Error('boot failure') });
    await retry.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(retry.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('inactive');
    retry.setListError(null);
    await vi.advanceTimersByTimeAsync(3_050);
    expect(retry.live.sessionTasks(SESSION_ID, DIRECTORY).state).toBe('active');
  });

  it('skips promptWakeup while a prompt is in flight and fences backticks in output', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [BG_TERMINAL] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();

    h.setTerminals([]);
    h.live.handleNotification('item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { ...BG_ITEM, status: 'completed', exitCode: 0, aggregatedOutput: '```js\n1\n```' },
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].prompt).toContain('````\n```js\n1\n```\n````');

    const started = await h.live.promptWakeup({
      sessionId: SESSION_ID,
      directory: DIRECTORY,
      messageId: 'ncx_u_11111111-1111-4111-8111-111111111111',
      input: [{ type: 'text', text: 'wake' }],
      config: CONFIG,
      send: SEND,
    });
    expect(started).toBe(true);
    expect(await h.live.promptWakeup({
      sessionId: SESSION_ID,
      directory: DIRECTORY,
      messageId: 'ncx_u_22222222-2222-4222-8222-222222222222',
      input: [{ type: 'text', text: 'wake-2' }],
      config: CONFIG,
      send: SEND,
    })).toBe(false);
  });

  it('prunes unmatched pending turn items after two empty list snapshots', async () => {
    vi.useFakeTimers();
    const h = createHarness({ initialTerminals: [] });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(h.requests.filter((entry) => entry.method === 'thread/backgroundTerminals/list')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_050);
    expect(h.requests.filter((entry) => entry.method === 'thread/backgroundTerminals/list')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(h.requests.filter((entry) => entry.method === 'thread/backgroundTerminals/list')).toHaveLength(2);
  });

  it('batches rapid completions and falls back to disappearance detection without item/completed', async () => {
    vi.useFakeTimers();
    const h = createHarness({
      initialTerminals: [
        BG_TERMINAL,
        { itemId: 'call_2', processId: '84894', command: 'sleep 2', cwd: DIRECTORY, osPid: null },
      ],
    });
    await h.startAndFinishTurn({ item: BG_ITEM });
    await settle();
    expect(h.live.sessionTasks(SESSION_ID, DIRECTORY).tasks).toHaveLength(2);

    h.setTerminals([]);
    await vi.advanceTimersByTimeAsync(3_050);
    expect(h.live.backgroundTaskSnapshot()).toEqual({});
    await vi.advanceTimersByTimeAsync(300);
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0].prompt).toContain('2 background commands ended');
    expect(h.wakes[0].prompt).toContain('exitCode=unavailable');
  });
});
