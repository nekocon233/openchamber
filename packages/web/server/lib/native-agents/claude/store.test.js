import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNativeCommandChanges } from '../command-changes.js';
import { createNativeRegistry } from '../registry.js';
import { createClaudeSessionStore } from './store.js';

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const DIRECTORY = '/work/project';
const TERMINAL_UUID = '11111111-1111-4111-8111-111111111111';
const OPENCHAMBER_UUID = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
const TASK_TOOL_USE = 'toolu_01VAnMEDHHeuo92ZtfbaNtwQ';
const REWIND_UUID = '33333333-3333-4333-8333-333333333333';
const POISON_UUID = '66666666-6666-4666-8666-666666666666';
// A transcript the CLI left with state records only: no entry to date, no message.
const GHOST_UUID = '77777777-7777-4777-8777-777777777777';
// No createdAt, but the first page proves it has a conversation.
const UNDATED_UUID = '88888888-8888-4888-8888-888888888888';
const UNREADABLE_UUID = '99999999-9999-4999-8999-999999999999';
// A chain holding a real Tool Search reference, a text mention of the type
// string (not a block), and a sidechain reference a root resume never replays.
const poisonedChain = [
  { type: 'user', uuid: 'p-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'tool_reference', tool_name: 'Monitor' }] }] } },
  { type: 'user', uuid: 'p-2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'output mentioning {"type":"tool_reference"} as text' }] } },
  { type: 'assistant', uuid: 'p-3', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: [{ type: 'tool_reference', tool_name: 'WebFetch' }] }] } },
  { type: 'assistant', uuid: 'p-4', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning', signature: 'sig' }, { type: 'tool_use', id: 'toolu_4', name: 'Bash', input: {} }] } },
  { type: 'assistant', uuid: 'p-5', message: { role: 'assistant', content: [{ type: 'text', text: 'A text mention of openchamber-responses: is not a carrier.' }, { type: 'redacted_thinking', data: 'foreign-provider-state' }] } },
];
const PROMPT_1 = '44444444-4444-4444-8444-444444444441';
const PROMPT_2 = '44444444-4444-4444-8444-444444444442';
const PROMPT_3 = '44444444-4444-4444-8444-444444444443';
// A conversation chain as getSessionMessages returns it: prompts, replies,
// and a tool result, which is a user entry too.
const rewindChain = [
  { type: 'user', uuid: PROMPT_1 },
  { type: 'assistant', uuid: 'reply-1' },
  { type: 'user', uuid: PROMPT_2 },
  { type: 'assistant', uuid: 'reply-2' },
  { type: 'user', uuid: 'tool-result-2' },
  { type: 'user', uuid: PROMPT_3 },
  { type: 'assistant', uuid: 'reply-3' },
];
const AGENT_ID = 'a6f8a95b426077fd7';

// The raw transcript entries that carry structured tool results, as
// importSessionToStore hands them over.
const rawToolResultEntries = () => fixture('haiku-tools.live-frames.json')
  .filter((frame) => frame.type === 'user' && frame.tool_use_result !== undefined)
  .map((frame) => ({ type: 'user', uuid: frame.uuid, toolUseResult: frame.tool_use_result }));

const directories = [];
afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const createHarness = async ({ importFails = false, replayChain = poisonedChain, connections = null } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-claude-store-'));
  directories.push(dir);
  const registry = createNativeRegistry({ filePath: path.join(dir, 'registry.json') });
  await registry.registerSession(`ncl_${OPENCHAMBER_UUID}`, {
    backend: 'claude', nativeId: OPENCHAMBER_UUID, directory: DIRECTORY, origin: 'openchamber', createdAt: 1, title: 'Named in OpenChamber',
  });
  const calls = { getSessionMessages: 0, imports: [], forks: [] };
  const infos = new Map([
    [TERMINAL_UUID, { sessionId: TERMINAL_UUID, summary: 'Terminal work', lastModified: 2000, fileSize: 10, createdAt: 1000, customTitle: 'Terminal work' }],
    [OPENCHAMBER_UUID, { sessionId: OPENCHAMBER_UUID, summary: 'Tool workflow', lastModified: 3000, fileSize: 24802, createdAt: 2500 }],
  ]);
  const messages = new Map([
    [OPENCHAMBER_UUID, fixture('haiku-tools.session-messages.json')],
    [REWIND_UUID, rewindChain],
    [POISON_UUID, replayChain],
  ]);
  const subagentMessages = [{
    type: 'user',
    uuid: 'sub-1',
    parent_tool_use_id: TASK_TOOL_USE,
    parent_agent_id: null,
    timestamp: '2026-09-24T09:00:49.252Z',
    message: { role: 'user', content: 'Run wc -l notes.txt' },
  }];
  const sdk = {
    listSessions: async ({ includeProgrammatic }) => (
      includeProgrammatic === false
        ? [...infos.values()].filter((info) => info.sessionId !== OPENCHAMBER_UUID)
        : [...infos.values()]
    ),
    getSessionInfo: async (sessionId) => infos.get(sessionId),
    getSessionMessages: async (sessionId) => {
      calls.getSessionMessages += 1;
      if (sessionId === UNREADABLE_UUID) throw new Error('transcript unreadable');
      return messages.get(sessionId) ?? [];
    },
    forkSession: async (sessionId, options) => {
      calls.forks.push({ sessionId, options });
      return { sessionId: '55555555-5555-4555-8555-555555555555' };
    },
    listSubagents: async (sessionId) => (sessionId === OPENCHAMBER_UUID ? [AGENT_ID] : []),
    getSubagentMessages: async () => subagentMessages,
    importSessionToStore: async (sessionId, target, options) => {
      calls.imports.push({ sessionId, options });
      if (importFails) throw new Error('transcript unreadable');
      await target.append({ projectKey: 'work-project', sessionId }, rawToolResultEntries());
    },
  };
  const store = createClaudeSessionStore({ loadSdk: async () => sdk, registry, connections });
  return { store, infos, calls, registry, messages, allowImports: () => { importFails = false; } };
};

