import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { translateNativeEvent } from '@openchamber/ui/lib/native-agents/events';
import { createNativeCommandChanges } from '../command-changes.js';
import { createNativeEventPublisher } from '../publisher.js';
import { createQuestionRegistry } from '../questions.js';
import { createCodexLiveThreads } from './live.js';
import { projectCodexTurns } from './projector.js';
import { JsonRpcError } from './rpc.js';
import { createCodexTurnDetails } from './history-details.js';
import { observeCodexUsage } from './usage.js';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const DIRECTORY = '/work/project';
const THREAD_ID = '01a0d2a6-b55b-7162-a837-c62053537e00';
const SESSION_ID = `ncx_${THREAD_ID}`;
const TURN_ID = '01a0d2a6-b5a1-7672-908a-eedff3ad5fa9';
const MESSAGE_ID = 'ncx_u_5b0e1c52-2f1f-4c3a-9d8e-0a7b6c5d4e3f';
const CONFIG = { model: 'gpt-5.5', effort: 'low', serviceTier: 'default', mode: 'default' };

const notifications = fixture('gpt55-tools.notifications.json');

const createHarness = ({ replay = true, failures = {}, onIdle, onTurnFinished, onPlanReady, onSessionClosed, instructions = null, resumeResponse = {}, now, toolConfiguration, readTurnDetails, commandChanges } = {}) => {
  const events = [];
  const requests = [];
  const publisher = createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) });
  const questions = createQuestionRegistry({ publish: (directory, payload) => events.push({ directory, payload }) });
  let live = null;
  const request = async (method, params) => {
    requests.push({ method, params });
    if (failures[method]) throw failures[method];
    if (method === 'thread/resume') return resumeResponse;
    if (method !== 'turn/start' && method !== 'review/start') return {};
    if (replay) {
      setTimeout(() => {
        for (const notification of notifications) live.handleNotification(notification.method, notification.params);
      }, 0);
    }
    return { turn: { id: TURN_ID, status: 'inProgress', items: [] } };
  };
  live = createCodexLiveThreads({ request, publisher, questions, onIdle, onTurnFinished, onPlanReady, onSessionClosed, readGlobalInstructions: async () => instructions, now, toolConfiguration, readTurnDetails, commandChanges });
  return { live, events, requests, questions };
};

const payloads = (events, type) => events.map((event) => event.payload).filter((payload) => payload.type === type);

const waitFor = async (condition) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = condition();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('condition never became true');
};

const sendPrompt = (live, overrides = {}) => live.prompt({
  sessionId: SESSION_ID,
  directory: DIRECTORY,
  messageId: MESSAGE_ID,
  input: [{ type: 'text', text: 'Do these steps in order' }],
  config: CONFIG,
  send: { modelID: 'gpt-5.5', variant: 'low', agent: 'build' },
  ...overrides,
});

