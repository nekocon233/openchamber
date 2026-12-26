import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNativeEventPublisher } from '../publisher.js';
import { createNativeRegistry } from '../registry.js';
import { createAntigravityBackground } from './background.js';
import { assistantId } from './history-projection.js';
import { createAntigravityStore } from './store.js';

const NATIVE_ID = '11111111-2222-4333-8444-555555555555';
const SESSION_ID = `nag_${NATIVE_ID}`;

const cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const setup = ({ monitorIntervalMs = 20, wakeupQuietMs = 60, wakeupGraceMs = 120 } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-agy-bg-test-'));
  const home = path.join(root, 'home');
  const directory = path.join(root, 'project');
  const logsDir = path.join(home, 'brain', NATIVE_ID, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(directory, { recursive: true });

  const dbPath = path.join(home, 'conversation_summaries.db');
  const writeStatus = (status = 'CASCADE_RUN_STATUS_IDLE', notFullyIdle = 0) => {
    const db = new DatabaseSync(dbPath);
    db.exec(`create table if not exists conversation_summaries (
      conversation_id text primary key,
      parent_conversation_id text default '',
      title text,
      preview text,
      last_modified_time text,
      workspace_uris text,
      status text default 'CASCADE_RUN_STATUS_IDLE',
      not_fully_idle integer default 0
    )`);
    db.prepare(`insert into conversation_summaries
      (conversation_id, parent_conversation_id, title, preview, last_modified_time, workspace_uris, status, not_fully_idle)
      values (?, '', 'Test', 'Test', ?, ?, ?, ?)
      on conflict(conversation_id) do update set
        last_modified_time=excluded.last_modified_time,
        status=excluded.status,
        not_fully_idle=excluded.not_fully_idle`)
      .run(NATIVE_ID, new Date().toISOString(), JSON.stringify([pathToFileURL(directory).href]), status, notFullyIdle);
    db.close();
  };
  writeStatus();

  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const writeEntries = (entries) => {
    const lines = entries.map((entry) => JSON.stringify({
      created_at: new Date().toISOString(),
      status: 'DONE',
      ...entry,
    }));
    fs.writeFileSync(fullPath, `${lines.join('\n')}\n`);
  };

  const events = [];
  const registry = createNativeRegistry({ filePath: path.join(root, 'registry.json') });
  const publisher = createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) });
  const store = createAntigravityStore({ registry, home });
  const onTurnFinished = vi.fn();
  const onSessionUpdated = vi.fn(async () => {});
  const processHandle = {
    ready: Promise.resolve({ event: 'init', conversation_id: NATIVE_ID, init: { cwd: directory, model: 'gemini-test' } }),
    exited: Promise.resolve(),
    acceptsInput: () => true,
    supportsImages: () => false,
    supportsSteering: () => false,
    commands: async () => [],
    write: async () => {},
    stop: async () => {},
  };
  const session = {
    id: SESSION_ID,
    nativeId: NATIVE_ID,
    directory,
    record: { id: SESSION_ID, directory, title: 'Test', time: { created: Date.now(), updated: Date.now() } },
    model: 'gemini-test',
    agent: 'build',
    effort: null,
    process: processHandle,
    firstPrompt: false,
    turn: null,
    lastProjection: null,
    abortRequested: false,
    idleWaiters: new Set(),
    idleTimer: null,
    queue: Promise.resolve(),
  };

  const enqueue = async (targetSession, targetProcess, work) => {
    const run = targetSession.queue.then(work, work);
    targetSession.queue = run;
    await run;
  };

  const background = createAntigravityBackground({
    store,
    publisher,
    enqueue,
    onTurnFinished,
    onSessionUpdated,
    now: () => Date.now(),
    monitorIntervalMs,
    wakeupQuietMs,
    wakeupGraceMs,
  });

  cleanups.push(() => {
    background.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const send = {
    messageId: 'nag_u_turn1',
    providerID: 'antigravity-native',
    modelID: 'gemini-test',
    agent: 'build',
    sentAt: Date.now(),
  };

  return {
    home,
    directory,
    events,
    store,
    session,
    processHandle,
    send,
    background,
    writeEntries,
    writeStatus,
    onTurnFinished,
    ofType: (type) => events.filter(({ payload }) => payload.type === type).map(({ payload }) => payload.properties),
  };
};

describe('Antigravity live background tracking and idle wakeups', () => {
  it('tracks live tasks only after process baseline, holds the process and maps live output generation', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, ofType } = setup();
    const oldReceipt = `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: old watcher`;
    writeEntries([
      { step_index: 0, type: 'USER_INPUT', content: 'Old turn' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'old', toolSummary: 'Old task' } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: oldReceipt },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Old done' },
    ]);
    background.attach(session, processHandle);

    const newReceipt = `Tool is running as a background task with task id: ${NATIVE_ID}/task-6\nTask Description: live daemon`;
    writeEntries([
      { step_index: 0, type: 'USER_INPUT', content: 'Old turn' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'old', toolSummary: 'Old task' } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: oldReceipt },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Old done' },
      { step_index: 4, type: 'USER_INPUT', content: 'New turn' },
      { step_index: 5, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 10', IsDaemon: true, toolSummary: 'Live daemon' } }] },
      { step_index: 6, type: 'GENERIC', status: 'RUNNING', content: newReceipt },
      { step_index: 7, type: 'PLANNER_RESPONSE', content: 'Started daemon.' },
    ]);

    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(background.afterTurn(session, processHandle, { send, history })).toBe('holding');
    expect(background.holdsProcess(SESSION_ID)).toBe(true);
    expect(background.snapshot()[SESSION_ID].tasks).toEqual([
      { id: `${NATIVE_ID}_task-6`, type: 'bash', description: 'Live daemon' },
    ]);

    const snapshot = background.sessionTasks(SESSION_ID, directory);
    expect(snapshot.state).toBe('active');
    expect(snapshot.revision).toBe(8);
    expect(snapshot.tasks.find((task) => task.id === `${NATIVE_ID}_task-2`)).toMatchObject({ active: false, status: 'unknown' });
    expect(snapshot.tasks.find((task) => task.id === `${NATIVE_ID}_task-6`)).toMatchObject({ active: true, status: 'running', canStop: false });
    expect(background.outputGeneration(SESSION_ID, NATIVE_ID, snapshot.generation)).toBe(`agy-history:${NATIVE_ID}`);
    expect(background.outputGeneration(SESSION_ID, NATIVE_ID, 'agy-live:stale')).toBe('agy-live:stale');
    expect(ofType('session.background.updated').at(-1)).toEqual({
      sessionID: SESSION_ID,
      tasks: [{ id: `${NATIVE_ID}_task-6`, type: 'bash', description: 'Live daemon' }],
    });
  });

  it('wakes up via transcript in headless mode, reconciles history records and settles idle', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, writeStatus, onTurnFinished, ofType } = setup();
    background.attach(session, processHandle);

    const base = [
      { step_index: 0, type: 'USER_INPUT', content: 'Start daemon' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 1', IsDaemon: true, toolSummary: 'Daemon' } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Daemon` },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Started daemon.' },
    ];
    writeEntries(base);
    expect(background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) })).toBe('holding');

    writeStatus('CASCADE_RUN_STATUS_RUNNING', 1);
    writeEntries([
      ...base,
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\n\nCommand output:\nDAEMON_OK\n</SYSTEM_MESSAGE>` },
    ]);
    await vi.waitFor(() => expect(background.isWaking(SESSION_ID)).toBe(true));
    expect(ofType('session.background.updated').at(-1)).toEqual({ sessionID: SESSION_ID, tasks: [] });
    expect(ofType('session.status').some((item) => item.status.type === 'busy')).toBe(true);

    const idleResolved = vi.fn();
    session.idleWaiters.add(idleResolved);

    writeEntries([
      ...base,
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\n\nCommand output:\nDAEMON_OK\n</SYSTEM_MESSAGE>` },
      { step_index: 5, type: 'PLANNER_RESPONSE', content: 'Daemon finished cleanly.' },
    ]);
    writeStatus('CASCADE_RUN_STATUS_IDLE', 0);

    await vi.waitFor(() => expect(background.isWaking(SESSION_ID)).toBe(false));
    expect(background.holdsProcess(SESSION_ID)).toBe(false);
    expect(onTurnFinished).toHaveBeenCalledWith(SESSION_ID, directory, expect.objectContaining({
      id: assistantId(NATIVE_ID, 5),
      summary: 'Daemon finished cleanly.',
      status: 'completed',
    }));
    expect(idleResolved).toHaveBeenCalledOnce();
    expect(ofType('session.tasks.updated').at(-1).snapshot).toMatchObject({
      state: 'history',
      tasks: [{ id: `${NATIVE_ID}_task-2`, active: false, status: 'completed' }],
    });
    const updatedMessages = ofType('message.updated').map((item) => item.info.id);
    expect(updatedMessages).toContain(assistantId(NATIVE_ID, 1));
    expect(updatedMessages).toContain(assistantId(NATIVE_ID, 5));
  });

  it('streams unsolicited ACP step chunks, ignores stale steps and settles from transcript', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, writeStatus, ofType } = setup();
    background.attach(session, processHandle);

    const base = [
      { step_index: 0, type: 'USER_INPUT', content: 'Start daemon' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 1', IsDaemon: true } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Daemon` },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Started.' },
    ];
    writeEntries(base);
    background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) });

    // Stale replay from already-settled step 3 must not reopen a turn.
    background.onIdleUpdate(session, processHandle, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started.' },
      messageId: 'step-3',
    });
    expect(background.isWaking(SESSION_ID)).toBe(false);

    // Unsolicited ACP wakeup chunk for step 5 emits an empty part before the delta so the UI does not duplicate text.
    background.onIdleUpdate(session, processHandle, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '\n\nWoke up!' },
      messageId: 'step-5',
    });
    expect(background.isWaking(SESSION_ID)).toBe(true);
    expect(background.liveRecords(SESSION_ID)?.[0]?.parts[0]?.text).toBe('Woke up!');
    expect(ofType('message.part.updated').at(-1)?.part.text).toBe('');
    expect(ofType('message.part.delta').at(-1)?.delta).toBe('Woke up!');

    writeEntries([
      ...base,
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\nOK\n</SYSTEM_MESSAGE>` },
      { step_index: 5, type: 'PLANNER_RESPONSE', status: 'RUNNING', content: 'Woke' },
    ]);
    writeStatus('CASCADE_RUN_STATUS_RUNNING', 1);
    background.onIdleUpdate(session, processHandle, { sessionUpdate: 'tool_call_update', toolCallId: 'tool-2' });
    await vi.waitFor(() => expect(ofType('message.updated').map((item) => item.info.id)).toContain(assistantId(NATIVE_ID, 1)));
    expect(background.liveRecords(SESSION_ID)?.[0]?.parts[0]?.text).toBe('Woke up!');

    writeEntries([
      ...base,
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\nOK\n</SYSTEM_MESSAGE>` },
      { step_index: 5, type: 'PLANNER_RESPONSE', content: 'Woke up!' },
    ]);
    writeStatus('CASCADE_RUN_STATUS_IDLE', 0);

    await vi.waitFor(() => expect(background.isWaking(SESSION_ID)).toBe(false));
    expect(background.liveRecords(SESSION_ID)).toBeNull();
  });

  it('ignores unrelated SYSTEM_MESSAGE steps in afterTurn and clears wakeup on queued turn handoff', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries } = setup();
    background.attach(session, processHandle);
    writeEntries([
      { step_index: 0, type: 'USER_INPUT', content: 'Say hi' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Hi' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', content: '<SYSTEM_MESSAGE>\nUnrelated system notice\n</SYSTEM_MESSAGE>' },
    ]);
    expect(background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) })).toBe('idle');
    expect(background.isWaking(SESSION_ID)).toBe(false);

    background.onIdleUpdate(session, processHandle, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Late wakeup' },
      messageId: 'step-5',
    });
    expect(background.isWaking(SESSION_ID)).toBe(true);
    expect(background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory), nextTurnQueued: true })).toBe('idle');
    expect(background.isWaking(SESSION_ID)).toBe(false);
    expect(background.holdsProcess(SESSION_ID)).toBe(false);
  });

  it('keeps a task completed after the final planner step pending even when an earlier task finished before it', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries } = setup();
    background.attach(session, processHandle);
    writeEntries([
      { step_index: 0, type: 'USER_INPUT', content: 'Run two tasks' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [
        { name: 'run_command', args: { CommandLine: 'first', IsDaemon: true } },
        { name: 'run_command', args: { CommandLine: 'second', IsDaemon: true } },
      ] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: First` },
      { step_index: 3, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-3\nTask Description: Second` },
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\nFIRST\n</SYSTEM_MESSAGE>` },
      { step_index: 5, type: 'PLANNER_RESPONSE', content: 'First done, waiting on second.' },
      { step_index: 6, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:01Z sender=${NATIVE_ID}/task-3 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-3" finished with result:\nCommand exited with code 0.\nSECOND\n</SYSTEM_MESSAGE>` },
    ]);
    expect(background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) })).toBe('waking');
    expect(background.isWaking(SESSION_ID)).toBe(true);
  });

  it('drops stale exit settlement when a replacement process attaches during settleWakeup', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, ofType } = setup();
    let releaseHistory;
    const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
    const origLoadHistory = store.loadHistory.bind(store);
    const loadSpy = vi.spyOn(store, 'loadHistory').mockImplementationOnce(async (...args) => {
      await historyGate;
      return origLoadHistory(...args);
    });
    background.attach(session, processHandle);
    const base = [
      { step_index: 0, type: 'USER_INPUT', content: 'Start daemon' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 1', IsDaemon: true } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Daemon` },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Started.' },
    ];
    writeEntries(base);
    background.afterTurn(session, processHandle, { send, history: await origLoadHistory(SESSION_ID, NATIVE_ID, directory) });
    background.onIdleUpdate(session, processHandle, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Waking' },
      messageId: 'step-5',
    });

    const exitPromise = background.onProcessExit(session, processHandle, new Error('crashed'), false);
    expect(background.isWaking(SESSION_ID)).toBe(true);
    const replacement = { ...processHandle };
    session.process = replacement;
    background.attach(session, replacement);
    const statusCountBefore = ofType('session.status').length;
    const bgCountBefore = ofType('session.background.updated').length;
    releaseHistory();
    await exitPromise;

    expect(ofType('session.status')).toHaveLength(statusCountBefore);
    expect(ofType('session.background.updated')).toHaveLength(bgCountBefore);
    loadSpy.mockRestore();
  });

  it('keeps recurring cron schedules active across ticks and clears one-shot schedules on trigger', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, writeStatus } = setup();
    background.attach(session, processHandle);

    const base = [
      { step_index: 0, type: 'USER_INPUT', content: 'Schedule jobs' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [
        { name: 'schedule', args: { DurationSeconds: 5, Prompt: 'ONCE' } },
        { name: 'schedule', args: { CronExpression: '*/5 * * * *', Prompt: 'CRON' } },
      ] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Timer: 5s` },
      { step_index: 3, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-3\nTask Description: Cron` },
      { step_index: 4, type: 'PLANNER_RESPONSE', content: 'Scheduled both.' },
    ];
    writeEntries(base);
    background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) });
    expect(background.snapshot()[SESSION_ID].tasks).toHaveLength(2);

    writeEntries([
      ...base,
      { step_index: 5, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=ONCE\n</SYSTEM_MESSAGE>` },
      { step_index: 6, type: 'PLANNER_RESPONSE', content: 'Handled once.' },
    ]);
    writeStatus('CASCADE_RUN_STATUS_IDLE', 0);
    await vi.waitFor(() => expect(background.snapshot()[SESSION_ID]?.tasks).toHaveLength(1));
    expect(background.snapshot()[SESSION_ID].tasks[0].id).toBe(`${NATIVE_ID}_task-3`);

    writeEntries([
      ...base,
      { step_index: 5, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=ONCE\n</SYSTEM_MESSAGE>` },
      { step_index: 6, type: 'PLANNER_RESPONSE', content: 'Handled once.' },
      { step_index: 7, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:05:00Z sender=${NATIVE_ID}/task-3 priority=MESSAGE_PRIORITY_HIGH content=CRON\n</SYSTEM_MESSAGE>` },
      { step_index: 8, type: 'PLANNER_RESPONSE', content: 'Handled cron tick.' },
    ]);
    await vi.waitFor(() => expect(background.isWaking(SESSION_ID)).toBe(false));
    expect(background.snapshot()[SESSION_ID].tasks).toEqual([
      { id: `${NATIVE_ID}_task-3`, type: 'schedule', description: 'Cron' },
    ]);

    await background.onProcessExit(session, processHandle, null, true);
    expect(background.snapshot()).toEqual({});
  });

  it('settles a silent completion after grace window and clears tasks on abort exit', async () => {
    const { directory, session, processHandle, send, store, background, writeEntries, writeStatus, onTurnFinished, ofType } = setup({ wakeupGraceMs: 40 });
    background.attach(session, processHandle);

    const base = [
      { step_index: 0, type: 'USER_INPUT', content: 'Start daemon' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 1', IsDaemon: true } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Silent daemon` },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Started.' },
    ];
    writeEntries(base);
    background.afterTurn(session, processHandle, { send, history: await store.loadHistory(SESSION_ID, NATIVE_ID, directory) });

    writeEntries([
      ...base,
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-23T15:00:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 0.\nDONE\n</SYSTEM_MESSAGE>` },
    ]);
    writeStatus('CASCADE_RUN_STATUS_IDLE', 0);

    // Sample inside the 40 ms grace window even when the monitor ticks immediately.
    await vi.waitFor(() => expect(background.isWaking(SESSION_ID)).toBe(true), { timeout: 2000, interval: 5 });
    await vi.waitFor(() => expect(background.holdsProcess(SESSION_ID)).toBe(false), { timeout: 2000 });
    expect(onTurnFinished).not.toHaveBeenCalled();
    expect(ofType('session.background.updated').at(-1)).toEqual({ sessionID: SESSION_ID, tasks: [] });
  });
});