describe('Claude session store', () => {
  it('keeps the projector rules for interrupt markers, local output and meta prompts', async () => {
    const { registry } = await createHarness();
    const entry = (uuid, content, extra = {}) => ({ type: 'user', uuid, timestamp: '2026-10-18T01:00:00Z', message: { role: 'user', content }, ...extra });
    const sdk = {
      getSessionInfo: async () => ({ sessionId: OPENCHAMBER_UUID, lastModified: Date.now() }),
      listSubagents: async () => [],
      getSessionMessages: async () => [
        entry(PROMPT_1, 'Actual prompt'),
        entry(PROMPT_2, '[Request interrupted by user]'),
        entry(PROMPT_3, [{ type: 'text', text: '<local-command-stdout>Output</local-command-stdout>' }]),
        entry('meta', 'Internal note', { is_meta: true }),
      ],
    };
    const store = createClaudeSessionStore({ loadSdk: async () => sdk, registry });
    const snapshot = await store.loadStatistics(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(snapshot.records.filter((record) => record.info.role === 'user')).toHaveLength(1);
  });
  it('reads statistics without diff imports or filling the chat history cache', async () => {
    const { store, calls } = await createHarness();
    const snapshot = await store.loadStatistics(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(snapshot.records.filter((record) => record.info.role === 'assistant').length).toBeGreaterThan(0);
    expect(snapshot.childSessions.map((child) => child.id)).toContain(`ncl_${OPENCHAMBER_UUID}_t_${TASK_TOOL_USE}`);
    expect(snapshot.reasoningKnown).toBe(false);
    expect(calls.imports).toHaveLength(0);
    expect(JSON.stringify(snapshot)).not.toContain('structuredPatch');
    await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(calls.getSessionMessages).toBe(2);
  });
  it('retries incomplete answer metadata without requiring the terminal transcript to change', async () => {
    const { store, allowImports } = await createHarness({ importFails: true });
    const partial = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(partial.metadataComplete).toBe(false);
    allowImports();
    const recovered = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    const question = recovered.records.flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'question');
    expect(question.state.metadata.questionAnswers).toEqual([['blue']]);
    expect(recovered.metadataComplete).not.toBe(false);
  });
  it('lists terminal sessions and the SDK sessions OpenChamber registered, titled by their transcripts', async () => {
    const { store } = await createHarness();
    const sessions = await store.listRootSessions(DIRECTORY);
    // The registry title only stands in until a transcript exists.
    expect(sessions.map((session) => [session.id, session.title])).toEqual([
      [`ncl_${TERMINAL_UUID}`, 'Terminal work'],
      [`ncl_${OPENCHAMBER_UUID}`, 'Tool workflow'],
    ]);
    expect(sessions[0]).toMatchObject({ directory: DIRECTORY, time: { created: 1000, updated: 2000 } });
  });

  it('leaves a transcript with no conversation out of the list', async () => {
    const { store, infos, messages, calls } = await createHarness();
    infos.set(GHOST_UUID, { sessionId: GHOST_UUID, summary: 'Human: <system-reminder> Codebase…', lastModified: 4000, fileSize: 1041 });
    infos.set(UNDATED_UUID, { sessionId: UNDATED_UUID, summary: 'Undated but real', lastModified: 4000, fileSize: 30 });
    messages.set(UNDATED_UUID, [{ type: 'user', uuid: PROMPT_1 }]);
    const sessions = await store.listRootSessions(DIRECTORY);
    expect(sessions.map((session) => [session.id, session.title])).toEqual([
      [`ncl_${TERMINAL_UUID}`, 'Terminal work'],
      [`ncl_${UNDATED_UUID}`, 'Undated but real'],
      [`ncl_${OPENCHAMBER_UUID}`, 'Tool workflow'],
    ]);
    // Only the two undated transcripts were read: createdAt already proves the rest.
    expect(calls.getSessionMessages).toBe(2);
  });

  it('keeps a transcript whose first message cannot be read', async () => {
    const { store, infos } = await createHarness();
    infos.set(UNREADABLE_UUID, { sessionId: UNREADABLE_UUID, summary: 'Unreadable', lastModified: 4000 });
    const sessions = await store.listRootSessions(DIRECTORY);
    expect(sessions.map((session) => session.id)).toContain(`ncl_${UNREADABLE_UUID}`);
  });

  it('returns a session history with the subagent sessions it links to', async () => {
    const { store } = await createHarness();
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    const question = history.records.flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'question');
    expect(question.state.metadata).toMatchObject({ questionAnswers: [['blue']], questionStatus: 'answered' });
    const task = history.records.flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'task');
    const childId = `ncl_${OPENCHAMBER_UUID}_t_${TASK_TOOL_USE}`;
    expect(task.state.metadata.sessionId).toBe(childId);
    expect(history.childSessions).toEqual([expect.objectContaining({
      id: childId,
      parentID: `ncl_${OPENCHAMBER_UUID}`,
      title: 'Count lines in notes.txt',
      directory: DIRECTORY,
    })]);

    const child = await store.loadHistory(childId, DIRECTORY);
    expect(child.records[0].info).toMatchObject({ role: 'user', sessionID: childId });
    expect(child.records[0].parts[0].text).toBe('Run wc -l notes.txt');
  });

  it('stamps history messages with the connection context window for their send record', async () => {
    const connectionModel = { id: 'connection:conn-1:model-1', modelID: 'gpt-6.1-sol', contextWindow: 872000 };
    const { store, registry } = await createHarness({ connections: { catalog: async () => [connectionModel] } });
    await registry.recordSend(`ncl_${OPENCHAMBER_UUID}`, {
      messageId: 'ncl_u_a22f0a7a-a88c-4093-a5e3-6653ff44f6d3',
      providerID: 'claude-native',
      modelID: connectionModel.id,
      agent: 'build',
      sentAt: 1,
    });
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(history.records.filter((record) => record.info.role === 'assistant').map((record) => record.info.contextWindow)).toEqual([872000, 872000, 872000, 872000]);
  });

  it('resolves default Claude API model ids in history without a send record', async () => {
    const { store } = await createHarness();
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(history.records.filter((record) => record.info.role === 'assistant').map((record) => record.info.contextWindow)).toEqual([200000, 200000, 200000, 200000]);
  });

  it('keeps history readable with default model windows when the connection catalog fails', async () => {
    const { store } = await createHarness({ connections: { catalog: async () => { throw new Error('connections unavailable'); } } });
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(history.records.filter((record) => record.info.role === 'assistant').map((record) => record.info.contextWindow)).toEqual([200000, 200000, 200000, 200000]);
  });

  it('gives subagent sessions the archive flag of their parent, which archiving changes without the transcript', async () => {
    const { store, registry } = await createHarness();
    const childId = `ncl_${OPENCHAMBER_UUID}_t_${TASK_TOOL_USE}`;
    expect((await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY)).childSessions[0].time.archived).toBeUndefined();
    await registry.updateSession(`ncl_${OPENCHAMBER_UUID}`, { archivedAt: 7000 });
    expect((await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY)).childSessions[0].time.archived).toBe(7000);
    expect((await store.getSession(childId, DIRECTORY)).time.archived).toBe(7000);
  });

  it('reuses a projection until the transcript changes', async () => {
    const { store, infos, calls } = await createHarness();
    await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(calls.getSessionMessages).toBe(1);
    infos.set(OPENCHAMBER_UUID, { ...infos.get(OPENCHAMBER_UUID), lastModified: 4000 });
    await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    expect(calls.getSessionMessages).toBe(2);
  });

  it('restores the edit diffs a history read drops from the raw transcript', async () => {
    const { store, calls } = await createHarness();
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    const parts = history.records.flatMap((record) => record.parts).filter((part) => part.type === 'tool');
    const write = parts.find((part) => part.tool === 'write');
    const edit = parts.find((part) => part.tool === 'edit');

    expect(write.state.metadata.files).toEqual([expect.objectContaining({ filePath: '/work/project/hello.txt', type: 'add' })]);
    expect(edit.state.metadata.files).toEqual([expect.objectContaining({ filePath: '/work/project/hello.txt', type: 'update' })]);
    expect(edit.state.metadata.diff).toMatch(/^--- \/work\/project\/hello\.txt\n\+\+\+ \/work\/project\/hello\.txt\n@@ -\d+,\d+ \+\d+,\d+ @@/);
    expect(calls.imports).toEqual([{ sessionId: OPENCHAMBER_UUID, options: { dir: DIRECTORY, includeSubagents: false } }]);
  });

  it('keeps the history without diffs when the raw transcript cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store } = await createHarness({ importFails: true });
    const history = await store.loadHistory(`ncl_${OPENCHAMBER_UUID}`, DIRECTORY);
    const edit = history.records.flatMap((record) => record.parts).find((part) => part.type === 'tool' && part.tool === 'edit');

    expect(edit.state.status).toBe('completed');
    expect(edit.state.metadata.files).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reads the raw transcript only for conversations that edit files or run commands', async () => {
    const { store, calls } = await createHarness();
    await store.loadHistory(`ncl_${TERMINAL_UUID}`, DIRECTORY);
    await store.loadHistory(`ncl_${OPENCHAMBER_UUID}_t_${TASK_TOOL_USE}`, DIRECTORY);

    expect(calls.imports).toEqual([]);
  });

  it('finds Tool Search references in the chain a resume replays, ignoring text mentions and sidechains', async () => {
    const { store } = await createHarness();
    await expect(store.inspectReplayHistory(POISON_UUID, DIRECTORY)).resolves.toEqual({ toolReferences: ['Monitor'], hasRemovedPlanReplayState: false });
    await expect(store.inspectReplayHistory(TERMINAL_UUID, DIRECTORY)).resolves.toEqual({ toolReferences: [], hasRemovedPlanReplayState: false });
  });

  it('detects removed-plan replay carriers by block type and ownership, excluding sidechains', async () => {
    const marker = { type: 'redacted_thinking', data: 'openchamber-responses:fixture' };
    const sidechain = { type: 'assistant', uuid: 'gpt-child', isSidechain: true, message: { role: 'assistant', content: [marker] } };
    const childOnly = await createHarness({ replayChain: [...poisonedChain, sidechain] });
    expect((await childOnly.store.inspectReplayHistory(POISON_UUID, DIRECTORY)).hasRemovedPlanReplayState).toBe(false);
    const root = await createHarness({ replayChain: [...poisonedChain, { ...sidechain, uuid: 'gpt-root', isSidechain: false }] });
    expect((await root.store.inspectReplayHistory(POISON_UUID, DIRECTORY)).hasRemovedPlanReplayState).toBe(true);
  });

  it('rewinds to the chain entry before a prompt and names the user entries it drops', async () => {
    const { store, calls } = await createHarness();
    const sessionId = `ncl_${REWIND_UUID}`;
    expect(await store.rewindTarget(sessionId, DIRECTORY, `ncl_u_${PROMPT_2}`)).toEqual({
      resumeAt: 'reply-1',
      messageIds: [`ncl_u_${PROMPT_2}`, 'ncl_u_tool-result-2', `ncl_u_${PROMPT_3}`],
    });
    expect((await store.rewindTarget(sessionId, DIRECTORY, `ncl_u_${PROMPT_1}`)).resumeAt).toBeNull();
    await expect(store.rewindTarget(sessionId, DIRECTORY, 'ncl_u_66666666-6666-4666-8666-666666666666')).rejects.toMatchObject({ code: 'NATIVE_MESSAGE_NOT_FOUND' });
    await expect(store.rewindTarget(sessionId, DIRECTORY, `ncl_k_${PROMPT_2}`)).rejects.toMatchObject({ code: 'NATIVE_INVALID_REQUEST' });
    await expect(store.rewindTarget(`${sessionId}_t_toolu_1`, DIRECTORY, `ncl_u_${PROMPT_2}`)).rejects.toMatchObject({ code: 'NATIVE_INVALID_REQUEST' });

    expect(await store.chainHolds(sessionId, DIRECTORY, `ncl_u_${PROMPT_3}`)).toBe(true);
    expect(await store.chainHolds(sessionId, DIRECTORY, 'ncl_u_66666666-6666-4666-8666-666666666666')).toBe(false);

    expect(await store.fork(sessionId, DIRECTORY, 'reply-1')).toBe('55555555-5555-4555-8555-555555555555');
    expect(calls.forks).toEqual([{ sessionId: REWIND_UUID, options: { dir: DIRECTORY, upToMessageId: 'reply-1' } }]);
  });

  it('reports sessions that do not exist', async () => {
    const { store } = await createHarness();
    expect(await store.loadHistory('ncl_22222222-2222-4222-8222-222222222222', DIRECTORY)).toBeNull();
    expect(await store.sessionExists(`ncl_${TERMINAL_UUID}`, DIRECTORY)).toBe(true);
    expect(await store.sessionExists('ncl_22222222-2222-4222-8222-222222222222', DIRECTORY)).toBe(false);
    expect(await store.loadHistory(`ncl_${OPENCHAMBER_UUID}_t_toolu_unknown`, DIRECTORY)).toBeNull();
  });
});