describe('Codex command records in a live turn', () => {
  it('shows what a command changed and lets a call the turn never finished go when the turn ends', async () => {
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-codex-live-commands-')));
    const root = path.join(temp, 'repo');
    fs.mkdirSync(root);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, stdio: 'pipe' });
    git('init', '--quiet');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'line one\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'start');
    try {
      const changes = createNativeCommandChanges({ dataDir: path.join(temp, 'data') });
      const start = { command: 'python3 edit.py', cwd: root, background: false, sessionWorktree: true };
      await changes.before(SESSION_ID, 'call_vNABIYCczHgbp2PqzyDob4jI', start);
      fs.writeFileSync(path.join(root, 'notes.txt'), 'line one\nline two\n');
      await changes.after('call_vNABIYCczHgbp2PqzyDob4jI');
      await changes.before(SESSION_ID, 'call_stopped', start);

      const { live, events } = createHarness({ commandChanges: changes });
      await sendPrompt(live);
      await waitFor(() => payloads(events, 'session.idle').length > 0);
      const command = payloads(events, 'message.part.updated').map((payload) => payload.properties.part)
        .filter((part) => part.callID === 'call_vNABIYCczHgbp2PqzyDob4jI').at(-1);
      expect(command.state.metadata.recordedFileChanges).toEqual({ withoutDiff: [], unnamed: 0 });
      expect(command.state.metadata.files).toEqual([expect.objectContaining({ filePath: path.join(root, 'notes.txt'), additions: 1 })]);

      await changes.before(SESSION_ID, 'call_next', start);
      fs.writeFileSync(path.join(root, 'next.txt'), 'next\n');
      await changes.after('call_next');
      expect(changes.recordFor('call_next').shared).toBeUndefined();
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('Codex completed tool-wait telemetry', () => {
  const finishWithReply = (live) => {
    live.handleNotification('item/completed', { threadId: THREAD_ID, turnId: TURN_ID, startedAtMs: 1200, completedAtMs: 1500,
      item: { type: 'agentMessage', id: 'answer', text: 'Done' } });
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', completedAt: 20 } });
  };
  const completedDetails = () => {
    const detail = createCodexTurnDetails();
    Object.assign(detail.toolWaits, { start: 1000, end: 20000 });
    detail.toolWaits.boundaries.set(TURN_ID, 1000);
    detail.toolWaits.calls.set('call', { start: 2000, end: 2100 });
    return detail;
  };

  it('publishes recorded usage with measured tool waits through the native event boundary', async () => {
    const liveCounts = { inputTokens: 400, cachedInputTokens: 250, outputTokens: 100, reasoningOutputTokens: 30, totalTokens: 500 };
    const savedCounts = { inputTokens: 700, cachedInputTokens: 450, outputTokens: 500, reasoningOutputTokens: 140, totalTokens: 1200 };
    const reads = [];
    const { live, events } = createHarness({ replay: false, now: () => 1000, readTurnDetails: async (...args) => {
      reads.push(args);
      const details = completedDetails();
      observeCodexUsage(details.usage, TURN_ID, { total: savedCounts, last: savedCounts });
      return details;
    } });
    await sendPrompt(live);
    live.handleNotification('thread/tokenUsage/updated', {
      threadId: THREAD_ID, turnId: TURN_ID, tokenUsage: { total: liveCounts, last: liveCounts },
    });
    finishWithReply(live);
    const before = events.length;
    expect(payloads(events, 'message.updated').at(-1).properties.info.tokens.output).toBe(70);
    await Promise.resolve();
    expect(reads).toEqual([[SESSION_ID, TURN_ID]]);
    const updates = events.slice(before);
    expect(updates).toHaveLength(1);
    const event = translateNativeEvent(updates[0].payload);
    expect(event).toMatchObject({ type: 'message.patched', properties: { sessionID: SESSION_ID,
      patch: { telemetry: { toolWaitDurationMs: 100 },
        tokens: { total: 1200, input: 250, output: 360, reasoning: 140, cache: { read: 450, write: 0 } } } } });
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  it('enriches only the finished message while a new turn runs', async () => {
    let resolve;
    const pending = new Promise(done => { resolve = done; });
    const { live, events } = createHarness({ replay: false, now: () => 1000, readTurnDetails: () => pending });
    await sendPrompt(live);
    finishWithReply(live);
    live.handleNotification('turn/started', { threadId: THREAD_ID, turn: { id: 'next', status: 'inProgress', startedAt: 21 } });
    live.handleNotification('item/started', { threadId: THREAD_ID, turnId: 'next', startedAtMs: 22000,
      item: { type: 'agentMessage', id: 'new-answer', text: 'Still working' } });
    const running = live.liveRecords(SESSION_ID);
    const before = events.length;
    resolve(completedDetails());
    await Promise.resolve();
    expect(events.slice(before).map(event => event.payload.type)).toEqual(['message.patched']);
    expect(live.liveRecords(SESSION_ID)).toEqual(running);
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID]);
  });

  it.each(['revert', 'forget'])('discards a delayed reading after %s', async (action) => {
    let resolve;
    const pending = new Promise(done => { resolve = done; });
    const { live, events } = createHarness({ replay: false, now: () => 1000, readTurnDetails: () => pending });
    await sendPrompt(live);
    finishWithReply(live);
    if (action === 'revert') await live.revertThread(SESSION_ID, DIRECTORY, TURN_ID);
    else live.forget(SESSION_ID);
    const before = events.length;
    resolve(completedDetails());
    await Promise.resolve();
    expect(events).toHaveLength(before);
  });

  it('keeps failed completion reads unknown without losing the final reply', async () => {
    const { live, events } = createHarness({ replay: false, now: () => 1000, readTurnDetails: async () => { throw Error('unavailable'); } });
    await sendPrompt(live);
    finishWithReply(live);
    await Promise.resolve();
    const latest = payloads(events, 'message.updated').at(-1).properties.info;
    expect(latest.metadata.openchamber.telemetry.toolWaitDurationMs).toBeNull();
    expect(latest.time.completed).toBe(20000);
    expect(payloads(events, 'message.part.updated').at(-1).properties.part.text).toBe('Done');
  });
});

describe('Codex proposed plans', () => {
  const planEvent = (live, id, text, completed = true) => live.handleNotification(completed ? 'item/completed' : 'item/started', {
    threadId: THREAD_ID, turnId: TURN_ID, item: { type: 'plan', id, text },
  });
  const finish = (live, status = 'completed') => live.handleNotification('turn/completed', {
    threadId: THREAD_ID, turn: { id: TURN_ID, status },
  });
  const planning = {
    config: { ...CONFIG, mode: 'plan' },
    send: { modelID: CONFIG.model, variant: 'low-fast', agent: 'plan' },
  };

  it('offers the final nonempty completed plan once, after settling its turn', async () => {
    const proposed = [];
    const { live, events } = createHarness({ replay: false, onPlanReady: (plan) => {
      expect(live.busySessionIds(DIRECTORY)).toEqual([]);
      expect(payloads(events, 'session.idle')).toHaveLength(1);
      proposed.push(plan);
    } });
    await sendPrompt(live, planning);
    planEvent(live, 'first', 'First draft');
    planEvent(live, 'latest', 'Final plan');
    planEvent(live, 'empty', '  ');
    expect(proposed).toEqual([]);
    finish(live);
    finish(live);
    expect(proposed).toEqual([{
      sessionId: SESSION_ID, directory: DIRECTORY, turnId: TURN_ID,
      text: 'Final plan', send: planning.send,
      tool: { callID: 'latest', messageID: `ncx_a_${THREAD_ID.replaceAll('-', '')}_${TURN_ID}` },
    }]);
  });

  it.each(['failed', 'interrupted'])('does not offer a plan from a %s turn', async (status) => {
    const proposed = [];
    const { live } = createHarness({ replay: false, onPlanReady: (plan) => proposed.push(plan) });
    await sendPrompt(live, planning);
    planEvent(live, 'plan', 'Plan');
    finish(live, status);
    expect(proposed).toEqual([]);
  });

  it('ignores build turns, empty or unfinished plans, prose and task lists', async () => {
    for (const mode of ['default', 'plan']) {
      const proposed = [];
      const { live } = createHarness({ replay: false, onPlanReady: (plan) => proposed.push(plan) });
      await sendPrompt(live, { ...planning, config: { ...CONFIG, mode } });
      if (mode === 'default') planEvent(live, 'plan', 'Not a planning turn');
      else {
        planEvent(live, 'empty', '');
        planEvent(live, 'unfinished', 'Still streaming', false);
      }
      live.handleNotification('item/completed', { threadId: THREAD_ID, turnId: TURN_ID, item: {
        type: 'agentMessage', id: 'prose', text: '<proposed_plan>Prose alone is not a plan event</proposed_plan>',
      } });
      live.handleNotification('turn/plan/updated', { threadId: THREAD_ID, plan: [{ step: 'Task', status: 'completed' }] });
      finish(live);
      expect(proposed).toEqual([]);
    }
  });

  it('retains the planning turn selection when a steer changes the next-send selection', async () => {
    const proposed = [];
    const { live } = createHarness({ replay: false, onPlanReady: (plan) => proposed.push(plan) });
    await sendPrompt(live, planning);
    await sendPrompt(live, { config: { ...CONFIG, model: 'another-model' } });
    planEvent(live, 'plan', 'Plan');
    finish(live);
    expect(proposed[0].send).toEqual(planning.send);
  });

  it('does not start an invalidated approval after resuming a thread', async () => {
    const controller = new AbortController();
    const calls = [];
    const live = createCodexLiveThreads({
      request: async (method) => { calls.push(method); controller.abort(); return {}; },
      publisher: createNativeEventPublisher({ publishNativeEvent() {} }),
      questions: createQuestionRegistry({ publish() {} }),
    });
    await expect(sendPrompt(live, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toEqual(['thread/resume']);
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  it('announces thread closure and resumes it before the next prompt', async () => {
    const closed = [];
    const { live, requests } = createHarness({ replay: false, onSessionClosed: (sessionId) => closed.push(sessionId) });
    await sendPrompt(live, planning);
    finish(live);
    live.handleNotification('thread/closed', { threadId: THREAD_ID });
    expect(closed).toEqual([SESSION_ID]);
    await sendPrompt(live);
    expect(requests.map(entry => entry.method)).toEqual(['thread/resume', 'turn/start', 'thread/resume', 'turn/start']);
  });

  it('interrupts an approved turn when its decision is cancelled while turn/start is in flight', async () => {
    const controller = new AbortController();
    const requests = [];
    const live = createCodexLiveThreads({
      request: async (method, params) => {
        requests.push({ method, params });
        if (method !== 'turn/start') return {};
        controller.abort();
        return { turn: { id: TURN_ID } };
      },
      publisher: createNativeEventPublisher({ publishNativeEvent() {} }),
      questions: createQuestionRegistry({ publish() {} }),
    });
    await sendPrompt(live, { signal: controller.signal });
    expect(requests.at(-1)).toEqual({ method: 'turn/interrupt', params: { threadId: THREAD_ID, turnId: TURN_ID } });
  });
});

const CHILDREN = [
  '01a0d2a6-b55b-7162-a837-c62053537e11',
  '01a0d2a6-b55b-7162-a837-c62053537e12',
  '01a0d2a6-b55b-7162-a837-c62053537e13',
];
const announceChild = (live, id, overrides = {}) => live.handleNotification('thread/started', {
  thread: {
    id, parentThreadId: THREAD_ID, cwd: DIRECTORY, model: 'gpt-5.5',
    name: `Child ${id}`, createdAt: 2000, updatedAt: 2000, status: { type: 'active' },
    ...overrides,
  },
});

describe('Codex spawned threads', () => {
  it('routes three child replies and statuses independently without sending another prompt', async () => {
    const { live, events, requests } = createHarness({ replay: false });
    await sendPrompt(live);
    for (const threadId of CHILDREN) {
      announceChild(live, threadId);
      live.handleNotification('turn/started', { threadId, turn: { id: threadId, status: 'inProgress', startedAt: 2001 } });
      live.handleNotification('item/completed', { threadId, turnId: threadId, item: {
        type: 'userMessage', id: 'prompt', content: [{ type: 'text', text: 'Research' }],
      } });
      live.handleNotification('item/started', { threadId, turnId: threadId, item: { type: 'agentMessage', id: 'reply', text: '' } });
    }
    for (const threadId of [...CHILDREN].reverse()) {
      live.handleNotification('item/agentMessage/delta', { threadId, turnId: threadId, itemId: 'reply', delta: `Reply from ${threadId}` });
    }
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID, ...CHILDREN.map(id => `ncx_${id}`)]);
    const requestCount = requests.length;
    for (const threadId of CHILDREN) {
      expect(live.childSession(`ncx_${threadId}`)).toMatchObject({ parentID: SESSION_ID, directory: DIRECTORY });
      const records = live.liveRecords(`ncx_${threadId}`);
      expect(records.map(record => record.info.role)).toEqual(['user', 'assistant']);
      expect(records[1].parts[0].text).toBe(`Reply from ${threadId}`);
      expect(records[1].info.parentID).toBe(records[0].info.id);
      const count = events.length;
      announceChild(live, threadId);
      expect(events).toHaveLength(count);
    }
    expect(live.liveRecords(SESSION_ID)).toEqual([]);
    expect(events.every(event => translateNativeEvent(event.payload) !== null)).toBe(true);
    expect(requests).toHaveLength(requestCount);
    expect(requests.map(request => request.method)).toEqual(['thread/resume', 'turn/start']);

    live.handleNotification('turn/completed', { threadId: CHILDREN[0], turn: { id: CHILDREN[0], status: 'completed' } });
    live.handleNotification('turn/completed', { threadId: CHILDREN[1], turn: { id: CHILDREN[1], status: 'failed', error: { message: 'Child failed' } } });
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed' } });
    expect(live.busySessionIds(DIRECTORY)).toEqual([`ncx_${CHILDREN[2]}`]);
    expect(live.liveRecords(`ncx_${CHILDREN[2]}`)[1].parts[0].text).toContain(CHILDREN[2]);
    expect(payloads(events, 'session.error').map(event => event.properties.sessionID)).toEqual([`ncx_${CHILDREN[1]}`]);
    const completed = payloads(events, 'message.updated').filter(event => event.properties.info.sessionID === `ncx_${CHILDREN[0]}`).at(-1);
    expect(completed.properties.info).toMatchObject({ finish: 'stop', time: { completed: expect.any(Number) } });
  });

  it('accepts nested children in their own directory and ignores unrelated or malformed announcements', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    const count = events.length;
    announceChild(live, CHILDREN[0], { parentThreadId: null });
    announceChild(live, CHILDREN[0], { parentThreadId: 'unowned-thread' });
    announceChild(live, CHILDREN[0], { cwd: '' });
    expect(events).toHaveLength(count);
    announceChild(live, CHILDREN[0]);
    announceChild(live, CHILDREN[1], { parentThreadId: CHILDREN[0], cwd: '/work/child' });
    expect(live.childSession(`ncx_${CHILDREN[1]}`)).toMatchObject({ parentID: `ncx_${CHILDREN[0]}`, directory: '/work/child' });
    expect(live.busySessionIds('/work/child')).toEqual([`ncx_${CHILDREN[1]}`]);
  });

  it('clears child activity and live metadata on unload or closure, even before turn/started', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    for (const id of CHILDREN) announceChild(live, id);
    live.handleNotification('thread/status/changed', { threadId: CHILDREN[0], status: { type: 'notLoaded' } });
    live.handleNotification('thread/closed', { threadId: CHILDREN[1] });
    live.handleNotification('thread/status/changed', { threadId: CHILDREN[2], status: { type: 'systemError' } });
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID]);
    expect(live.childSession(`ncx_${CHILDREN[0]}`)).toBeNull();
    expect(live.childSession(`ncx_${CHILDREN[1]}`)).toBeNull();
    expect(payloads(events, 'session.error').map(event => event.properties.sessionID)).toEqual([`ncx_${CHILDREN[2]}`]);
  });

  it('settles active child tools and pending children when the app-server exits', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    announceChild(live, CHILDREN[0]);
    announceChild(live, CHILDREN[1]);
    const threadId = CHILDREN[0];
    live.handleNotification('turn/started', { threadId, turn: { id: threadId, status: 'inProgress' } });
    live.handleNotification('item/started', { threadId, turnId: threadId, item: {
      type: 'commandExecution', id: 'read', command: 'cat notes.txt', cwd: DIRECTORY,
      status: 'inProgress', commandActions: [], aggregatedOutput: null,
    } });
    live.handleExit('Connection lost');
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
    expect(live.childSession(`ncx_${threadId}`)).toBeNull();
    expect(live.childSession(`ncx_${CHILDREN[1]}`)).toBeNull();
    const message = payloads(events, 'message.updated').filter(event => event.properties.info.sessionID === `ncx_${threadId}`).at(-1);
    expect(message.properties.info.error.data.message).toContain('Connection lost');
    const count = events.length;
    live.handleNotification('item/agentMessage/delta', { threadId, turnId: threadId, itemId: 'read', delta: 'Late' });
    expect(events).toHaveLength(count);
  });
});

