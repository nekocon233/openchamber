import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeAntigravitySessionId } from '../ids.js';
import { antigravityPromptFingerprint } from '../prompt-parts.js';
import { createNativeRegistry } from '../registry.js';
import { createAntigravityStore } from './store.js';
import { captureAntigravityMeasurements } from './measurements.js';
import { readNativeStatistics } from '../stats.js';

const NATIVE_ID = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
const SESSION_ID = encodeAntigravitySessionId(NATIVE_ID);
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const setup = ({ confirmed = true } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-agy-store-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const directory = path.join(root, 'project');
  fs.mkdirSync(directory, { recursive: true });
  const filePath = path.join(root, 'registry.json');
  const registry = createNativeRegistry({ filePath });
  const entry = {
    backend: 'antigravity', nativeId: NATIVE_ID, directory,
    origin: 'openchamber', createdAt: 1,
    ...(confirmed ? { confirmedAt: 2 } : {}),
  };
  const writeSummary = (nativeId = NATIVE_ID, cwd = directory, parentId = '') => {
    fs.mkdirSync(home, { recursive: true });
    const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
    db.exec(`create table if not exists conversation_summaries (
      conversation_id text primary key, title text, preview text,
      last_modified_time text, workspace_uris text, parent_conversation_id text default ''
    )`);
    db.prepare('insert or replace into conversation_summaries values (?, ?, ?, ?, ?, ?)')
      .run(nativeId, 'Native title', 'Preview', '2026-10-01 12:00:00+00:00', JSON.stringify([pathToFileURL(cwd).href]), parentId);
    db.close();
  };
  const writeTranscript = (lines, nativeId = NATIVE_ID, trailingNewline = true, name = 'transcript.jsonl') => {
    const target = path.join(home, 'brain', nativeId, '.system_generated', 'logs');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, name), `${lines.join('\n')}${trailingNewline ? '\n' : ''}`);
  };
  return { root, home, directory, registry, entry, filePath, writeSummary, writeTranscript };
};

const step = (value) => JSON.stringify({ created_at: '2026-10-01T12:00:00Z', status: 'DONE', ...value });