describe('Claude file changes recorded for commands', () => {
  const SESSION_UUID = '99999999-9999-4999-8999-999999999999';
  const at = (second) => new Date(Date.UTC(2026, 8, 29, 4, 12, second)).toISOString();
  const record = {
    files: [{ filePath: '/work/project/src/a.cs', hunks: [{ oldStart: 10, oldLines: 1, newStart: 10, newLines: 1, lines: ['-old', '+new'] }] }],
    moreFiles: 1,
    changedFiles: ['/work/project/src/a.cs', '/work/project/src/Big.cs'],
  };
  // A turn that changed files only through a command, as a history read
  // returns it: the tool result entry has lost its structured result.
  const chain = [
    { type: 'user', uuid: 'a22f0a7a-a88c-4093-a5e3-6653ff44f6d3', timestamp: at(0), message: { role: 'user', content: 'Rewrite the parser' } },
    { type: 'assistant', uuid: 'call-1', timestamp: at(1), message: {
      id: 'msg_1', model: 'claude-opus-5-5', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'toolu_cmd', name: 'Bash', input: { command: "python3 - <<'EOF'\nprint('edit')\nEOF", description: 'Rewrite the parser' } }],
    } },
    { type: 'user', uuid: 'result-1', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cmd', content: 'done' }] } },
  ];

  const createCommandHarness = ({ dataDir } = {}) => {
    const imports = [];
    const sdk = {
      getSessionInfo: async () => ({ sessionId: SESSION_UUID, summary: 'Parser', lastModified: 1000, fileSize: 3000 }),
      listSubagents: async () => [],
      getSessionMessages: async () => chain,
      importSessionToStore: async (sessionId, target, options) => {
        imports.push(options);
        await target.append({ projectKey: 'work-project', sessionId }, [
          { type: 'user', uuid: 'result-1', toolUseResult: { stdout: 'done', stderr: '', interrupted: false, isImage: false, bashEditDiff: record } },
        ]);
      },
    };
    const registry = { sendRecords: async () => new Map(), getSession: async () => null, unconfirmedSessions: async () => [] };
    const commandChanges = dataDir ? createNativeCommandChanges({ dataDir }) : null;
    return { store: createClaudeSessionStore({ loadSdk: async () => sdk, registry, commandChanges }), imports };
  };

  it("shows OpenChamber's saved record of another worktree after a reload, beside the CLI's own", async () => {
    const own = { files: [{ filePath: '/work/task/b.cs', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] }], moreFiles: 0, changedFiles: ['/work/task/b.cs'] };
    // The record a command's hooks saved while the session ran, in the file
    // the store reads beside the transcript.
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-claude-commands-'));
    directories.push(dataDir);
    fs.mkdirSync(path.join(dataDir, 'native-agents', 'command-changes'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'native-agents', 'command-changes', `ncl_${SESSION_UUID}.jsonl`), `${JSON.stringify({ toolUseId: 'toolu_cmd', record: own })}\n`);
    const { store } = createCommandHarness({ dataDir });
    const history = await store.loadHistory(`ncl_${SESSION_UUID}`, DIRECTORY);
    const command = history.records.flatMap((entry) => entry.parts).find((part) => part.type === 'tool' && part.tool === 'bash');

    expect(command.state.metadata.files.map((entry) => entry.filePath)).toEqual(['/work/project/src/a.cs', '/work/task/b.cs']);
    expect(command.state.metadata.recordedFileChanges).toEqual({ withoutDiff: ['/work/project/src/Big.cs'], unnamed: 0 });
  });

  it('reads the raw transcript once for a conversation that only ran commands and shows what they changed', async () => {
    const { store, imports } = createCommandHarness();
    const history = await store.loadHistory(`ncl_${SESSION_UUID}`, DIRECTORY);
    const command = history.records.flatMap((entry) => entry.parts).find((part) => part.type === 'tool' && part.tool === 'bash');

    expect(imports).toEqual([{ dir: DIRECTORY, includeSubagents: false }]);
    expect(command.state).toMatchObject({ status: 'completed', output: 'done' });
    expect(command.state.metadata.files).toEqual([expect.objectContaining({ filePath: '/work/project/src/a.cs', type: 'update', additions: 1, deletions: 1 })]);
    expect(command.state.metadata.recordedFileChanges).toEqual({ withoutDiff: ['/work/project/src/Big.cs'], unnamed: 0 });
  });
});