describe('Codex live threads', () => {
  it('starts native review through review/start and refuses a review during another turn', async () => {
    const { live, requests } = createHarness({ replay: false });
    const target = { type: 'baseBranch', branch: 'main' };
    await live.review({ sessionId: SESSION_ID, directory: DIRECTORY, target, config: CONFIG });
    expect(requests.map((entry) => entry.method)).toEqual(['thread/resume', 'thread/settings/update', 'review/start']);
    expect(requests[1].params.summary).toBe('auto');
    expect(requests.at(-1).params).toEqual({ threadId: THREAD_ID, delivery: 'inline', target });
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID]);
    await expect(live.review({ sessionId: SESSION_ID, directory: DIRECTORY, target, config: CONFIG })).rejects.toMatchObject({ code: 'NATIVE_SESSION_BUSY' });
    expect(requests).toHaveLength(3);
  });

  it('does not start a review if applying its selected settings fails', async () => {
    const { live, requests } = createHarness({ replay: false, failures: { 'thread/settings/update': new Error('offline') } });
    await expect(live.review({ sessionId: SESSION_ID, directory: DIRECTORY, target: { type: 'uncommittedChanges' }, config: CONFIG })).rejects.toThrow('offline');
    expect(requests.map((entry) => entry.method)).toEqual(['thread/resume', 'thread/settings/update']);
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  it('remembers an applied review tier even when starting that review fails', async () => {
    const { live, requests } = createHarness({ replay: false, failures: { 'review/start': new Error('review unavailable') } });
    await expect(live.review({ sessionId: SESSION_ID, directory: DIRECTORY, target: { type: 'uncommittedChanges' }, config: { ...CONFIG, serviceTier: 'ultrafast' } })).rejects.toThrow('review unavailable');
    expect(requests.find((entry) => entry.method === 'thread/settings/update').params.serviceTier).toBe('ultrafast');
    await sendPrompt(live);
    expect(requests.at(-1)).toMatchObject({ method: 'turn/start', params: { serviceTier: 'default' } });
  });

  it.each(['completed', 'interrupted', 'failed'])('announces the %s turn outcome once for initial-title eligibility', async (status) => {
    const finished = [];
    const { live } = createHarness({ replay: false, onTurnFinished: (...args) => finished.push(args) });
    await sendPrompt(live);
    const completion = { threadId: THREAD_ID, turn: { id: TURN_ID, status } };
    live.handleNotification('turn/completed', completion);
    live.handleNotification('turn/completed', completion);
    expect(finished).toEqual([[SESSION_ID, DIRECTORY, { id: TURN_ID, status, summary: '' }]]);
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  it('exposes completed patch results while later items still run', async () => {
    const { live } = createHarness({ replay: false });
    await sendPrompt(live);
    const patchEvents = notifications.filter((event) => event.params?.item?.type === 'fileChange');
    for (const event of patchEvents) live.handleNotification(event.method, event.params);

    const parts = live.liveRecords(SESSION_ID).flatMap((record) => record.parts);
    const patches = parts.filter((part) => part.type === 'tool' && part.tool === 'apply_patch');
    const starts = patchEvents.filter((event) => event.method === 'item/started');
    const completions = patchEvents.filter((event) => event.method === 'item/completed');
    expect(patches).toHaveLength(2);
    for (let index = 0; index < patches.length; index += 1) {
      expect(patches[index].state).toMatchObject({
        status: 'completed',
        output: expect.stringContaining('greeting.txt'),
        time: { start: starts[index].params.startedAtMs, end: completions[index].params.completedAtMs },
        metadata: { files: [expect.objectContaining({ diff: expect.stringContaining('@@') })] },
      });
    }
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID]);
  });

  it('ends each reasoning block at its completion and ignores late events', async () => {
    const { live, events } = createHarness({ replay: false, now: () => 1000 });
    await sendPrompt(live);
    const item = { type: 'reasoning', id: 'reasoning-1', summary: [], content: [] };
    const params = { threadId: THREAD_ID, turnId: TURN_ID, item };
    const delta = { threadId: THREAD_ID, turnId: TURN_ID, itemId: item.id, summaryIndex: 0, delta: 'Checking the patch.' };
    live.handleNotification('item/started', { ...params, startedAtMs: 1100 });
    live.handleNotification('item/reasoning/summaryTextDelta', delta);
    live.handleNotification('item/completed', { ...params, completedAtMs: 1400, item: { ...item, summary: [delta.delta] } });

    const reasoning = () => live.liveRecords(SESSION_ID).flatMap((record) => record.parts).find((part) => part.type === 'reasoning');
    expect(reasoning()).toMatchObject({ text: delta.delta, time: { start: 1100, end: 1400 } });
    const eventCount = events.length;
    live.handleNotification('item/started', params);
    live.handleNotification('item/reasoning/summaryTextDelta', { ...delta, delta: ' stale' });
    live.handleNotification('item/completed', { ...params, completedAtMs: 1500 });
    expect(events).toHaveLength(eventCount);
    expect(reasoning()).toMatchObject({ text: delta.delta, time: { start: 1100, end: 1400 } });
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', completedAt: 2 } });
    expect(payloads(events, 'message.part.updated').at(-1).properties.part.time).toEqual({ start: 1100, end: 1400 });
  });

  it('uses receipt times without CLI timestamps and rejects deltas from another turn', async () => {
    let clock = 1000;
    const { live, events } = createHarness({ replay: false, now: () => clock });
    await sendPrompt(live);
    const item = { type: 'reasoning', id: 'reasoning-1', summary: [], content: [] };
    const params = { threadId: THREAD_ID, turnId: TURN_ID, item };
    live.handleNotification('item/started', params);
    const eventCount = events.length;
    for (let index = 0; index < 1000; index += 1) {
      live.handleNotification('item/reasoning/summaryTextDelta', { threadId: THREAD_ID, turnId: 'earlier-turn', itemId: item.id, delta: 'stale', summaryIndex: 0 });
    }
    expect(events).toHaveLength(eventCount);
    clock = 1300;
    live.handleNotification('item/completed', { ...params, item: { ...item, summary: ['Finished.'] } });
    const part = live.liveRecords(SESSION_ID).flatMap((record) => record.parts).find((entry) => entry.type === 'reasoning');
    expect(part).toMatchObject({ text: 'Finished.', time: { start: 1000, end: 1300 } });
  });

  it('accepts a completion without a start and settles unfinished reasoning on interruption', async () => {
    const { live, events } = createHarness({ replay: false, now: () => 1500 });
    await sendPrompt(live);
    live.handleNotification('item/completed', {
      threadId: THREAD_ID, turnId: TURN_ID, completedAtMs: 1400,
      item: { type: 'agentMessage', id: 'reply', text: 'Working.' },
    });
    expect(live.liveRecords(SESSION_ID).flatMap((record) => record.parts).find((part) => part.type === 'text' && part.text === 'Working.').time)
      .toEqual({ start: 1400, end: 1400 });
    live.handleNotification('item/started', {
      threadId: THREAD_ID, turnId: TURN_ID, startedAtMs: 1500,
      item: { type: 'reasoning', id: 'reasoning', summary: ['Still working.'], content: [] },
    });
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'interrupted', completedAt: 1 } });
    const lastReasoning = payloads(events, 'message.part.updated').map((event) => event.properties.part).filter((part) => part.type === 'reasoning').at(-1);
    expect(lastReasoning.time).toEqual({ start: 1500, end: 1500 });
    expect(live.liveRecords(SESSION_ID)).toBeNull();
  });

  it('gives the global instructions to Codex as developer instructions when it loads the thread', async () => {
    const { live, requests } = createHarness({ replay: false, instructions: 'Instructions from: /home/ada/.config/opencode/AGENTS.md\nAnswer in English.' });
    await sendPrompt(live);

    expect(requests[0]).toMatchObject({
      method: 'thread/resume',
      params: { developerInstructions: 'Instructions from: /home/ada/.config/opencode/AGENTS.md\nAnswer in English.' },
    });
  });

  it('adds no developer instructions when there are no global ones', async () => {
    const { live, requests } = createHarness({ replay: false });
    await sendPrompt(live);

    expect(requests[0].method).toBe('thread/resume');
    expect(requests[0].params.developerInstructions).toBeUndefined();
  });

  it.each(['default', 'plan'])('requests reasoning summaries for a fully auto-approved %s turn', async (mode) => {
    const { live, requests } = createHarness({ replay: false });
    await sendPrompt(live, { config: { ...CONFIG, mode } });
    expect(requests.map((entry) => entry.method)).toEqual(['thread/resume', 'turn/start']);
    expect(requests[0].params).toEqual({ threadId: THREAD_ID, excludeTurns: true, approvalPolicy: 'never', sandbox: 'danger-full-access' });
    expect(requests[1].params).toEqual({
      threadId: THREAD_ID,
      input: [{ type: 'text', text: 'Do these steps in order' }],
      clientUserMessageId: MESSAGE_ID,
      cwd: DIRECTORY,
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' },
      summary: 'auto',
      model: 'gpt-5.5',
      effort: 'low',
      collaborationMode: { mode, settings: { model: 'gpt-5.5', reasoning_effort: 'low', developer_instructions: null } },
    });
    expect(live.busySessionIds(DIRECTORY)).toEqual([SESSION_ID]);
  });

  it('streams the turn and names records the way a later history read does', async () => {
    const { live, events } = createHarness();
    await sendPrompt(live);
    await waitFor(() => payloads(events, 'session.idle').length > 0);

    const types = events.map((event) => event.payload.type);
    expect(types[0]).toBe('session.status');
    expect(types.slice(-2)).toEqual(['session.status', 'session.idle']);

    const finalParts = new Map(payloads(events, 'message.part.updated').map((payload) => [payload.properties.part.id, payload.properties.part]));
    const streamed = new Map();
    for (const payload of payloads(events, 'message.part.delta')) {
      streamed.set(payload.properties.partID, (streamed.get(payload.properties.partID) ?? '') + payload.properties.delta);
    }
    expect(streamed.size).toBe(4);
    for (const [partId, text] of streamed) expect(finalParts.get(partId).text).toBe(text);

    const published = new Map();
    for (const payload of payloads(events, 'message.updated')) published.set(payload.properties.info.id, []);
    for (const part of finalParts.values()) published.get(part.messageID).push(part.id);
    const history = projectCodexTurns({
      sessionId: SESSION_ID,
      threadId: THREAD_ID,
      cwd: DIRECTORY,
      turns: fixture('gpt55-tools.turns.json').data,
      threadModel: 'gpt-5.5',
    });
    expect([...published]).toEqual(history.map((record) => [record.info.id, record.parts.map((part) => part.id)]));
    expect(published.has(MESSAGE_ID)).toBe(true);

    const assistant = payloads(events, 'message.updated').filter((payload) => payload.properties.info.role === 'assistant').at(-1);
    expect(assistant.properties.info).toMatchObject({ finish: 'stop', variant: 'low', time: { completed: expect.any(Number) } });
    expect(live.liveRecords(SESSION_ID)).toBeNull();
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  it('changes between Fast, Ultrafast and standard only when the requested tier changes', async () => {
    const { live, requests } = createHarness({ replay: false });
    const complete = () => live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 1, completedAt: 2 } });
    for (const serviceTier of ['priority', 'ultrafast', 'ultrafast', 'default', 'default']) {
      await sendPrompt(live, { messageId: `ncx_u_${crypto.randomUUID()}`, config: { ...CONFIG, serviceTier } });
      complete();
    }
    const tiers = requests.filter((entry) => entry.method === 'turn/start').map((entry) => entry.params.serviceTier);
    expect(tiers).toEqual(['priority', 'ultrafast', undefined, 'default', undefined]);
  });

  it.each(['priority', 'ultrafast'])('resumes a thread on %s and changes tiers only when needed', async (serviceTier) => {
    const standard = createHarness({ replay: false, resumeResponse: { serviceTier } });
    await sendPrompt(standard.live);
    expect(standard.requests.at(-1).params.serviceTier).toBe('default');

    const fast = createHarness({ replay: false, resumeResponse: { serviceTier } });
    await sendPrompt(fast.live, { config: { ...CONFIG, serviceTier } });
    expect(fast.requests.at(-1).params).not.toHaveProperty('serviceTier');
  });

  it('knows the tier a thread it created started on', async () => {
    const { live, requests } = createHarness({ replay: false });
    live.threadStarted(SESSION_ID, DIRECTORY, 'priority');
    await sendPrompt(live);
    expect(requests.at(-1).params.serviceTier).toBe('default');
  });

  it('starts the first turn of a thread it just created without resuming it', async () => {
    const { live, requests } = createHarness({ replay: false });
    live.threadStarted(SESSION_ID, DIRECTORY);
    await sendPrompt(live);
    expect(requests.map((entry) => entry.method)).toEqual(['turn/start']);
  });

  it('starts a new thread with its captured subagent tools without unloading its empty history', async () => {
    const tools = { key: 'captured-tools', child: false, command: '/usr/bin/node', args: [], env: {} };
    const { live, requests } = createHarness({ replay: false, toolConfiguration: () => tools,
      failures: { 'thread/resume': new JsonRpcError('no rollout found for thread id', -32600) } });
    live.threadStarted(SESSION_ID, DIRECTORY, null, tools.key);
    await sendPrompt(live);
    expect(requests.map((entry) => entry.method)).toEqual(['turn/start']);
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed' } });
    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
  });

  it('steers a prompt sent while the turn runs, and resumes again after the thread unloads', async () => {
    const { live, requests, events } = createHarness({ replay: false });
    await sendPrompt(live);
    await sendPrompt(live, { messageId: 'ncx_u_6c1f2d63-3a2a-4d5b-8e9f-1b2c3d4e5f60' });
    expect(requests.at(-1)).toEqual({
      method: 'turn/steer',
      params: {
        threadId: THREAD_ID,
        expectedTurnId: TURN_ID,
        input: [{ type: 'text', text: 'Do these steps in order' }],
        clientUserMessageId: 'ncx_u_6c1f2d63-3a2a-4d5b-8e9f-1b2c3d4e5f60',
      },
    });

    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 1, completedAt: 2 } });
    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    await sendPrompt(live, { messageId: 'ncx_u_7d2f3e74-4b3b-4e6c-9f0a-2c3d4e5f6071' });
    expect(requests.filter((entry) => entry.method === 'thread/resume')).toHaveLength(2);
    expect(payloads(events, 'session.idle')).toHaveLength(1);
  });

  it('interrupts the running turn and settles it as aborted without an error event', async () => {
    const { live, requests, events } = createHarness({ replay: false });
    await sendPrompt(live);
    expect(await live.abort(SESSION_ID)).toBe(true);
    expect(requests.at(-1)).toEqual({ method: 'turn/interrupt', params: { threadId: THREAD_ID, turnId: TURN_ID } });

    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'interrupted', startedAt: 1, completedAt: 2 } });
    expect(payloads(events, 'session.idle')).toHaveLength(1);
    expect(payloads(events, 'session.error')).toEqual([]);
    expect(await live.abort(SESSION_ID)).toBe(false);
  });

  it('asks the question UI for user input and accepts approvals', async () => {
    const { live, events, questions } = createHarness({ replay: false });
    await sendPrompt(live);
    const answer = live.handleServerRequest('item/tool/requestUserInput', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      itemId: 'call_ask',
      isBlocking: true,
      questions: [{ id: 'color', header: 'Color', question: 'Which color?', options: [{ label: 'red', description: 'Red' }, { label: 'blue', description: 'Blue' }] }],
    });
    const asked = await waitFor(() => payloads(events, 'question.asked')[0]);
    expect(asked.properties).toMatchObject({ sessionID: SESSION_ID, questions: [{ question: 'Which color?', header: 'Color', multiple: false }] });
    questions.reply(asked.properties.id, [['blue']]);
    expect(await answer).toEqual({ answers: { color: { answers: ['blue'] } } });
    expect(live.liveRecords(SESSION_ID).flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'question')).toMatchObject({
      state: { status: 'completed', metadata: { questionAnswers: [['blue']], questionStatus: 'answered' } },
    });

    expect(await live.handleServerRequest('item/commandExecution/requestApproval', {})).toEqual({ decision: 'accept' });
    expect(await live.handleServerRequest('item/fileChange/requestApproval', {})).toEqual({ decision: 'accept' });
    await expect(live.handleServerRequest('item/tool/call', {})).rejects.toThrow('Unsupported app-server request');
    await expect(live.handleServerRequest('constructor', {})).rejects.toThrow('Unsupported app-server request');
  });

  it('updates measured live usage once and ignores other-turn or duplicate counters', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    live.handleNotification('item/started', { threadId: THREAD_ID, turnId: TURN_ID, item: { type: 'agentMessage', id: 'reply', text: '' } });
    const total = { inputTokens: 400, cachedInputTokens: 250, outputTokens: 100, reasoningOutputTokens: 30, totalTokens: 500 };
    const update = { threadId: THREAD_ID, turnId: TURN_ID, tokenUsage: { total, last: total, modelContextWindow: 828400 } };
    live.handleNotification('thread/tokenUsage/updated', update);
    const assistant = () => live.liveRecords(SESSION_ID).find((record) => record.info.role === 'assistant').info;
    expect(assistant()).toMatchObject({
      tokens: { total: 500, input: 150, output: 70, reasoning: 30, cache: { read: 250, write: 0 } }, contextWindow: 828400,
    });
    expect(assistant()).not.toHaveProperty('cost');
    const published = events.length;
    live.handleNotification('thread/tokenUsage/updated', update);
    live.handleNotification('thread/tokenUsage/updated', { ...update, turnId: 'another-turn' });
    expect(events).toHaveLength(published);
    live.handleNotification('thread/tokenUsage/updated', { ...update, tokenUsage: {
      total: { inputTokens: 700, cachedInputTokens: 450, outputTokens: 200, reasoningOutputTokens: 60, totalTokens: 900 },
      last: { inputTokens: 300, cachedInputTokens: 200, outputTokens: 100, reasoningOutputTokens: 30, totalTokens: 400 },
      modelContextWindow: 828400,
    } });
    expect(assistant().tokens).toEqual({ total: 400, input: 250, output: 140, reasoning: 60, cache: { read: 450, write: 0 } });
  });

  it('streams plan text through its part without republishing the turn', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    live.handleNotification('item/started', { threadId: THREAD_ID, turnId: TURN_ID, item: { type: 'plan', id: 'plan', text: '' } });
    const before = events.length;
    live.handleNotification('item/plan/delta', { threadId: THREAD_ID, turnId: TURN_ID, itemId: 'plan', delta: 'First step' });
    expect(events.slice(before).map((event) => event.payload.type)).toEqual(['message.part.updated']);
    expect(live.liveRecords(SESSION_ID).flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'plan_exit')).toMatchObject({ state: { input: { plan: 'First step' } } });
  });

  it('fails running turns when the app-server stops', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    live.handleExit('exit code 1');
    expect(payloads(events, 'session.error')[0].properties).toMatchObject({
      sessionID: SESSION_ID,
      error: { name: 'UnknownError', data: { message: 'Codex app-server stopped: exit code 1' } },
    });
    expect(live.busySessionIds(DIRECTORY)).toEqual([]);
  });

  const steps = (live, plan) => live.handleNotification('turn/plan/updated', { threadId: THREAD_ID, turnId: TURN_ID, plan });
  const todoSnapshots = (events) => payloads(events, 'session.todos.updated').map((payload) => payload.properties.snapshot);

  it('reports the steps a turn published and ignores notifications for threads it does not drive', async () => {
    const { live, events } = createHarness({ replay: false });
    live.handleNotification('turn/plan/updated', { threadId: 'someone-else', plan: [] });
    live.handleNotification('toString', {});
    expect(events).toEqual([]);

    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'inProgress' }]);
    expect(todoSnapshots(events)).toEqual([expect.objectContaining({
      state: 'active',
      todos: [
        { id: '1', content: 'Read notes', status: 'completed' },
        { id: '2', content: 'Write greeting', status: 'in_progress' },
      ],
    })]);
  });

  it('does not publish an identical list twice, and ends the observation when the thread unloads', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'inProgress' }]);
    steps(live, [{ step: 'Read notes', status: 'inProgress' }]);
    expect(todoSnapshots(events)).toHaveLength(1);

    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    expect(todoSnapshots(events).at(-1)).toMatchObject({ state: 'inactive', todos: [{ content: 'Read notes' }] });
  });

  it('says nothing when a thread that never reported steps unloads', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    expect(payloads(events, 'session.todos.updated')).toEqual([]);
  });

  it('keeps steps that finish and retires them when the plan adds one', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'inProgress' }, { step: 'Write greeting', status: 'pending' }]);
    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'inProgress' }]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      todos: [{ content: 'Read notes', status: 'completed' }, { content: 'Write greeting', status: 'in_progress' }],
    });

    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'completed' }, { step: 'Ship notes', status: 'pending' }]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      todos: [{ id: '3', content: 'Ship notes', status: 'pending' }],
    });
  });

  it('treats a reordered or shorter report as the same steps', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'completed' }]);
    steps(live, [{ step: 'Write greeting', status: 'completed' }, { step: 'Read notes', status: 'completed' }]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      todos: [{ content: 'Write greeting' }, { content: 'Read notes' }],
    });

    // Dropping a step states nothing about the others, so none is retired.
    steps(live, [{ step: 'Read notes', status: 'completed' }]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      state: 'active', todos: [{ id: '1', content: 'Read notes' }],
    });
  });

  it('shows a retired step again when the plan runs it once more', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'completed' }]);
    steps(live, [
      { step: 'Read notes', status: 'completed' },
      { step: 'Write greeting', status: 'completed' },
      { step: 'Ship notes', status: 'pending' },
    ]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({ todos: [{ id: '3', content: 'Ship notes', status: 'pending' }] });

    steps(live, [
      { step: 'Read notes', status: 'inProgress' },
      { step: 'Write greeting', status: 'completed' },
      { step: 'Ship notes', status: 'pending' },
    ]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      todos: [
        { id: '1', content: 'Read notes', status: 'in_progress' },
        { id: '3', content: 'Ship notes', status: 'pending' },
      ],
    });
  });

  it('reports a new plan after the thread unloads and resumes', async () => {
    const { live, events, requests } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'completed' }, { step: 'Write greeting', status: 'completed' }]);
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 1, completedAt: 2 } });
    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      state: 'inactive', todos: [{ content: 'Read notes' }, { content: 'Write greeting' }],
    });

    await sendPrompt(live);
    expect(requests.filter((entry) => entry.method === 'thread/resume')).toHaveLength(2);
    steps(live, [
      { step: 'Read notes', status: 'completed' },
      { step: 'Write greeting', status: 'completed' },
      { step: 'Ship notes', status: 'pending' },
    ]);
    expect(todoSnapshots(events).at(-1)).toMatchObject({
      state: 'active', todos: [{ id: '3', content: 'Ship notes', status: 'pending' }],
    });
  });

  it('ignores a plan report whose turn has ended', async () => {
    const { live, events } = createHarness({ replay: false });
    await sendPrompt(live);
    steps(live, [{ step: 'Read notes', status: 'inProgress' }]);
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 1, completedAt: 2 } });
    const published = todoSnapshots(events).length;
    live.handleNotification('turn/plan/updated', { threadId: THREAD_ID, turnId: TURN_ID, plan: [{ step: 'Leftover', status: 'pending' }] });
    live.handleNotification('thread/status/changed', { threadId: THREAD_ID, status: { type: 'notLoaded' } });
    live.handleNotification('turn/plan/updated', { threadId: THREAD_ID, turnId: TURN_ID, plan: [{ step: 'Leftover', status: 'pending' }] });
    expect(todoSnapshots(events).slice(published)).toEqual([
      expect.objectContaining({
        state: 'inactive',
        todos: [expect.objectContaining({ content: 'Read notes' })],
      }),
    ]);
  });

  it('reports when a thread goes idle', async () => {
    const idle = [];
    const { live } = createHarness({ replay: false, onIdle: (sessionId, directory) => idle.push([sessionId, directory]) });
    await expect(live.whenIdle(SESSION_ID)).resolves.toBeUndefined();
    await sendPrompt(live);
    const waiting = live.whenIdle(SESSION_ID);
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 1, completedAt: 2 } });
    await waiting;
    expect(idle).toEqual([[SESSION_ID, DIRECTORY]]);
  });

  it('resumes an unloaded thread before reverting, and accepts a turn that is gone already', async () => {
    const { live, requests } = createHarness({ replay: false });
    await live.revertThread(SESSION_ID, DIRECTORY, TURN_ID);
    expect(requests.map((entry) => entry.method)).toEqual(['thread/resume', 'thread/revert']);
    expect(requests[0].params).toMatchObject({ threadId: THREAD_ID, excludeTurns: true });
    expect(requests[1]).toEqual({ method: 'thread/revert', params: { threadId: THREAD_ID, beforeTurnId: TURN_ID } });

    requests.length = 0;
    await live.revertThread(SESSION_ID, DIRECTORY, TURN_ID);
    expect(requests).toEqual([{ method: 'thread/revert', params: { threadId: THREAD_ID, beforeTurnId: TURN_ID } }]);

    const gone = createHarness({ replay: false, failures: { 'thread/revert': new JsonRpcError(`turn not found: ${TURN_ID}`, -32600) } });
    await expect(gone.live.revertThread(SESSION_ID, DIRECTORY, TURN_ID)).resolves.toBeUndefined();

    const broken = createHarness({ replay: false, failures: { 'thread/revert': new JsonRpcError('thread not loaded', -32600) } });
    await expect(broken.live.revertThread(SESSION_ID, DIRECTORY, TURN_ID)).rejects.toThrow('thread not loaded');
  });

  it('streams the continuation into a new message after compaction without republishing the earlier reply', async () => {
    const { live, events } = createHarness({ replay: false, now: () => 10_000 });
    await sendPrompt(live);
    const items = [
      { type: 'userMessage', id: 'user', clientId: MESSAGE_ID, content: [{ type: 'text', text: 'Continue' }] },
      { type: 'agentMessage', id: 'before', text: 'Before compaction' },
      { type: 'contextCompaction', id: 'compact' },
      { type: 'agentMessage', id: 'after', text: '' },
    ];
    for (const item of items.slice(0, 3)) {
      live.handleNotification('item/completed', { threadId: THREAD_ID, turnId: TURN_ID, item });
    }
    const before = live.liveRecords(SESSION_ID).find((record) => record.info.role === 'assistant');
    const earlierUpdates = () => payloads(events, 'message.updated').filter((event) => event.properties.info.id === before.info.id);
    const earlierCount = earlierUpdates().length;
    live.handleNotification('item/started', { threadId: THREAD_ID, turnId: TURN_ID, item: items[3] });
    const after = live.liveRecords(SESSION_ID).at(-1);
    expect(after.info.id).not.toBe(before.info.id);
    expect(earlierUpdates()).toHaveLength(earlierCount);

    live.handleNotification('item/agentMessage/delta', { threadId: THREAD_ID, turnId: TURN_ID, itemId: 'after', delta: 'After compaction' });
    expect(payloads(events, 'message.part.delta').at(-1).properties).toMatchObject({
      messageID: after.info.id, delta: 'After compaction',
    });
    items[3] = { ...items[3], text: 'After compaction' };
    live.handleNotification('item/completed', { threadId: THREAD_ID, turnId: TURN_ID, item: items[3] });
    expect(earlierUpdates()).toHaveLength(earlierCount);

    const history = projectCodexTurns({
      sessionId: SESSION_ID, threadId: THREAD_ID, cwd: DIRECTORY, threadModel: CONFIG.model,
      turns: [{ id: TURN_ID, status: 'completed', startedAt: 10, completedAt: 11, items }],
    });
    expect(history.map((record) => record.info.id)).toEqual(live.liveRecords(SESSION_ID).map((record) => record.info.id));
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: TURN_ID, status: 'completed', startedAt: 10, completedAt: 11 } });
  });

  it('compacts through the thread it resumes, and streams the compaction in as a turn', async () => {
    const { live, requests, events } = createHarness({ replay: false });
    await live.compact(SESSION_ID, DIRECTORY);
    expect(requests.map((entry) => entry.method)).toEqual(['thread/resume', 'thread/compact/start']);
    expect(requests[1].params).toEqual({ threadId: THREAD_ID });

    live.handleNotification('turn/started', { threadId: THREAD_ID, turn: { id: 'turn-compact', status: 'inProgress', startedAt: 1 } });
    live.handleNotification('item/completed', { threadId: THREAD_ID, turnId: 'turn-compact', item: { type: 'contextCompaction', id: 'item-compact' } });
    live.handleNotification('turn/completed', { threadId: THREAD_ID, turn: { id: 'turn-compact', status: 'completed', startedAt: 1, completedAt: 2 } });
    const statuses = payloads(events, 'session.status').map((payload) => payload.properties.status.type);
    expect(statuses).toEqual(['busy', 'idle']);
    const compaction = payloads(events, 'message.part.updated').map((payload) => payload.properties.part);
    expect(compaction).toEqual([expect.objectContaining({ type: 'compaction', messageID: `ncx_k_${THREAD_ID.replaceAll('-', '')}_item-compact` })]);
  });

  it('refuses a message id Codex cannot echo', async () => {
    const { live, requests } = createHarness({ replay: false });
    await expect(sendPrompt(live, { messageId: 'msg_1' })).rejects.toMatchObject({ code: 'NATIVE_INVALID_REQUEST' });
    expect(requests).toEqual([]);
  });
});
