import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNativeRelayRuntime } from './runtime.js';
import { parseRelayDecision } from './prompts.js';

const CONVERSATION_ID = 'ncv_11111111-1111-4111-8111-111111111111';
const DIRECTORY = '/tmp/relay-workspace';

const AGY = { model: { providerID: 'antigravity-native', modelID: 'gemini-3.5-pro' }, variant: 'high', label: 'AGY' };
const CODEX = { model: { providerID: 'codex-native', modelID: 'gpt-5.4' }, variant: 'high', label: 'Codex' };
const CLAUDE = { model: { providerID: 'claude-native', modelID: 'claude-opus-4-6' }, variant: 'high', label: 'Claude' };

const makeHarness = (dataDir, script) => {
  const records = [];
  const prompts = [];
  const published = [];
  const repliedQuestions = [];
  const aborts = [];
  const waiters = new Set();
  let relay;
  let stepIndex = 0;

  const notifyWaiters = () => {
    for (const waiter of [...waiters]) {
      if (waiter.predicate()) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };

  const catalog = {
    antigravity: { status: 'ok', models: [{ id: 'gemini-3.5-pro', efforts: ['low', 'medium', 'high'] }] },
    codex: { status: 'ok', models: [{ id: 'gpt-5.4', efforts: ['low', 'medium', 'high'] }] },
    claude: { status: 'ok', models: [{ id: 'claude-opus-4-6', efforts: ['low', 'medium', 'high'] }] },
  };

  const emitIdle = () => {
    relay.observeEvent(CONVERSATION_ID, {
      directory: DIRECTORY,
      payload: { id: `evt_${stepIndex}`, type: 'session.idle', properties: { sessionID: CONVERSATION_ID } },
    });
  };

  const emitError = (message, name = 'UnknownError') => {
    relay.observeEvent(CONVERSATION_ID, {
      directory: DIRECTORY,
      payload: { id: `evt_err_${stepIndex}`, type: 'session.error', properties: { sessionID: CONVERSATION_ID, error: { name, data: { message } } } },
    });
  };

  const conversations = {
    async getSession(id, directory) {
      return { id, directory, title: 'Relay test', metadata: { openchamber: { native: { backend: 'antigravity' } } } };
    },
    async loadMessages() {
      return { records: structuredClone(records), complete: true, cursor: null, metadataComplete: true };
    },
    async prompt(_id, request) {
      prompts.push(request);
      records.push({
        info: { id: request.messageID, sessionID: CONVERSATION_ID, role: 'user', time: { created: Date.now() }, agent: request.agent, model: request.model },
        parts: request.parts.map((part, idx) => ({ id: `${request.messageID}_p${idx}`, sessionID: CONVERSATION_ID, messageID: request.messageID, ...part })),
      });
      const current = script[stepIndex++];
      if (!current) return;
      if (current.throwError) throw current.throwError;
      if (current.manual) return;
      queueMicrotask(() => {
        if (current.planExit) {
          relay.interceptPlanExit(CONVERSATION_ID, current.planExit.id, current.planExit.plan);
        }
        if (current.question) {
          relay.observeEvent(CONVERSATION_ID, {
            directory: DIRECTORY,
            payload: {
              id: `evt_q_${stepIndex}`,
              type: 'question.asked',
              properties: { id: current.question.id, sessionID: CONVERSATION_ID, questions: [{ question: current.question.text, header: 'Clarify', options: [] }] },
            },
          });
          return;
        }
        if (current.error) {
          emitError(current.error);
          return;
        }
        if (current.reply !== undefined) {
          const replyId = `ncv_a_${stepIndex}`;
          records.push({
            info: {
              id: replyId, sessionID: CONVERSATION_ID, role: 'assistant', parentID: request.messageID,
              providerID: request.model.providerID, modelID: request.model.modelID, mode: request.agent, agent: request.agent,
              path: { cwd: DIRECTORY, root: DIRECTORY }, time: { created: Date.now(), completed: Date.now() },
            },
            parts: current.reply ? [{ id: `${replyId}_t0`, sessionID: CONVERSATION_ID, messageID: replyId, type: 'text', text: current.reply }] : [],
          });
        }
        emitIdle();
      });
    },
    async abort(id) { aborts.push(id); return true; },
    async replyQuestion(requestId, answers) { repliedQuestions.push({ requestId, answers }); },
    async catalogBackend(backend) { return catalog[backend]; },
    publishSession(id) {
      published.push(relay.snapshotFor(id));
      notifyWaiters();
    },
  };

  relay = createNativeRelayRuntime({
    filePath: path.join(dataDir, 'native-agents', 'relays.json'),
    conversations,
    settleRetryDelayMs: 0,
  });

  const waitUntil = (predicate) => {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => {
      waiters.add({ predicate, resolve });
    });
  };

  return { relay, records, prompts, published, repliedQuestions, aborts, emitIdle, emitError, waitUntil };
};