describe('Claude history before the last compaction', () => {
  const SESSION_UUID = '66666666-6666-4666-8666-666666666666';
  const SESSION_ID = `ncl_${SESSION_UUID}`;
  const U1 = '77777777-7777-4777-8777-777777777771';
  const U2 = '77777777-7777-4777-8777-777777777772';
  const U3 = '77777777-7777-4777-8777-777777777773';
  const U4 = '77777777-7777-4777-8777-777777777774';
  const U5 = '77777777-7777-4777-8777-777777777775';
  const at = (minute) => new Date(Date.UTC(2026, 8, 25, 1, minute)).toISOString();
  const prompt = (uuid, minute, text) => ({ type: 'user', uuid, timestamp: at(minute), message: { role: 'user', content: text } });
  const reply = (uuid, minute, id, text) => ({
    type: 'assistant',
    uuid,
    timestamp: at(minute),
    message: { id, model: 'claude-opus-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn' },
  });
  const summary = (uuid, minute, text) => ({ type: 'user', uuid, timestamp: at(minute), isCompactSummary: true, is_meta: true, message: { role: 'user', content: text } });
  // A compaction as the raw transcript records it (the CLI can name an entry it
  // writes after the boundary as its logical parent), and as a history read returns it.
  const rawBoundary = (uuid, minute, logicalParentUuid) => ({
    type: 'system', subtype: 'compact_boundary', uuid, timestamp: at(minute), parentUuid: null, logicalParentUuid, compactMetadata: { trigger: 'auto' },
  });
  const readBoundary = (uuid, minute) => ({ type: 'system', uuid, timestamp: at(minute), message: undefined, parent_tool_use_id: null, parent_agent_id: null });

  const u1 = prompt(U1, 1, 'first question');
  const a1 = reply('a1', 2, 'msg_1', 'first answer');
  const u2 = prompt(U2, 3, 'second question');
  const a2 = reply('a2', 4, 'msg_2', 'second answer');
  const s1 = summary('s1', 5, 'summary one');
  const u3 = prompt(U3, 7, 'third question');
  const a3 = reply('a3', 8, 'msg_3', 'third answer');
  const s2 = summary('s2', 9, 'summary two');
  const u4 = prompt(U4, 11, 'fourth question');
  const a4 = reply('a4', 12, 'msg_4', 'fourth answer');

  const createCompactedHarness = ({ importFails = false } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-claude-compacted-'));
    directories.push(dir);
    const state = {
      raw: [u1, a1, u2, a2, rawBoundary('b1', 5, 's1'), s1, u3, a3, rawBoundary('b2', 9, 's2'), s2, u4, a4],
      // A history read of the whole transcript, and of a cut where a
      // compaction started, keyed by the last entry the cut keeps.
      current: [readBoundary('b2', 9), s2, u4, a4],
      segments: {
        // The first compaction carried the second exchange over.
        a3: [readBoundary('b1', 5), s1, u2, a2, u3, a3],
        a2: [u1, a1, u2, a2],
      },
      info: { sessionId: SESSION_UUID, summary: 'Long work', lastModified: 1000, fileSize: 2000, createdAt: 500 },
    };
    const calls = { imports: 0, cuts: [] };
    const sdk = {
      getSessionInfo: async () => state.info,
      listSubagents: async () => [],
      getSessionMessages: async (_sessionId, options = {}) => {
        if (!options.sessionStore) return state.current;
        const cut = await options.sessionStore.load({ projectKey: 'work-project', sessionId: SESSION_UUID });
        const last = cut.at(-1).uuid;
        calls.cuts.push(last);
        return state.segments[last] ?? [];
      },
      importSessionToStore: async (sessionId, target) => {
        calls.imports += 1;
        if (importFails) throw new Error('transcript unreadable');
        await target.append({ projectKey: 'work-project', sessionId }, state.raw);
      },
    };
    const registry = createNativeRegistry({ filePath: path.join(dir, 'registry.json') });
    return { store: createClaudeSessionStore({ loadSdk: async () => sdk, registry }), state, calls };
  };

  const conversationOf = (records) => records.map((record) => {
    if (record.parts.some((part) => part.type === 'compaction')) return 'compaction';
    const text = record.parts.filter((part) => part.type === 'text').map((part) => part.text).join('');
    return record.info.summary === true ? `summary: ${text}` : `${record.info.role}: ${text}`;
  });

  it('shows the conversation before each compaction, a carried-over message once, and a marker at each compaction', async () => {
    const { store } = createCompactedHarness();
    const history = await store.loadHistory(SESSION_ID, DIRECTORY);
    expect(conversationOf(history.records)).toEqual([
      'user: first question', 'assistant: first answer',
      'user: second question', 'assistant: second answer',
      'compaction', 'summary: summary one',
      'user: third question', 'assistant: third answer',
      'compaction', 'summary: summary two',
      'user: fourth question', 'assistant: fourth answer',
    ]);
    expect(new Set(history.records.map((record) => record.info.id)).size).toBe(history.records.length);
  });

  it('reads the earlier segments again only once another compaction is the last one', async () => {
    const { store, state, calls } = createCompactedHarness();
    await store.loadHistory(SESSION_ID, DIRECTORY);
    expect(calls).toEqual({ imports: 1, cuts: ['a3', 'a2'] });

    const u5 = prompt(U5, 13, 'fifth question');
    state.current = [...state.current, u5];
    state.info = { ...state.info, lastModified: 2000, fileSize: 2100 };
    const grown = conversationOf((await store.loadHistory(SESSION_ID, DIRECTORY)).records);
    expect(calls.imports).toBe(1);
    expect([grown[0], grown.at(-1)]).toEqual(['user: first question', 'user: fifth question']);

    state.raw = [...state.raw, u5, rawBoundary('b3', 14, 's3')];
    state.segments[U5] = [readBoundary('b2', 9), s2, u4, a4, u5];
    state.current = [readBoundary('b3', 14), summary('s3', 14, 'summary three')];
    state.info = { ...state.info, lastModified: 3000, fileSize: 2400 };
    const compacted = conversationOf((await store.loadHistory(SESSION_ID, DIRECTORY)).records);
    expect(calls.imports).toBe(2);
    expect(compacted.filter((entry) => entry === 'compaction')).toHaveLength(3);
    expect(compacted.slice(-3)).toEqual(['user: fifth question', 'compaction', 'summary: summary three']);
  });

  it('shows the chain after the last compaction alone when the transcript cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store } = createCompactedHarness({ importFails: true });
    const history = await store.loadHistory(SESSION_ID, DIRECTORY);
    expect(conversationOf(history.records)).toEqual(['compaction', 'summary: summary two', 'user: fourth question', 'assistant: fourth answer']);
  });

  it('refuses to revert or fork from a message before the last compaction, which the CLI cannot resume at', async () => {
    const { store } = createCompactedHarness();
    await expect(store.rewindTarget(SESSION_ID, DIRECTORY, `ncl_u_${U3}`)).rejects.toMatchObject({ code: 'NATIVE_REWIND_BEFORE_COMPACTION' });
    await expect(store.rewindTarget(SESSION_ID, DIRECTORY, 'ncl_u_88888888-8888-4888-8888-888888888888')).rejects.toMatchObject({ code: 'NATIVE_MESSAGE_NOT_FOUND' });
    expect(await store.rewindTarget(SESSION_ID, DIRECTORY, `ncl_u_${U4}`)).toMatchObject({ resumeAt: 's2' });
  });

  it('restores failed /compact entries at the tail, in place, and before a later compaction without duplicating preserved entries', async () => {
    const compactCmd = (uuid, minute) => ({
      type: 'user',
      uuid,
      timestamp: at(minute),
      isCompletedLocalCommand: true,
      message: { role: 'user', content: '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>' },
    });
    const rawFailedCompact = (uuid, parentUuid, minute, text) => ({
      type: 'system',
      subtype: 'local_command',
      uuid,
      parentUuid,
      timestamp: at(minute),
      content: `<local-command-stderr>${text}</local-command-stderr>`,
      commandRun: { command: 'compact', args: '' },
      commandOutcome: { kind: 'failed' },
    });

    const { store, state } = createCompactedHarness();
    const cmd1 = compactCmd('cmd-fail-1', 8);
    const fail1 = rawFailedCompact('fail-1', 'cmd-fail-1', 8, 'Error during compaction: summarization produced empty response');
    const cmd2 = compactCmd('cmd-fail-2', 13);
    const fail2 = rawFailedCompact('fail-2', 'cmd-fail-2', 13, 'Error: No messages to compact');

    // Case 1: fail1 happened right before b2 (omitted at the tail of cut a3,
    // and carried into current as a stripped system entry); fail2 is at the
    // very tail of current and omitted by getSessionMessages altogether.
    state.raw = [u1, a1, u2, a2, rawBoundary('b1', 5, 's1'), s1, u3, a3, cmd1, fail1, rawBoundary('b2', 9, 's2'), s2, u4, a4, cmd2, fail2];
    state.segments['fail-1'] = [readBoundary('b1', 5), s1, u2, a2, u3, a3, cmd1];
    state.current = [readBoundary('b2', 9), s2, cmd1, readBoundary('fail-1', 8), u4, a4, cmd2];

    const history = await store.loadHistory(SESSION_ID, DIRECTORY);
    const compactions = history.records.filter((record) => record.info.role === 'compaction').map((record) => ({
      id: record.info.id,
      status: record.info.status,
      error: record.info.error?.data.message ?? null,
    }));
    expect(compactions).toEqual([
      { id: 'ncl_k_b1', status: 'completed', error: null },
      { id: 'ncl_k_fail-1', status: 'failed', error: 'Error during compaction: summarization produced empty response' },
      { id: 'ncl_k_b2', status: 'completed', error: null },
      { id: 'ncl_k_fail-2', status: 'failed', error: 'Error: No messages to compact' },
    ]);

    // Case 2: a subsequent prompt makes getSessionMessages return fail2 as a
    // stripped system entry in place; it stays singular and keeps its error.
    // Also verify a canceled /compact (stdout "Compaction canceled." without
    // commandRun/commandOutcome) is restored after its /compact parent.
    const cmd3 = compactCmd('cmd-cancel-3', 15);
    const cancel3 = {
      type: 'system',
      subtype: 'local_command',
      uuid: 'cancel-3',
      parentUuid: 'cmd-cancel-3',
      timestamp: at(15),
      content: '<local-command-stdout>Compaction canceled.</local-command-stdout>',
    };
    state.raw = [...state.raw, prompt(U5, 14, 'after failure'), cmd3, cancel3];
    state.current = [readBoundary('b2', 9), s2, cmd1, readBoundary('fail-1', 8), u4, a4, cmd2, readBoundary('fail-2', 13), prompt(U5, 14, 'after failure'), cmd3];
    state.info = { ...state.info, lastModified: 2000, fileSize: 2200 };
    const afterPrompt = await store.loadHistory(SESSION_ID, DIRECTORY);
    const afterCompactions = afterPrompt.records.filter((record) => record.info.role === 'compaction').map((record) => ({
      id: record.info.id,
      status: record.info.status,
      error: record.info.error?.data.message ?? null,
    }));
    expect(afterCompactions).toEqual([
      ...compactions,
      { id: 'ncl_k_cancel-3', status: 'failed', error: 'Compaction canceled.' },
    ]);
  });
});