describe('Antigravity native store', () => {
  it('excludes an already exported user step when SQLite catches up during a resumed prompt', () => {
    const { home, registry, writeTranscript } = setup();
    const conversations = path.join(home, 'conversations');
    fs.mkdirSync(conversations, { recursive: true });
    const db = new DatabaseSync(path.join(conversations, `${NATIVE_ID}.db`));
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL); INSERT INTO steps VALUES (799, 101)');
    const previous = step({ step_index: 800, type: 'USER_INPUT', content: 'Repeated text' });
    writeTranscript([previous]);
    const trace = createAntigravityStore({ registry, home }).acpTrace(NATIVE_ID);
    try {
      const beforePrompt = trace.lastIndex();
      writeTranscript([previous, step({ step_index: 803, type: 'USER_INPUT', content: 'Repeated text' }),
        step({ step_index: 806, type: 'PLANNER_RESPONSE', content: 'Current answer' })]);
      db.exec('INSERT INTO steps VALUES (800, 14)');
      expect(trace.firstIndex('user', beforePrompt)).toBe(803);
      expect(trace.firstIndex('planner', 803)).toBe(806);
      db.exec('INSERT INTO steps VALUES (803, 14), (805, 23), (807, 15)');
      expect(trace.firstIndex('planner', 803)).toBe(806);
      expect(trace.lastIndex()).toBe(807);
    } finally {
      trace.close();
      db.close();
    }
  });

  it('retains only the inherited prefix even after AGY writes new steps to the fork', async () => {
    const { home, directory, registry, entry, filePath, writeSummary, writeTranscript } = setup();
    await registry.registerSession(SESSION_ID, entry);
    const source = [step({ step_index: 0, type: 'USER_INPUT', content: 'Initial request' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Initial response', tool_calls: [{ name: 'schedule', args: {} }] }),
      step({ step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2` })];
    writeSummary();
    writeTranscript(source);
    const store = createAntigravityStore({ registry, home });
    const branch = '410d8822-277d-48ee-a2eb-42b5c19688dc';
    const branchId = encodeAntigravitySessionId(branch);
    const prefix = await store.forkSource(SESSION_ID, NATIVE_ID, directory);
    await registry.registerSession(branchId, { ...entry, nativeId: branch, confirmedAt: undefined, antigravityFork: prefix });
    expect(await store.loadHistory(branchId, branch, path.join(directory, 'other'))).toBeNull();
    writeSummary(branch);
    writeTranscript([...source, step({ step_index: 3, type: 'USER_INPUT', content: 'Original only' })]);
    const texts = (history) => history.records.flatMap((record) => record.parts.filter((part) => part.type === 'text').map((part) => part.text));
    expect(texts(await store.loadHistory(branchId, branch, directory))).toEqual(['Initial request', 'Initial response']);
    writeTranscript([step({ step_index: 3, type: 'USER_INPUT', content: 'Fork only' }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'Fork response' })], branch);
    const reopenedRegistry = createNativeRegistry({ filePath });
    const reopened = createAntigravityStore({ registry: reopenedRegistry, home });
    const branchHistory = await reopened.loadHistory(branchId, branch, directory);
    expect(texts(branchHistory)).toEqual(['Initial request', 'Initial response', 'Fork only', 'Fork response']);
    expect(branchHistory.records[1].parts.find((part) => part.tool === 'schedule')).toMatchObject({ state: { status: 'completed' } });
    expect(branchHistory.records.every((record) => record.info.sessionID === branchId)).toBe(true);
    expect(branchHistory.records[0].info.id).not.toBe((await reopened.loadHistory(SESSION_ID, NATIVE_ID, directory)).records[0].info.id);
    await reopenedRegistry.confirmSession(branchId);
    fs.rmSync(reopened.transcriptPath(branch));
    expect(await reopened.loadHistory(branchId, branch, directory)).toMatchObject({ metadataComplete: false, interactionSourceComplete: false });
    await expect(reopened.forkSource(branchId, branch, directory)).rejects.toThrow('transcript is missing');
  });

  it('counts native generations across roots, archives and children without counting child reports or checkpoints', async () => {
    const { home, directory, registry, entry, writeSummary, writeTranscript } = setup();
    await registry.registerSession(SESSION_ID, { ...entry, archivedAt: 5 });
    writeSummary();
    const child = '410d8822-277d-48ee-a2eb-42b5c19688dc';
    writeSummary(child, '/child/worktree', NATIVE_ID);
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Work' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 10, output_tokens: 7, thinking_tokens: 2, cache_read_tokens: 20 }),
      step({ step_index: 2, type: 'CHECKPOINT', content: 'Summary' }),
      step({ step_index: 3, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=now sender=${child} priority=HIGH content=Child report\n</SYSTEM_MESSAGE>` }),
    ]);
    writeTranscript([step({ step_index: 0, type: 'PLANNER_RESPONSE', input_tokens: 0, output_tokens: 0, thinking_tokens: 0 })], child);
    const store = createAntigravityStore({ registry, home });
    expect((await store.listStatisticsSessions()).sessions).toHaveLength(1);
    const query = { to: Date.parse('2026-10-02'), timezone: 'UTC', tools: 'none', directory };
    const result = (await readNativeStatistics({ query, scopeDirectories: [directory], backends: { antigravity: store } })).backends.antigravity;
    expect(result).toMatchObject({ status: 'ok', stats: { sessions: 1, subagents: 1, steps: 2,
      tokens: { input: 10, output: 5, reasoning: 2, cacheRead: 20, total: 37 }, coverage: { tokens: { known: 2, missing: 0 } },
    } });
  });

  it('keeps undated, missing and inconsistent usage unknown and reports malformed history as partial', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Work' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: undefined, input_tokens: 4, output_tokens: 6 }),
      step({ step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: 1, output_tokens: 2, thinking_tokens: 3 }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE' }),
      '{malformed',
    ]);
    const store = createAntigravityStore({ registry, home });
    const result = (await readNativeStatistics({ query: { to: Date.parse('2026-10-02'), timezone: 'UTC', tools: 'none' }, backends: { antigravity: store } })).backends.antigravity;
    expect(result).toMatchObject({ status: 'partial', stats: { steps: 3, tokens: { total: 10 },
      coverage: { tokens: { known: 1, missing: 2 }, reasoning: { known: 0, missing: 3 }, undated: 1, failedSessions: 1 },
      activity: [{ date: '2026-10-01', tokens: null, tokensComplete: false }],
    } });
    const aborted = AbortSignal.abort();
    await expect(store.loadStatistics(SESSION_ID, directory, { signal: aborted })).rejects.toThrow();
  });

  it('counts saved tool failures and unfinished work and uses only recorded duration intervals', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Work' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [
        { name: 'run_command', args: { CommandLine: 'background' } },
        { name: 'edit_file', args: { Path: '/sample', Target: 'before', Replacement: 'after' } },
        { name: 'read_file', args: { Path: '/sample' } },
      ] }),
      step({ step_index: 2, type: 'GENERIC', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2` }),
      step({ step_index: 3, type: 'GENERIC', status: 'INVALID', content: 'Rejected' }),
      step({ step_index: 4, type: 'GENERIC', status: 'RUNNING', content: 'Pending' }),
      step({ step_index: 5, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=now sender=${NATIVE_ID}/task-2 priority=HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 1.\n</SYSTEM_MESSAGE>` }),
      step({ step_index: 6, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'success' } }] }),
      step({ step_index: 7, type: 'GENERIC', content: 'Created At: 2026-10-01T12:00:00Z\nCompleted At: 2026-10-01T12:00:02Z\nCommand exited with code 0.' }),
    ]);
    const store = createAntigravityStore({ registry, home });
    const result = (await readNativeStatistics({ query: { to: Date.parse('2026-10-02'), timezone: 'UTC', tools: 'detail' }, backends: { antigravity: store } })).backends.antigravity;
    expect(result.stats.tools).toMatchObject({ mode: 'detail', totals: { calls: 4, succeeded: 1, failed: 2, unfinished: 1 },
      usage: expect.arrayContaining([{ name: 'bash', calls: 2, succeeded: 1, failed: 1, unfinished: 0, durationP50: 2000 }]),
    });
    expect((await store.loadStatistics(SESSION_ID, directory)).records.every((record) => record.parts.every((part) => part.type !== 'tool'))).toBe(true);
  });

  it('reads completed generation snapshots including tool calls without thinking', () => {
    const { registry, home, writeTranscript } = setup();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Work' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Complete thinking' }),
      step({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'RUNNING', thinking: 'Still changing' }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE', thinking: ' \n ' }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', thinking: 'Shortened', truncated_fields: ['thinking'] }),
    ]);
    const store = createAntigravityStore({ registry, home });
    expect(store.completedGenerations(NATIVE_ID).map((entry) => entry.step_index)).toEqual([1, 3, 4]);
  });

  it('reuses unchanged transcripts and picks up appends, partial lines and replacements', () => {
    const { registry, home, writeTranscript } = setup();
    const preview = path.join(home, 'brain', NATIVE_ID, '.system_generated', 'logs', 'transcript.jsonl');
    const reply = (stepIndex, content) => step({ step_index: stepIndex, type: 'PLANNER_RESPONSE', content });
    writeTranscript([reply(0, 'Preview')]);
    writeTranscript([reply(0, 'Complete')], NATIVE_ID, true, 'transcript_full.jsonl');
    const store = createAntigravityStore({ registry, home });
    const current = () => store.completedGenerations(NATIVE_ID).map((entry) => entry.content);
    const read = vi.spyOn(fs, 'readFileSync');
    try {
      expect(current()).toEqual(['Complete']);
      expect(read).toHaveBeenCalledTimes(2);
      expect(current()).toEqual(['Complete']);
      expect(read).toHaveBeenCalledTimes(2);

      fs.appendFileSync(preview, `${reply(1, 'Next')}\n${reply(2, 'Partial')}`);
      expect(current()).toEqual(['Complete', 'Next']);
      fs.appendFileSync(preview, '\n');
      expect(current()).toEqual(['Complete', 'Next', 'Partial']);

      const replacement = `${preview}.new`;
      fs.writeFileSync(replacement, `${reply(0, 'Rewritten')}\n`);
      fs.renameSync(replacement, preview);
      fs.unlinkSync(path.join(path.dirname(preview), 'transcript_full.jsonl'));
      expect(current()).toEqual(['Rewritten']);
    } finally {
      read.mockRestore();
    }
  });

  it('reads the compaction budget for the matching native generation', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Check the window' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Progress' }),
      step({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'Final reply' }),
    ]);
    fs.mkdirSync(path.join(home, 'conversations'));
    const db = new DatabaseSync(path.join(home, 'conversations', `${NATIVE_ID}.db`));
    db.exec('create table gen_metadata (idx integer primary key, data blob)');
    const insert = db.prepare('insert into gen_metadata values (?, ?)');
    // The generation counter differs from the trajectory step in field 2.
    insert.run(17, Buffer.from('0a0b4a0952070880642080a01f120102', 'hex'));
    insert.run(18, Buffer.from('0a0b4a0952070888272080803c12015b', 'hex'));
    insert.run(19, Buffer.from([0xff]));
    db.close();

    const store = createAntigravityStore({ registry, home });
    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    const replies = history.records.filter((record) => record.info.role === 'assistant');
    expect(replies[0].info.contextCompaction).toBeUndefined();
    expect(replies[1].info.contextCompaction).toEqual({ used: 12_800, threshold: 512_000 });
    expect(replies[1].info.contextWindow).toBeUndefined();
  });

  it.each([
    ['with a configured window', '1a07da010420c0843d', 1_000_000],
    ['without a configured window', '', undefined],
  ])('pairs custom API usage %s with that generation only', async (_name, customModel, window) => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Review the sample' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Finished', model: 'MODEL_GOOGLE_GEMINI_INTERNAL_BYOM',
        input_tokens: 11_000, cache_read_tokens: 227_990, output_tokens: 820 }),
    ]);
    fs.mkdirSync(path.join(home, 'conversations'));
    const db = new DatabaseSync(path.join(home, 'conversations', `${NATIVE_ID}.db`));
    db.exec('create table gen_metadata (idx integer primary key, data blob)');
    const insert = db.prepare('insert into gen_metadata values (?, ?)');
    // The local estimate is 1,166,546 / 934,464. Field 27 supplies the API model configuration.
    insert.run(17, Buffer.from(`0a0c4a0a520808d2994720c08439120101${customModel}`, 'hex'));
    insert.run(18, Buffer.from('0a0c4a0a520808d2994720c084391201021a07da010420c0843d', 'hex'));
    db.close();

    const store = createAntigravityStore({ registry, home });
    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    const reply = history.records.find((record) => record.info.role === 'assistant');
    expect(reply.info.tokens.total).toBe(239_810);
    expect(reply.info.metadata).toMatchObject({ nativeContextSource: 'provider' });
    expect(reply.info.contextWindow).toBe(window);
    expect(reply.info.contextCompaction).toBeUndefined();
  });

  it('projects only indexed direct-child reports and the indexed parent task', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    const child = '410d8822-277d-48ee-a2eb-42b5c19688dc';
    const stranger = '548ea2ac-3595-41f4-89a6-3f183cb940fb';
    const nested = '80ee3811-32f6-4c89-9770-ebd76509d824';
    const message = (sender, text) => '<SYSTEM_MESSAGE>\r\n[Message] timestamp=2026-10-01T12:00:00Z sender='
      + sender + ' priority=MESSAGE_PRIORITY_HIGH content=' + text + '\r\n</SYSTEM_MESSAGE>';
    writeSummary();
    writeSummary(child, '/child/worktree', NATIVE_ID);
    writeSummary(stranger);
    writeSummary(nested, directory, child);
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Investigate' }),
      step({ step_index: 1, type: 'SYSTEM_MESSAGE', content: message(child, 'Direct child report') }),
      step({ step_index: 2, type: 'SYSTEM_MESSAGE', content: message(stranger, 'Unrelated report') }),
      step({ step_index: 3, type: 'SYSTEM_MESSAGE', content: message(nested, 'Nested report for another parent') }),
    ]);
    writeTranscript([
      step({ step_index: 0, type: 'SYSTEM_MESSAGE', content: message(NATIVE_ID, 'Inspect the tests') }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Inspect fixtures', content: 'Child answer' }),
    ], child);
    const store = createAntigravityStore({ registry, home });
    const parent = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(parent.records).toHaveLength(2);
    expect(parent.records[1].parts[0].text).toBe('Direct child report');
    expect(parent.childSessions).toMatchObject([{ id: 'nag_' + child, directory }]);
    const history = await store.loadHistory('nag_' + child, child, directory);
    expect(history.records[0].parts[0].text).toBe('Inspect the tests');
    expect(history.records[1].parts.map((part) => part.type)).toEqual(['reasoning', 'text']);

    // Unreadable child metadata preserves readable history and its partial flag.
    const db = new DatabaseSync(path.join(home, 'conversation_summaries.db'));
    db.prepare('update conversation_summaries set last_modified_time = null where conversation_id = ?').run(child);
    db.close();
    const partial = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(partial.metadataComplete).toBe(false);
    expect(partial.records.map((record) => record.info.role)).toEqual(['user']);
    expect(partial.records[0].parts[0].text).toBe('Investigate');
  });

  it('reads the native index after a concurrent CLI writer commits', async () => {
    const { home, registry, entry, directory, writeSummary } = setup();
    writeSummary();
    await registry.registerSession(SESSION_ID, entry);
    const database = path.join(home, 'conversation_summaries.db');
    const writer = spawn(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN EXCLUSIVE');
      process.stdout.write('locked\\n');
      setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);
    `, database], { stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = once(writer, 'exit');
    await once(writer.stdout, 'data');
    const immediate = new DatabaseSync(database, { readOnly: true });
    try {
      expect(() => immediate.prepare('select * from conversation_summaries').all()).toThrow('locked');
      const store = createAntigravityStore({ registry, home });
      expect((await store.getSession(SESSION_ID, NATIVE_ID, directory)).id).toBe(SESSION_ID);
    } finally {
      immediate.close();
      await exited;
    }
  });
  it('keeps stream-only reasoning and text timing across registry and backend restart', async () => {
    const { home, registry, entry, filePath, directory, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Work' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Answer', input_tokens: 100, output_tokens: 20, cache_read_tokens: 200 }),
    ]);
    await registry.registerSession(SESSION_ID, entry);
    const sentAt = Date.parse('2026-10-01T12:00:00Z') + 529;
    const send = { messageId: 'accepted', sentAt, providerID: 'antigravity-native', modelID: 'test', agent: 'build', antigravity: { stepIndex: 0 } };
    await registry.recordSend(SESSION_ID, send);
    const initial = await createAntigravityStore({ registry, home }).loadHistory(SESSION_ID, NATIVE_ID, directory);
    const live = structuredClone(initial.records[1]);
    live.info.tokens = { total: 320, input: 100, output: 5, reasoning: 15, cache: { read: 200, write: 0 } };
    live.info.time.completed = sentAt + 5000;
    live.parts[0].time = { start: sentAt + 3000, end: sentAt + 4800 };
    const measurements = captureAntigravityMeasurements([live], send.messageId);
    // Older saved measurements that omitted cache_read_tokens from total still restore the full window.
    measurements.records[0].tokens.total = 120;
    await registry.recordSend(SESSION_ID, { ...send, antigravity: { ...send.antigravity, measurements } });
    const restarted = createAntigravityStore({ registry: createNativeRegistry({ filePath }), home });
    const restored = await restarted.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(restored.records[1]).toEqual(live);
    // Damaged optional measurements do not erase a valid send or native history.
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    state.sends[SESSION_ID][0].antigravity.measurements = { version: 99 };
    fs.writeFileSync(filePath, JSON.stringify(state));
    const fallback = await createAntigravityStore({ registry: createNativeRegistry({ filePath }), home }).loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(fallback.records[0].info.id).toBe(send.messageId);
    expect(fallback.records[1].info.tokens).toMatchObject({ output: 20, reasoning: 0 });
  });

  it.each([
    { status: 'RUNNING' },
    { content: '' },
    { error: 'Generation failed' },
    { truncated_fields: ['content'] },
    { truncated_fields: ['tool_calls'] },
    { truncated_fields: ['error'] },
    { tool_calls: [{ name: 'read_file', args: { Path: '/repo/file' } }] },
  ])('rejects an incomplete final response as recovery evidence: %j', (extra) => {
    const { home, registry, writeTranscript } = setup();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Continue' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Retained response', ...extra }),
    ]);
    expect(createAntigravityStore({ registry, home }).finalResponse(NATIVE_ID, 0)).toBeNull();
  });

  it('never borrows another turn or an unbound step to establish a final response', () => {
    const { home, registry, writeTranscript } = setup();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Earlier request' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Earlier response' }),
      step({ step_index: 2, type: 'USER_INPUT', content: 'New request' }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'New response' }),
      step({ step_index: 4, type: 'EPHEMERAL_MESSAGE', content: 'Transient status' }),
    ]);
    const store = createAntigravityStore({ registry, home });
    expect(store.finalResponse(NATIVE_ID, 0)).toBeNull();
    expect(store.finalResponse(NATIVE_ID, 1)).toBeNull();
    expect(store.finalResponse(NATIVE_ID, null)).toBeNull();
    expect(store.finalResponse(NATIVE_ID, 2)).toMatchObject({ step_index: 3, content: 'New response' });
  });

  it.each(['{invalid-record}', step({ step_index: 2, type: 'UNKNOWN_NATIVE_STEP' })])('withholds recovery evidence from incomplete native history: %s', (tail) => {
    const { home, registry, writeTranscript } = setup();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Continue' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Retained response' }),
      tail,
    ]);
    expect(createAntigravityStore({ registry, home }).finalResponse(NATIVE_ID, 0)).toBeNull();
  });

  it('withholds decision authority when a transcript loses a complete record', async () => {
    const { home, directory, registry, entry, writeSummary, writeTranscript } = setup();
    writeSummary();
    await registry.registerSession(SESSION_ID, entry);
    await registry.recordSend(SESSION_ID, { messageId: 'nag_u_question', providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'plan', sentAt: 1, antigravity: { stepIndex: 0, completion: { outcome: 'success', time: 2 } } });
    const rows = [
      step({ step_index: 0, type: 'USER_INPUT', content: 'Ask a question' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Scope?', options: ['File', 'Module'], is_multi_select: false }] } }] }),
      step({ step_index: 2, type: 'GENERIC', content: 'A1: User Skipped' }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'Waiting for your answer.' }),
    ];
    writeTranscript(rows, NATIVE_ID, true, 'transcript_full.jsonl');
    const store = createAntigravityStore({ registry, home });
    expect((await store.loadHistory(SESSION_ID, NATIVE_ID, directory)).interactionProposal?.questions[0].question).toBe('Scope?');
    writeTranscript([...rows, '{invalid-record}'], NATIVE_ID, true, 'transcript_full.jsonl');
    const partial = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(partial.interactionSourceComplete).toBe(false);
    expect(partial.interactionProposal).toBeNull();
    expect(partial.records.some((record) => record.parts.some((part) => part.type === 'tool' && part.tool === 'question'))).toBe(true);
    expect(partial.metadataComplete).toBe(false);
  });
  it.each(['true', 'null', '"quoted"', '{"setting":false}'])('reads literal %s identically from native full and encoded preview arguments', async (value) => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    const args = { Path: path.join(directory, 'file.txt'), Target: value, Replacement: value };
    const lines = (input) => [
      step({ step_index: 0, type: 'USER_INPUT', content: 'Edit' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: input }] }),
      step({ step_index: 2, type: 'GENERIC', content: 'Made one replacement' }),
    ];
    writeTranscript(lines(args), NATIVE_ID, true, 'transcript_full.jsonl');
    writeTranscript(lines(Object.fromEntries(Object.entries(args).map(([key, value]) => [key, JSON.stringify(value)]))));
    const store = createAntigravityStore({ registry, home });
    const full = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(full.records[1].parts[0].state.input).toEqual({ filePath: args.Path, oldString: value, newString: value });
    fs.rmSync(path.join(home, 'brain', NATIVE_ID, '.system_generated', 'logs', 'transcript_full.jsonl'));
    const preview = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(preview.records[1].parts[0].state.input).toEqual(full.records[1].parts[0].state.input);
  });

  it('restores read-only background outcomes and reads bounded native output after a restart', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Build' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"build"', toolSummary: '"Build the app"' } }] }),
      step({ step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: build` }),
      step({ step_index: 3, type: 'SYSTEM_MESSAGE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-10-31T02:01:00Z sender=${NATIVE_ID}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${NATIVE_ID}/task-2" finished with result:\nCommand exited with code 2.\nShort output\nLog: file:///ignored/path\n</SYSTEM_MESSAGE>`, truncated_fields: ['content'] }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"test"' } }] }),
      step({ step_index: 5, type: 'GENERIC', status: 'RUNNING', created_at: undefined, content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-5\nTask Description: test` }),
    ]);
    const store = createAntigravityStore({ registry, home });
    const snapshot = await store.taskSnapshot(SESSION_ID, NATIVE_ID, directory);
    expect(snapshot).toMatchObject({ state: 'history', tasks: [
      { description: 'Build the app', status: 'failed', active: false, canStop: false },
      { description: 'test', status: 'unknown', active: false, canStop: false },
    ] });
    const id = `${NATIVE_ID}_task-2`;
    expect(snapshot.tasks[1].startedAt).toBeUndefined();
    expect(await store.taskOutput(SESSION_ID, NATIVE_ID, directory, id, snapshot.generation)).toMatchObject({ state: 'ready', truncated: true });
    const taskRoot = path.join(home, 'brain', NATIVE_ID, '.system_generated', 'tasks');
    fs.mkdirSync(taskRoot, { recursive: true });
    fs.writeFileSync(path.join(taskRoot, 'task-2.log'), `${'x'.repeat(300_000)}\nfull result`);
    const restarted = createAntigravityStore({ registry, home });
    const output = await restarted.taskOutput(SESSION_ID, NATIVE_ID, directory, id, snapshot.generation);
    expect(output.state).toBe('ready');
    expect(output.truncated).toBe(true);
    expect(Buffer.byteLength(output.text)).toBe(256 * 1024);
    expect(output.text.endsWith('full result')).toBe(true);
    expect(await restarted.taskOutput(SESSION_ID, NATIVE_ID, directory, '../private', snapshot.generation)).toEqual({ state: 'unavailable', reason: 'not_recorded' });
    expect(await restarted.taskOutput(SESSION_ID, NATIVE_ID, directory, id, 'another-session')).toEqual({ state: 'unavailable', reason: 'query_closed' });
    expect(await restarted.taskSnapshot(SESSION_ID, NATIVE_ID, path.join(directory, 'other'))).toBeNull();
    fs.rmSync(path.join(taskRoot, 'task-2.log'));
    const outside = path.join(home, 'private-output');
    fs.writeFileSync(outside, 'must stay outside the task response');
    fs.symlinkSync(outside, path.join(taskRoot, 'task-2.log'));
    expect(await restarted.taskOutput(SESSION_ID, NATIVE_ID, directory, id, snapshot.generation)).toEqual({ state: 'unavailable', reason: 'unreadable' });
  });

  it('shows a native schedule receipt as a successful dispatch and a separate read-only task', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Schedule a follow-up' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'schedule', args: {} }] }),
      step({ step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\nTask Description: Follow-up` }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'The follow-up was scheduled.' }),
    ]);
    const store = createAntigravityStore({ registry, home });
    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records.flatMap(({ parts }) => parts).find((part) => part.type === 'tool' && part.tool === 'schedule'))
      .toMatchObject({ state: { status: 'completed', output: expect.stringContaining('/task-2') } });
    expect(await store.taskSnapshot(SESSION_ID, NATIVE_ID, directory)).toMatchObject({ state: 'history', tasks: [
      { type: 'schedule', description: 'Follow-up', status: 'unknown', active: false, canStop: false },
    ] });
  });

  it('restores complete text, arguments and compaction from the full native log', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    const user = step({ step_index: 0, type: 'USER_INPUT', content: 'Review the project' });
    writeTranscript([
      user,
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Replacement: 'short preview' } }], truncated_fields: ['tool_calls'] }),
      step({ step_index: 2, type: 'GENERIC', content: 'short preview', truncated_fields: ['content'] }),
      step({ step_index: 3, type: 'CHECKPOINT', content: 'short summary', truncated_fields: ['content'] }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'short answer', truncated_fields: ['content'] }),
    ]);
    writeTranscript([
      user,
      step({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Replacement: 'complete replacement' } }] }),
      step({ step_index: 2, type: 'GENERIC', content: 'Complete edit output' }),
      step({ step_index: 3, type: 'CHECKPOINT', content: 'Complete compaction summary' }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'Complete final answer', input_tokens: 15, output_tokens: 8 }),
    ], NATIVE_ID, true, 'transcript_full.jsonl');
    const store = createAntigravityStore({ registry, home });
    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records[1].parts[0].state).toMatchObject({ input: { Replacement: 'complete replacement' }, output: 'Complete edit output' });
    expect(history.records[1].parts[0].state.metadata.nativeOutputTruncated).toBeUndefined();
    expect(history.records[2].info.summary).toBe('Complete compaction summary');
    expect(history.records[3].parts[0]).toMatchObject({ text: 'Complete final answer' });
    expect(history.records[3].parts[0].metadata).toBeUndefined();
    expect(store.finalResponse(NATIVE_ID, 0)).toMatchObject({ content: 'Complete final answer', usage: { input_tokens: 15, output_tokens: 8 } });
  });

  it('fills malformed and still-appending full steps from the preview without losing complete full steps', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    const user = step({ step_index: 0, type: 'USER_INPUT', content: 'hello' });
    writeTranscript([
      user,
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'short', truncated_fields: ['content'] }),
      step({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'Preview recovery' }),
      step({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'Latest preview', truncated_fields: ['content'] }),
    ]);
    writeTranscript([
      user, step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Complete earlier answer' }),
      'not-json', '{"step_index":3',
    ], NATIVE_ID, false, 'transcript_full.jsonl');
    const history = await createAntigravityStore({ registry, home }).loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records.map((record) => record.parts[0].text)).toEqual(['hello', 'Complete earlier answer', 'Preview recovery', 'Latest preview']);
    expect(history.records.at(-1).parts[0].metadata.nativeOutputTruncated).toBe(true);
    expect(history.metadataComplete).toBe(false);
  });

  it('reads a full-only session and reports an unreadable full log instead of silently using its preview', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    const entries = [step({ step_index: 0, type: 'USER_INPUT', content: 'hello' }), step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Full answer' })];
    writeTranscript(entries, NATIVE_ID, true, 'transcript_full.jsonl');
    const store = createAntigravityStore({ registry, home });
    expect((await store.loadHistory(SESSION_ID, NATIVE_ID, directory)).records.at(-1).parts[0].text).toBe('Full answer');
    writeTranscript(entries);
    const target = path.join(home, 'brain', NATIVE_ID, '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.rmSync(target);
    fs.mkdirSync(target);
    await expect(store.loadHistory(SESSION_ID, NATIVE_ID, directory)).rejects.toMatchObject({ code: 'NATIVE_ANTIGRAVITY_HISTORY_UNAVAILABLE' });
  });

  it('keeps readable records when another transcript line is malformed or unknown', async () => {
    const { home, directory, registry, entry, writeSummary, writeTranscript } = setup();
    await registry.registerSession(SESSION_ID, entry);
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>hello</USER_REQUEST>' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'world', tool_calls: [] }),
      'not-json',
      step({ step_index: 2, type: 'FUTURE_STEP' }),
      '{"step_index":',
    ], NATIVE_ID, false);
    const store = createAntigravityStore({ registry, home, now: () => 1000 });
    const history = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records.map((record) => record.info.role)).toEqual(['user', 'assistant']);
    expect(history.records[0].info.id).toBe(`nag_u_${NATIVE_ID.replaceAll('-', '')}_0`);
    expect(history.records[1].parts[0].text).toBe('world');
    expect(history.metadataComplete).toBe(false);
    expect((await store.listRootSessions(directory)).map((record) => record.id)).toEqual([SESSION_ID]);
  });

  it('recovers a client id from an accepted send once, then persists the binding', async () => {
    const { home, directory, registry, entry, filePath, writeSummary, writeTranscript } = setup();
    await registry.registerSession(SESSION_ID, entry);
    const content = '<USER_REQUEST>\nhello\n\n<openchamber-instructions>\nrules\n</openchamber-instructions>\n</USER_REQUEST>';
    const messageId = 'nag_u_00112233-4455-4677-8899-aabbccddeeff';
    await registry.recordSend(SESSION_ID, {
      messageId, providerID: 'antigravity-native', modelID: 'gemini-test-high', agent: 'build', sentAt: 3,
      antigravity: { fingerprint: antigravityPromptFingerprint(content) },
    });
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'reply', tool_calls: [] }),
    ]);
    const first = createAntigravityStore({ registry: createNativeRegistry({ filePath }), home });
    const history = await first.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records[0].info.id).toBe(messageId);
    expect(history.records[0].parts[0].text).toBe('hello');
    const second = createAntigravityStore({ registry: createNativeRegistry({ filePath }), home });
    expect((await second.loadHistory(SESSION_ID, NATIVE_ID, directory)).records[0].info.id).toBe(messageId);
    expect((await createNativeRegistry({ filePath }).sendRecords(SESSION_ID)).get(messageId).antigravity.stepIndex).toBe(0);
  });

  it('distinguishes an unwritten new session from a missing confirmed transcript', async () => {
    const { home, directory, registry, entry, writeSummary } = setup({ confirmed: false });
    await registry.registerSession(SESSION_ID, entry);
    writeSummary();
    const store = createAntigravityStore({ registry, home });
    expect((await store.loadHistory(SESSION_ID, NATIVE_ID, directory)).records).toEqual([]);
    await registry.confirmSession(SESSION_ID);
    await expect(store.loadHistory(SESSION_ID, NATIVE_ID, directory)).rejects.toMatchObject({ code: 'NATIVE_ANTIGRAVITY_HISTORY_UNAVAILABLE' });
  });

  it('filters native roots to their own workspace', async () => {
    const { home, directory, registry, writeSummary } = setup();
    writeSummary();
    writeSummary('01a0d2a6-b55b-7162-a837-c62053537e00', path.join(directory, 'other'));
    const store = createAntigravityStore({ registry, home });
    expect((await store.listRootSessions(directory)).map((record) => record.id)).toEqual([SESSION_ID]);
    expect(await store.getSession(SESSION_ID, NATIVE_ID, path.join(directory, 'other'))).toBeNull();
    expect(await store.sessionExists(SESSION_ID, NATIVE_ID)).toBe(true);
    expect(await store.sessionExists(SESSION_ID, NATIVE_ID, path.join(directory, 'other'))).toBe(false);
  });

  it('reads children and nested children in the root workspace without listing them as roots', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    const childId = '01a0d2a6-b55b-7162-a837-c62053537e00';
    const nestedId = '01a0d2a6-b55b-7162-a837-c62053537e01';
    writeSummary();
    writeSummary(childId, path.join(directory, 'worktree'), NATIVE_ID);
    writeSummary(nestedId, path.join(directory, 'nested'), childId);
    for (const id of [NATIVE_ID, childId, nestedId]) writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'Inspect files' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'Findings' }),
    ], id);
    const store = createAntigravityStore({ registry, home });
    const first = await store.loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(first.childSessions).toMatchObject([{ id: `nag_${childId}`, parentID: SESSION_ID, directory }]);
    expect((await store.listRootSessions(directory)).map((r) => r.id)).toEqual([SESSION_ID]);
    expect((await store.loadHistory(`nag_${childId}`, childId, directory)).childSessions).toMatchObject([
      { id: `nag_${nestedId}`, parentID: `nag_${childId}`, directory },
    ]);
    expect(await store.getSession(`nag_${childId}`, childId, path.join(directory, 'unrelated'))).toBeNull();
    expect((await store.getSession(`nag_${nestedId}`, nestedId, directory)).metadata.openchamber.native.activityKnown).toBe(false);
    writeSummary(childId, directory, nestedId);
    await expect(store.getSession(`nag_${childId}`, childId, directory)).rejects.toMatchObject({ code: 'NATIVE_ANTIGRAVITY_HISTORY_UNAVAILABLE' });
  });

  it('keeps current transcript usage and exposes native tool truncation without dropping the output', async () => {
    const { home, directory, registry, writeSummary, writeTranscript } = setup();
    writeSummary();
    writeTranscript([
      step({ step_index: 0, type: 'USER_INPUT', content: 'read' }),
      step({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 20, output_tokens: 3, cache_read_tokens: 7,
        tool_calls: [{ name: 'read_file', args: {} }] }),
      step({ step_index: 2, type: 'GENERIC', content: 'Retained output', truncated_fields: ['content'] }),
      step({ step_index: 3, type: 'CHECKPOINT', content: 'Native summary' }),
      step({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'Final answer', usage: { input_tokens: 5, output_tokens: 2 } }),
    ]);
    const history = await createAntigravityStore({ registry, home }).loadHistory(SESSION_ID, NATIVE_ID, directory);
    expect(history.records[1].info.tokens).toMatchObject({ input: 20, output: 3, cache: { read: 7 }, total: 30 });
    expect(history.records[1].parts[0].state).toMatchObject({ output: 'Retained output', metadata: { nativeOutputTruncated: true } });
    expect(history.records[2].info).toMatchObject({ role: 'compaction', summary: 'Native summary' });
    expect(history.records[3].info.tokens).toMatchObject({ input: 5, output: 2 });
  });
});