describe('parseRelayDecision', () => {
  it('parses the trailing decision marker with optional markdown wrappers', () => {
    expect(parseRelayDecision('Looks solid.\n\n**RELAY_DECISION: agree**')).toEqual({ decision: 'agree', body: 'Looks solid.' });
    expect(parseRelayDecision('Need fix A.\n`RELAY_DECISION: continue`')).toEqual({ decision: 'continue', body: 'Need fix A.' });
    const parsed = parseRelayDecision('Option A vs Option B.\nRELAY_DECISION: needs_user');
    expect(parsed.decision).toBe('needs_user');
    expect(parsed.needsUserReason).toContain('Option A vs Option B.');
    expect(parseRelayDecision('No marker here')).toEqual({ decision: null, body: 'No marker here' });
  });
});

describe('createNativeRelayRuntime', () => {
  let dataDir;
  const previousEnterprise = process.env.OPENCHAMBER_ENTERPRISE_MODE;

  beforeEach(async () => {
    delete process.env.OPENCHAMBER_ENTERPRISE_MODE;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-native-relay-'));
  });

  afterEach(async () => {
    if (previousEnterprise === undefined) delete process.env.OPENCHAMBER_ENTERPRISE_MODE;
    else process.env.OPENCHAMBER_ENTERPRISE_MODE = previousEnterprise;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('runs multi-round sequential relay across 2 models until consensus, then auto-synthesizes and executes in build mode', async () => {
    const harness = makeHarness(dataDir, [
      { reply: 'Initial AGY proposal v1' },
      { reply: 'Codex critique: missing edge case X\nRELAY_DECISION: continue' },
      { reply: 'AGY revision v2 addressing X\nRELAY_DECISION: continue' },
      { reply: 'Codex verified v2, looks complete\nRELAY_DECISION: agree' },
      { reply: '# Final Plan\n1. Step one\n2. Step two' },
      { manual: true },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_initial',
      parts: [{ type: 'text', text: 'Design feature Z' }],
      participants: [AGY, CODEX],
    });

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');

    expect(harness.prompts.map((p) => `${p.model.providerID}:${p.agent}:${p.relayMeta?.stage ?? 'initial'}`)).toEqual([
      'antigravity-native:plan:initial',
      'codex-native:plan:relaying',
      'antigravity-native:plan:relaying',
      'codex-native:plan:relaying',
      'antigravity-native:plan:synthesizing',
    ]);
    expect(harness.relay.snapshotFor(CONVERSATION_ID)?.round).toBe(2);
    expect(harness.relay.speaksFor(CONVERSATION_ID)).toBe(false);

    const exec = await harness.relay.execute(CONVERSATION_ID, {
      directory: DIRECTORY,
      model: CODEX.model,
      variant: 'high',
    });
    expect(exec.accepted).toBe(true);
    expect(harness.relay.snapshotFor(CONVERSATION_ID)).toBeUndefined();
    const buildPrompt = harness.prompts.at(-1);
    expect(buildPrompt.agent).toBe('build');
    expect(buildPrompt.model).toEqual(CODEX.model);
    expect(buildPrompt.instructions).toContain('# Final Plan');
  });

  it('requires all other participants in a 3-model relay to agree consecutively before synthesis', async () => {
    const harness = makeHarness(dataDir, [
      { reply: 'AGY draft' },
      { reply: 'Codex agrees\nRELAY_DECISION: agree' },
      { reply: 'Claude spots bug\nRELAY_DECISION: continue' },
      { reply: 'AGY fixes bug\nRELAY_DECISION: continue' },
      { reply: 'Codex agrees on fix\nRELAY_DECISION: agree' },
      { reply: 'Claude agrees on fix\nRELAY_DECISION: agree' },
      { reply: 'Final 3-model synthesized plan' },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_3m',
      parts: [{ type: 'text', text: 'Design 3-model architecture' }],
      participants: [AGY, CODEX, CLAUDE],
    });

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');
    expect(harness.prompts.map((p) => p.model.providerID)).toEqual([
      'antigravity-native',
      'codex-native',
      'claude-native',
      'antigravity-native',
      'codex-native',
      'claude-native',
      'antigravity-native',
    ]);
    expect(harness.relay.snapshotFor(CONVERSATION_ID)?.consecutiveAgrees).toBe(2);
  });

  it('intercepts intermediate plan-exit questions, preserves plan text fallback, and pauses on needs_user', async () => {
    const harness = makeHarness(dataDir, [
      { reply: '', planExit: { id: 'q_plan_1', plan: '<openchamber-plan-v1>\nAGY plan inside exit tool' } },
      { reply: 'Should we keep backward compatibility?\nRELAY_DECISION: needs_user' },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_planexit',
      parts: [{ type: 'text', text: 'Refactor storage' }],
      participants: [AGY, CODEX],
    });

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'paused_needs_user');
    expect(harness.repliedQuestions).toEqual([{ requestId: 'q_plan_1', answers: [['plan']] }]);
    expect(harness.relay.snapshotFor(CONVERSATION_ID)?.pauseReason).toContain('backward compatibility');
  });

  it('pauses on genuine non-plan clarification questions and resumes automatically once answered', async () => {
    const harness = makeHarness(dataDir, [
      { question: { id: 'q_user_1', text: 'Target PostgreSQL or SQLite?' } },
      { reply: 'Codex agrees\nRELAY_DECISION: agree' },
      { reply: 'Synthesized plan for SQLite' },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_q',
      parts: [{ type: 'text', text: 'Add persistence' }],
      participants: [AGY, CODEX],
    });

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'paused_needs_user');
    expect(harness.relay.snapshotFor(CONVERSATION_ID)?.pauseReason).toContain('SQLite');

    // User answers question, then the turn completes and emits session.idle.
    harness.relay.observeEvent(CONVERSATION_ID, {
      directory: DIRECTORY,
      payload: { id: 'evt_qr', type: 'question.replied', properties: { sessionID: CONVERSATION_ID, requestID: 'q_user_1' } },
    });
    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'proposing');
    harness.records.push({
      info: {
        id: 'ncv_a_resumed', sessionID: CONVERSATION_ID, role: 'assistant', parentID: 'ncv_u_q',
        providerID: AGY.model.providerID, modelID: AGY.model.modelID, mode: 'plan', agent: 'plan',
        path: { cwd: DIRECTORY, root: DIRECTORY }, time: { created: Date.now(), completed: Date.now() },
      },
      parts: [{ id: 'ncv_a_resumed_t0', sessionID: CONVERSATION_ID, messageID: 'ncv_a_resumed', type: 'text', text: 'SQLite proposal' }],
    });
    harness.emitIdle();

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');
    expect(harness.prompts).toHaveLength(3);
  });

  it('supports immediate synthesize mid-relay, stop + resume, skip on failure, and restart recovery', async () => {
    const harness = makeHarness(dataDir, [
      { manual: true },
      { reply: 'Early synthesized plan' },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_early',
      parts: [{ type: 'text', text: 'Build dashboard' }],
      participants: [AGY, CODEX],
    });
    expect(harness.relay.snapshotFor(CONVERSATION_ID)?.status).toBe('proposing');
    expect(harness.relay.speaksFor(CONVERSATION_ID)).toBe(true);

    // User clicks "Synthesize now" while proposing is still running.
    await harness.relay.synthesize(CONVERSATION_ID, DIRECTORY);
    expect(harness.aborts).toEqual([CONVERSATION_ID]);
    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');

    // Simulate failure + skip to next participant.
    const failHarness = makeHarness(dataDir, [
      { reply: 'AGY initial' },
      { error: 'Codex rate limit exceeded' },
      { reply: 'Claude agrees\nRELAY_DECISION: agree' },
      { reply: 'AGY agrees\nRELAY_DECISION: agree' },
      { reply: 'Synthesized after skip' },
    ]);
    await failHarness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_fail',
      parts: [{ type: 'text', text: 'Retry test' }],
      participants: [AGY, CODEX, CLAUDE],
    });
    await failHarness.waitUntil(() => failHarness.relay.snapshotFor(CONVERSATION_ID)?.status === 'failed');
    expect(failHarness.relay.snapshotFor(CONVERSATION_ID)?.error).toContain('rate limit');

    await failHarness.relay.resume(CONVERSATION_ID, { directory: DIRECTORY, action: 'skip' });
    await failHarness.waitUntil(() => failHarness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');

    // Simulate server restart while a relay is active: recovers cleanly as stopped.
    const restartHarness = makeHarness(dataDir, [{ manual: true }]);
    await restartHarness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_restart',
      parts: [{ type: 'text', text: 'Restart test' }],
      participants: [AGY, CODEX],
    });
    await restartHarness.relay.shutdown();

    const fresh = makeHarness(dataDir, []);
    await fresh.relay.load();
    const recovered = fresh.relay.snapshotFor(CONVERSATION_ID);
    expect(recovered?.status).toBe('stopped');
    expect(recovered?.pauseReason).toBe('interrupted_restart');
  });

  it('rejects duplicate participants and refuses mutations in enterprise mode', async () => {
    const harness = makeHarness(dataDir, []);
    await expect(harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_dup',
      parts: [{ type: 'text', text: 'Dup test' }],
      participants: [AGY, AGY],
    })).rejects.toThrow();

    process.env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    await expect(harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_ent',
      parts: [{ type: 'text', text: 'Enterprise test' }],
      participants: [AGY, CODEX],
    })).rejects.toMatchObject({ status: 403, code: 'enterprise_mode' });
  });

  it('aborts an in-flight prompt immediately on stop and awaits intercepted plan-exit settlement before switching models', async () => {
    let promptSignalAborted = false;
    let markFirstPromptEntered;
    const firstPromptEntered = new Promise((resolve) => { markFirstPromptEntered = resolve; });
    let markPlanExitRequested;
    const planExitRequested = new Promise((resolve) => { markPlanExitRequested = resolve; });
    let markThirdDispatched;
    const thirdDispatched = new Promise((resolve) => { markThirdDispatched = resolve; });
    let releasePlanExit;
    let planExitSettled = false;
    const dispatched = [];
    const records = [];
    let relay;
    const conversations = {
      async getSession(id, directory) {
        return { id, directory, title: 'Race test', metadata: { openchamber: { native: { backend: 'antigravity' } } } };
      },
      async loadMessages() {
        return { records: structuredClone(records), complete: true, cursor: null, metadataComplete: true };
      },
      async prompt(_id, request, signal) {
        dispatched.push({ providerID: request.model.providerID, planExitSettledAtDispatch: planExitSettled });
        records.push({
          info: { id: request.messageID, sessionID: CONVERSATION_ID, role: 'user', time: { created: Date.now() }, agent: request.agent, model: request.model },
          parts: request.parts.map((part, idx) => ({ id: `${request.messageID}_p${idx}`, sessionID: CONVERSATION_ID, messageID: request.messageID, ...part })),
        });
        if (dispatched.length === 1) {
          markFirstPromptEntered();
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              promptSignalAborted = true;
              reject(new Error('Aborted'));
            });
          });
        }
        if (dispatched.length === 2) {
          queueMicrotask(() => {
            relay.interceptPlanExit(CONVERSATION_ID, 'q_slow_exit', 'Plan body');
            relay.observeEvent(CONVERSATION_ID, {
              directory: DIRECTORY,
              payload: { id: 'evt_idle_slow', type: 'session.idle', properties: { sessionID: CONVERSATION_ID } },
            });
          });
        }
        if (dispatched.length === 3) {
          markThirdDispatched();
        }
      },
      async abort() { return true; },
      async replyQuestion() {
        markPlanExitRequested();
        await new Promise((resolve) => { releasePlanExit = resolve; });
        planExitSettled = true;
      },
      async catalogBackend(backend) {
        if (backend === 'antigravity') return { status: 'ok', models: [{ id: 'gemini-3.5-pro', efforts: ['high'] }] };
        return { status: 'ok', models: [{ id: 'gpt-5.4', efforts: ['high'] }] };
      },
      publishSession() {},
    };

    relay = createNativeRelayRuntime({
      filePath: path.join(dataDir, 'native-agents', 'relays.json'),
      conversations,
      settleRetryDelayMs: 0,
    });

    const startPromise = relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_hang',
      parts: [{ type: 'text', text: 'Slow handoff' }],
      participants: [AGY, CODEX],
    }).catch(() => null);

    await firstPromptEntered;
    const stopped = await relay.stop(CONVERSATION_ID, DIRECTORY);
    await startPromise;
    expect(promptSignalAborted).toBe(true);
    expect(stopped?.status).toBe('stopped');

    await relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_plan_race',
      parts: [{ type: 'text', text: 'Plan race' }],
      participants: [AGY, CODEX],
    });
    await planExitRequested;
    expect(dispatched).toHaveLength(2);
    releasePlanExit?.();
    await thirdDispatched;
    await relay.shutdown();
    expect(dispatched[2]?.providerID).toBe('codex-native');
    expect(dispatched[2]?.planExitSettledAtDispatch).toBe(true);
  });

  it('tightens review prompts and convergence instructions from Round 1 to Round 2 and Round 3+ and resets on user follow-up', async () => {
    const harness = makeHarness(dataDir, [
      { reply: 'Round 1 AGY proposal' },
      { reply: 'Round 1 Codex blocker\nRELAY_DECISION: continue' },
      { reply: 'Round 2 AGY revision\nRELAY_DECISION: continue' },
      { reply: 'Round 2 Codex second blocker\nRELAY_DECISION: continue' },
      { reply: 'Round 3 AGY converged revision\nRELAY_DECISION: agree' },
      { reply: '# Converged Final Plan' },
      { reply: 'Follow-up AGY proposal' },
      { reply: 'Follow-up Codex verified\nRELAY_DECISION: agree' },
      { reply: '# Updated Final Plan' },
    ]);

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_converge',
      parts: [{ type: 'text', text: 'Plan migration' }],
      participants: [AGY, CODEX],
    });

    await harness.waitUntil(() => harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute');

    const round1Review = harness.prompts[1];
    const round2Review = harness.prompts[2];
    const round3Review = harness.prompts[4];

    expect(round1Review?.parts[0]?.text).toContain('Round 1');
    expect(round1Review?.instructions).toContain('Anti-sycophancy rule');
    expect(round1Review?.instructions).toContain('Distinguish blocking defects');

    expect(round2Review?.parts[0]?.text).toContain('Round 2');
    expect(round2Review?.instructions).toContain('convergence discipline');
    expect(round2Review?.instructions).toContain('keep debating only blocking defects');

    expect(round3Review?.parts[0]?.text).toContain('Round 3 · Converge');
    expect(round3Review?.instructions).toContain('Convergence phase (Round 3)');
    expect(round3Review?.instructions).toContain('do NOT expand scope');
    expect(round3Review?.instructions).toContain('read-only discovery gate');

    await harness.relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_followup',
      parts: [{ type: 'text', text: 'Also include archive retention' }],
      participants: [AGY, CODEX],
    });

    await harness.waitUntil(() => (
      harness.relay.snapshotFor(CONVERSATION_ID)?.status === 'ready_to_execute'
      && harness.prompts.length >= 9
    ));

    const followUpFirstReview = harness.prompts[7];
    expect(followUpFirstReview?.parts[0]?.text).toContain('Round 4');
    expect(followUpFirstReview?.parts[0]?.text).not.toContain('Converge');
    expect(followUpFirstReview?.instructions).toContain('Anti-sycophancy rule');
  });

  it('refuses start while a relay is running without aborting or canceling the active turn', async () => {
    let signalAborted = false;
    let catalogCalls = 0;
    let relay;
    const conversations = {
      async getSession(id, directory) {
        return { id, directory, title: 'Busy start test', metadata: { openchamber: { native: { backend: 'antigravity' } } } };
      },
      async loadMessages() {
        return { records: [], complete: true, cursor: null, metadataComplete: true };
      },
      async prompt(_id, _request, signal) {
        signal?.addEventListener('abort', () => { signalAborted = true; });
      },
      async abort() {
        throw new Error('abort must not be called when start is refused');
      },
      async replyQuestion() {},
      async catalogBackend(backend) {
        catalogCalls += 1;
        if (backend === 'antigravity') return { status: 'ok', models: [{ id: 'gemini-3.5-pro', efforts: ['high'] }] };
        return { status: 'ok', models: [{ id: 'gpt-5.4', efforts: ['high'] }] };
      },
      publishSession() {},
    };
    relay = createNativeRelayRuntime({
      filePath: path.join(dataDir, 'native-agents', 'relays.json'),
      conversations,
      settleRetryDelayMs: 0,
    });

    const first = await relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_running_1',
      parts: [{ type: 'text', text: 'First turn' }],
      participants: [AGY, CODEX],
    });
    expect(first.status).toBe('proposing');
    const callsAfterFirst = catalogCalls;

    await expect(relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_running_2',
      parts: [{ type: 'text', text: 'Mid-relay message' }],
      participants: [AGY, CODEX],
    })).rejects.toMatchObject({ status: 409, code: 'NATIVE_RELAY_BUSY' });

    const current = relay.snapshotFor(CONVERSATION_ID);
    expect(current?.runId).toBe(first.runId);
    expect(current?.status).toBe('proposing');
    expect(signalAborted).toBe(false);
    expect(catalogCalls).toBe(callsAfterFirst);
    await relay.shutdown();
  });

  it('ignores a duplicate session.idle captured for an earlier step once the relay has advanced', async () => {
    const records = [];
    let promptCount = 0;
    let loadCount = 0;
    let markFirstLoadEntered;
    const firstLoadEntered = new Promise((resolve) => { markFirstLoadEntered = resolve; });
    let releaseFirstLoad;
    const firstLoadGate = new Promise((resolve) => { releaseFirstLoad = resolve; });
    let relay;
    const conversations = {
      async getSession(id, directory) {
        return { id, directory, title: 'Idle race test', metadata: { openchamber: { native: { backend: 'antigravity' } } } };
      },
      async loadMessages() {
        loadCount += 1;
        if (loadCount === 1) {
          markFirstLoadEntered();
          await firstLoadGate;
        }
        return { records: structuredClone(records), complete: true, cursor: null, metadataComplete: true };
      },
      async prompt(_id, request) {
        promptCount += 1;
        records.push({
          info: { id: request.messageID, sessionID: CONVERSATION_ID, role: 'user', time: { created: Date.now() }, agent: request.agent, model: request.model },
          parts: request.parts.map((part, idx) => ({ id: `${request.messageID}_p${idx}`, sessionID: CONVERSATION_ID, messageID: request.messageID, ...part })),
        });
        if (promptCount === 1) {
          // Step 1 finishes cleanly with a reply; step 2 has not replied yet.
          records.push({
            info: { id: 'ncv_a_step_1', sessionID: CONVERSATION_ID, role: 'assistant', parentID: request.messageID, time: { created: Date.now(), completed: Date.now() } },
            parts: [{ id: 'ncv_a_step_1_t0', sessionID: CONVERSATION_ID, messageID: 'ncv_a_step_1', type: 'text', text: 'Initial proposal' }],
          });
        }
      },
      async abort() { return true; },
      async replyQuestion() {},
      async catalogBackend(backend) {
        if (backend === 'antigravity') return { status: 'ok', models: [{ id: 'gemini-3.5-pro', efforts: ['high'] }] };
        return { status: 'ok', models: [{ id: 'gpt-5.4', efforts: ['high'] }] };
      },
      publishSession() {},
    };
    relay = createNativeRelayRuntime({
      filePath: path.join(dataDir, 'native-agents', 'relays.json'),
      conversations,
      settleRetryDelayMs: 0,
    });

    await relay.start(CONVERSATION_ID, {
      directory: DIRECTORY,
      messageID: 'ncv_u_step_1',
      parts: [{ type: 'text', text: 'Start relay' }],
      participants: [AGY, CODEX],
    });
    const emitIdle = (id) => relay.observeEvent(CONVERSATION_ID, {
      directory: DIRECTORY,
      payload: { id, type: 'session.idle', properties: { sessionID: CONVERSATION_ID } },
    });

    // First idle enters settleTurn and blocks on loadMessages while step 1 is still active.
    emitIdle('evt_idle_1');
    await firstLoadEntered;
    // A second idle arrives for step 1 before step 1 commits its advance to step 2.
    emitIdle('evt_idle_1_duplicate');
    releaseFirstLoad();
    await relay.shutdown();

    const current = relay.snapshotFor(CONVERSATION_ID);
    expect(promptCount).toBe(2);
    expect(current?.status).toBe('relaying');
    expect(current?.step).toBe(2);
    expect(current?.activeIndex).toBe(1);
  });
});