describe('Claude subagent tool outcomes', () => {
  const childId = `ncl_${OPENCHAMBER_UUID}_t_${TASK_TOOL_USE}`;
  const prompt = { type: 'user', uuid: 'child-user', timestamp: '2026-09-27T00:00:00.000Z', parent_tool_use_id: TASK_TOOL_USE, message: { role: 'user', content: 'Research' } };
  const answer = { type: 'assistant', uuid: 'child-answer', timestamp: '2026-09-27T00:00:01.000Z', message: {
    id: 'msg_child', model: 'claude-haiku-4-5', stop_reason: 'tool_use',
    content: [
      { type: 'tool_use', id: 'search-a', name: 'WebSearch', input: { query: 'topic' } },
      { type: 'tool_use', id: 'search-b', name: 'WebFetch', input: { url: 'https://example.com' } },
    ],
  } };
  const result = (uuid, tool, text, isError = false) => ({ type: 'user', uuid, timestamp: '2026-09-27T00:00:02.000Z', message: {
    role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: text, is_error: isError }],
  } });
  const fixture = ({ raw = [], active = false, fail = false, entries = [prompt, answer] } = {}) => {
    const state = { active, imports: 0 };
    const sdk = {
      getSessionInfo: async () => ({ sessionId: OPENCHAMBER_UUID, lastModified: 10, fileSize: 100 }),
      listSubagents: async () => ['child-agent'],
      getSubagentMessages: async (_sessionId, _agentId, options) => options.limit === 1 ? [prompt] : entries,
      importSessionToStore: async (_sessionId, sink) => {
        state.imports++;
        if (fail) throw new Error('Cannot read child transcript');
        await sink.append({ subpath: 'subagents/agent-sibling' }, [result('sibling-result', 'search-a', 'Wrong child')]);
        await sink.append({ subpath: 'subagents/agent-child-agent' }, raw);
      },
    };
    const store = createClaudeSessionStore({ loadSdk: async () => sdk, registry: {}, isSessionRunning: (id) => id === childId && state.active });
    return { state, store };
  };

  it('recovers parallel tool results omitted by the SDK chain without adding unrelated messages or borrowing a sibling result', async () => {
    const { state, store } = fixture({ raw: [
      result('result-a', 'search-a', 'Found references'),
      result('result-b', 'search-b', 'Fetch timed out', true),
      { ...prompt, uuid: 'unrelated-user', message: { role: 'user', content: 'Another branch' } },
      result('unrelated-result', 'different-call', 'Unrelated result'),
    ] });
    const history = await store.loadHistory(childId, DIRECTORY);
    expect(history.records.map((record) => record.info.role)).toEqual(['user', 'assistant']);
    expect(history.records[1].parts.map((part) => part.state)).toEqual([
      expect.objectContaining({ status: 'completed', output: 'Found references' }),
      expect.objectContaining({ status: 'error', error: 'Fetch timed out' }),
    ]);
    expect(state.imports).toBe(1);
  });

  it('keeps unresolved tools running only while the live task owns them', async () => {
    const { state, store } = fixture({ active: true, raw: [result('result-a', 'search-a', 'Found references')] });
    const active = await store.loadHistory(childId, DIRECTORY);
    expect(active.records[1].parts[1].state.status).toBe('running');
    state.active = false;
    const settled = await store.loadHistory(childId, DIRECTORY);
    expect(settled.records[1].parts[1].state).toMatchObject({ status: 'error', error: 'The turn ended before this tool finished.' });
    expect(settled.records[1].parts[0].state.status).toBe('completed');
  });

  it('keeps unresolved root session tools running only in the active turn while settling abandoned earlier-turn tools and idle turns', async () => {
    const rootId = `ncl_${OPENCHAMBER_UUID}`;
    const abandonedTurn = {
      type: 'assistant',
      uuid: 'root-abandoned',
      timestamp: '2026-09-27T00:00:00.500Z',
      message: {
        id: 'msg-root-abandoned',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'bash-old', name: 'Bash', input: { command: 'sleep 10' } }],
      },
    };
    const followUpPrompt = {
      type: 'user',
      uuid: '22222222-2222-4222-8222-222222222222',
      timestamp: '2026-09-27T00:00:00.800Z',
      message: { role: 'user', content: 'Continue with the plan' },
    };
    const questionEntry = {
      type: 'assistant',
      uuid: 'root-question',
      timestamp: '2026-09-27T00:00:01.000Z',
      message: {
        id: 'msg-root-question',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'ask-1',
            name: 'AskUserQuestion',
            input: { questions: [{ question: 'Pick one?', header: 'Choice', options: [{ label: 'A', description: 'Option A' }], multiSelect: false }] },
          },
        ],
      },
    };
    let active = true;
    const sdk = {
      getSessionInfo: async () => ({ sessionId: OPENCHAMBER_UUID, lastModified: 10, fileSize: 100 }),
      getSessionMessages: async () => [prompt, abandonedTurn, followUpPrompt, questionEntry],
      listSubagents: async () => [],
      importSessionToStore: async () => {},
    };
    const store = createClaudeSessionStore({
      loadSdk: async () => sdk,
      registry: { sendRecords: async () => new Map(), getSession: async () => null },
      isSessionRunning: (id) => id === rootId && active,
    });

    const runningHistory = await store.loadHistory(rootId, DIRECTORY);
    expect(runningHistory.records[1].parts[0]).toMatchObject({
      tool: 'bash',
      state: { status: 'error', error: 'The turn ended before this tool finished.' },
    });
    expect(runningHistory.records[3].parts[0]).toMatchObject({ tool: 'question', state: { status: 'running' } });

    active = false;
    const settledHistory = await store.loadHistory(rootId, DIRECTORY);
    expect(settledHistory.records[3].parts[0]).toMatchObject({
      tool: 'question',
      state: { status: 'error', error: 'The turn ended before this tool finished.' },
    });
  });

  it('rejects a failed recovery read instead of reporting missing results as failed tools', async () => {
    const { store } = fixture({ fail: true });
    await expect(store.loadHistory(childId, DIRECTORY)).rejects.toThrow('Cannot read child transcript');
  });

  it('does not import raw transcripts when every retained tool already has its result', async () => {
    const { state, store } = fixture({ entries: [prompt, answer, result('result-a', 'search-a', 'Done'), result('result-b', 'search-b', 'Real error', true)] });
    const history = await store.loadHistory(childId, DIRECTORY);
    expect(history.records[1].parts[1].state).toMatchObject({ status: 'error', error: 'Real error' });
    expect(state.imports).toBe(0);
  });

  it('does not import raw transcripts for a subagent that only ran commands', async () => {
    const command = { ...answer, uuid: 'child-command', message: { ...answer.message, content: [
      { type: 'tool_use', id: 'command-a', name: 'Bash', input: { command: 'ls' } },
    ] } };
    const { state, store } = fixture({ entries: [prompt, command, result('result-command', 'command-a', 'notes.txt')] });
    const history = await store.loadHistory(childId, DIRECTORY);
    expect(history.records[1].parts[0].state).toMatchObject({ status: 'completed', output: 'notes.txt' });
    expect(state.imports).toBe(0);
  });

  it('imports raw transcripts to recover structured metadata for TaskCreate, TaskUpdate and TaskStop', async () => {
    const taskAnswer = {
      ...answer,
      uuid: 'child-task-tools',
      message: {
        ...answer.message,
        content: [
          { type: 'tool_use', id: 'tc-1', name: 'TaskCreate', input: { subject: 'Ship review fixes' } },
          { type: 'tool_use', id: 'tu-1', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } },
        ],
      },
    };
    const { state, store } = fixture({
      entries: [
        prompt,
        taskAnswer,
        result('res-tc-1', 'tc-1', 'Task #7 created'),
        result('res-tu-1', 'tu-1', 'Updated'),
      ],
      raw: [
        { uuid: 'res-tc-1', toolUseResult: { task: { id: '7', subject: 'Ship review fixes' } } },
        { uuid: 'res-tu-1', toolUseResult: { taskId: '7', statusChange: { from: 'in_progress', to: 'completed' }, updatedFields: ['status'] } },
      ],
    });
    const history = await store.loadHistory(childId, DIRECTORY);
    expect(state.imports).toBe(1);
    expect(history.records[1].parts[0].state.metadata).toMatchObject({
      taskCreate: { taskId: '7', subject: 'Ship review fixes' },
    });
    expect(history.records[1].parts[1].state.metadata).toMatchObject({
      taskUpdate: { taskId: '7', statusChange: { from: 'in_progress', to: 'completed' }, updatedFields: ['status'] },
    });
  });
});
