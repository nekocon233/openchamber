import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNativeCommandChanges } from '../command-changes.js';
import { createAntigravityLiveProjection, projectAntigravityHistory, resolveAntigravityBindings } from './projector.js';
import { agyTokenUsage, parseAgyTranscript } from './protocol.js';
import { createAgyAcpTurn } from './acp-turn.js';
import { toolCallId } from './history-projection.js';
import { antigravityStatisticsRecords } from './statistics.js';
import { createNativeEventPublisher } from '../publisher.js';
import { antigravityPromptFingerprint, antigravityPromptText, withInstructions } from '../prompt-parts.js';

const NATIVE_ID = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
const project = (steps, bindings = new Map(), relationships = {}) => projectAntigravityHistory({
  ...relationships,
  sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo', bindings,
  entries: parseAgyTranscript(`${steps.map((step) => JSON.stringify({ status: 'DONE', created_at: '2026-10-31T02:00:00Z', ...step })).join('\n')}\n`).entries,
});
const completion = (nativeId, exit) => `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-10-31T02:01:00Z sender=${nativeId}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${nativeId}/task-2" finished with result:\nCommand exited with code ${exit}.\n\nCommand output:\nBuild result\nLog: file:///untrusted/task-2.log\n</SYSTEM_MESSAGE>`;

describe('Antigravity retained thinking and conversation messages', () => {
  it('restores the PR reference from a shortened OpenChamber prompt', () => {
    const reference = { kind: 'change-request', provider: 'github', number: 7, title: 'A change, with "quotes"',
      url: 'https://github.com/example/project/pull/7' };
    const original = `Review ${reference.url}/files?diff=split`;
    const context = 'Source control change request context (JSON)\n' + JSON.stringify({
      identity: { provider: reference.provider, instance: 'github.com' },
      changeRequest: { ...reference, body: 'The PR description' },
      files: [{ path: 'example.js', patch: 'x'.repeat(190_000) }],
    }, null, 2);
    const shortened = context.slice(0, 180_000);
    const step = { type: 'USER_INPUT', step_index: 0, content: `<USER_REQUEST>\n${original}\n\n${shortened}\n<truncated 10000 bytes>\n` };
    const send = { messageId: 'fixture-user', providerID: 'antigravity-native', modelID: 'test', agent: 'build' };
    const [record] = project([step], new Map([[0, send]]));
    expect(record.parts).toMatchObject([
      { id: 'fixture-user_p0', type: 'text', text: original },
      { id: 'fixture-user_ref0', type: 'text', text: shortened, metadata: { openchamberContext: reference } },
    ]);
    const [terminal] = project([step]);
    expect(terminal.parts).toMatchObject([{ type: 'text', text: original + '\n\n' + shortened }]);
    const complete = original + '\n\n' + context;
    const [ambiguous] = project([{ ...step, content: complete }], new Map([[0, send]]));
    expect(ambiguous.parts).toMatchObject([{ type: 'text', text: complete }]);

    const example = context.replace('x'.repeat(190_000), 'example patch');
    const typed = ` \n\n${example}\nReview ${reference.url}`;
    const planSend = { ...send, agent: 'plan', antigravity: { literalChangeRequestHeaders: 0,
      fingerprint: antigravityPromptFingerprint(`${typed}\n\n${context}`) } };
    const [plan] = project([{ ...step, content: `<USER_REQUEST>\n/plan ${typed}\n\n${shortened}\n<truncated 10000 bytes>\n` }],
      new Map([[0, planSend]]));
    expect(plan.parts).toMatchObject([
      { type: 'text', text: '/plan ' + typed },
      { type: 'text', text: shortened, metadata: { openchamberContext: reference } },
    ]);
  });

  it('recovers attached files from a flattened plan prompt without hiding surrounding user text', () => {
    const text = '  保留缩进\r\n\r\n<openchamber-instructions>Literal attachment text.</openchamber-instructions>\r\n';
    const file = { type: 'file', filename: '说明 "notes".md', mime: 'text/markdown',
      url: `data:text/markdown;base64,${Buffer.from(text).toString('base64')}` };
    const second = { type: 'file', filename: 'other.txt', mime: 'text/plain', url: 'data:text/plain;base64,VHdvCg==' };
    const sent = antigravityPromptText(withInstructions([
      { type: 'text', text: 'Compare these notes.' }, file, second, { type: 'text', text: 'Keep the intro.' },
    ], 'Managed context'));
    expect(sent).toContain(text);
    const send = { messageId: 'fixture-user', providerID: 'antigravity-native', modelID: 'test', agent: 'plan',
      antigravity: { fingerprint: antigravityPromptFingerprint(sent) } };
    const [record] = project([{ type: 'USER_INPUT', step_index: 0, content: `<USER_REQUEST>\n/plan ${sent}\n</USER_REQUEST>` }], new Map([[0, send]]));
    expect(record.parts).toMatchObject([
      { id: 'fixture-user_p0', type: 'text', text: 'Compare these notes.\n\nKeep the intro.' },
      { id: 'fixture-user_f0', ...file },
      { id: 'fixture-user_f1', ...second },
    ]);
  });

  it('keeps a file label when the native transcript ends inside the attachment', () => {
    const file = { type: 'file', filename: 'long.txt', mime: 'text/plain', url: 'data:text/plain;base64,SGVsbG8=' };
    const text = antigravityPromptText([file]);
    const cut = text.slice(0, text.lastIndexOf('\n</'));
    const [record] = project([{ type: 'USER_INPUT', step_index: 0, content: `<USER_REQUEST>\n${cut}` }]);
    expect(record.parts).toMatchObject([{ type: 'file', filename: 'long.txt', mime: 'text/plain', url: '' }]);
  });

  it('keeps a quoted attachment block as ordinary text in plan mode', () => {
    const file = { type: 'file', filename: 'literal.txt', mime: 'text/plain', url: 'data:text/plain;base64,SGVsbG8=' };
    const text = `Explain this example.\n\n${antigravityPromptText([file])}`;
    const sent = antigravityPromptText([{ type: 'text', text }]);
    const send = { messageId: 'fixture-user', providerID: 'antigravity-native', modelID: 'test', agent: 'plan',
      antigravity: { fingerprint: antigravityPromptFingerprint(sent) } };
    const [record] = project([{ type: 'USER_INPUT', step_index: 0, content: `<USER_REQUEST>\n/plan ${sent}\n</USER_REQUEST>` }], new Map([[0, send]]));
    expect(record.parts).toMatchObject([{ type: 'text', text }]);
  });

  it('restores a missing earlier step before a later streamed reply', async () => {
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 2, step_type: 'agent_response', state: 'DONE', text_delta: 'Answer' }, 2, async () => {});
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Earlier reasoning' },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Answer' },
    ], new Map([[0, { messageId: 'live-user', providerID: 'antigravity-native', modelID: 'test', agent: 'build' }]]));
    projection.restoreMissingHistory(history);
    expect(projection.records().map((record) => record.info.id)).toEqual(history.map((record) => record.info.id));
  });

  it('fills a partial reply under its existing identity and absorbs delayed stream deltas', async () => {
    const events = [];
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    const reply = { step_index: 1, step_type: 'agent_response' };
    await projection.applyStep({ ...reply, state: 'ACTIVE', text_delta: 'Working' }, 2, async () => {});
    const originalPart = { ...projection.records()[1].parts[0] };
    const saved = [{ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Working here', tool_calls: [] }];
    projection.restoreSavedResponses(saved, 3);
    await projection.applyStep({ ...reply, state: 'DONE', text_delta: ' here' }, 4, async () => {});
    projection.restoreSavedResponses(saved, 5);
    expect(projection.records()[1].parts).toMatchObject([{ id: originalPart.id, type: 'text', text: 'Working here' }]);
    expect(events.filter(({ payload }) => payload.type === 'message.part.delta').map(({ payload }) => payload.properties.delta))
      .toEqual(['Working']);
  });

  it('keeps later and earlier tools with their own replies after restoring a missing response', async () => {
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    const apply = (step) => projection.applyStep(step, 10, async () => {});
    await apply({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Earlier' });
    await apply({ step_index: 2, step_type: 'tool', state: 'RUNNING', tool_name: 'run_command' });
    projection.restoreSavedResponses([{ step_index: 3, content: 'Later', tool_calls: [{ name: 'read_file', args: {} }] }], 11);
    expect(projection.finalReply().parts[0].text).toBe('Later');
    await apply({ step_index: 4, step_type: 'tool', state: 'DONE', tool_name: 'read_file' });
    await apply({ step_index: 2, step_type: 'tool', state: 'DONE', tool_name: 'run_command' });
    expect(projection.records().slice(1).map(({ parts }) => parts.map((part) => part.tool ?? part.text)))
      .toEqual([['Earlier', 'bash'], ['Later', 'read']]);
    expect(projection.finalReply().parts[0].text).toBe('Later');
  });

  it('shows what a live command changed and lets go of a call the turn never finished', async () => {
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-agy-live-commands-')));
    const root = path.join(temp, 'repo');
    fs.mkdirSync(root);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, stdio: 'pipe' });
    git('init', '--quiet');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'start');
    try {
      const sessionId = `nag_${NATIVE_ID}`;
      const changes = createNativeCommandChanges({ dataDir: path.join(temp, 'data') });
      const start = { command: 'python3 a.py', cwd: root, background: false, sessionWorktree: true };
      await changes.before(sessionId, toolCallId(NATIVE_ID, 2), start);
      fs.writeFileSync(path.join(root, 'a.txt'), 'b\n');
      await changes.after(toolCallId(NATIVE_ID, 2));
      await changes.before(sessionId, toolCallId(NATIVE_ID, 4), start);
      const projection = createAntigravityLiveProjection({
        sessionId, nativeId: NATIVE_ID, directory: root,
        publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
        commandChanges: changes,
        request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
      });
      const step = (state, output) => ({ step_index: 2, step_type: 'tool', state, tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: 'python3 a.py' }, output, error: null } });

      expect((await projection.applyStep(step('ACTIVE', ''), 2, async () => {})).state.metadata.files).toBeUndefined();
      const finished = await projection.applyStep(step('DONE', 'Command exited with code 0.'), 3, async () => {});
      expect(finished.state.metadata.files).toEqual([expect.objectContaining({ filePath: path.join(root, 'a.txt'), additions: 1, deletions: 1 })]);

      projection.finish({ outcome: 'aborted', response: '', error: 'aborted', time: 4 });
      await changes.before(sessionId, toolCallId(NATIVE_ID, 6), start);
      fs.writeFileSync(path.join(root, 'c.txt'), 'c\n');
      await changes.after(toolCallId(NATIVE_ID, 6));
      expect(changes.recordFor(toolCallId(NATIVE_ID, 6)).shared).toBeUndefined();
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('enriches observed live generations without changing activity or running tools', async () => {
    const events = [];
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Working' }, 2, async () => {});
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'ACTIVE', tool_info: {
      name: 'run_command', parameters: { CommandLine: 'work' }, output: '', error: null,
    } }, 3, async () => {});
    const info = structuredClone(projection.records()[1].info);
    const entries = [{ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Shortened', truncated_fields: ['thinking'] },
      { step_index: 99, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Unobserved generation' }];
    projection.restoreGenerations(entries);
    expect(projection.records()).toHaveLength(2);
    const live = projection.records()[1];
    expect(live.info).toEqual(info);
    expect(live.parts.map((part) => part.type)).toEqual(['reasoning', 'text', 'tool']);
    expect(live.parts.at(-1).state.status).toBe('running');
    expect(live.parts[0].metadata.nativeOutputTruncated).toBe(true);
    const id = live.parts[0].id;
    const time = live.parts[0].time;
    projection.restoreGenerations([{ ...entries[0], thinking: 'Complete thinking', truncated_fields: [] }]);
    expect(live.parts[0]).toMatchObject({ id, time, text: 'Complete thinking' });
    expect(live.parts[0].metadata).toBeUndefined();
    const published = events.length;
    projection.restoreGenerations(entries);
    expect(events).toHaveLength(published);
    expect(live.parts[0].text).toBe('Complete thinking');
  });

  it('upgrades live shortened reasoning during final history recovery', async () => {
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Answer' }, 2, async () => {});
    projection.restoreGenerations([{ step_index: 1, status: 'DONE', thinking: 'Shortened', truncated_fields: ['thinking'] }]);
    const before = projection.records()[1].parts[0];
    projection.finish({ outcome: 'success', response: 'Answer', error: '', time: 3 });
    projection.restoreMissingHistory(project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Full retained thinking', content: 'Answer' },
    ], new Map([[0, { messageId: 'live-user', providerID: 'antigravity-native', modelID: 'test', agent: 'build' }]])));
    expect(projection.records()[1].parts[0]).toMatchObject({ id: before.id, time: before.time, text: 'Full retained thinking' });
    expect(projection.records()[1].parts[0].metadata).toBeUndefined();
  });

  const CHILD_ID = '410d8822-277d-48ee-a2eb-42b5c19688dc';
  const message = (sender, text) => 'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-10-31T02:01:00Z sender='
    + sender + ' priority=MESSAGE_PRIORITY_HIGH content=' + text + '\n</SYSTEM_MESSAGE>';

  it('keeps thinking-only steps and orders reasoning before visible text and tools', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Investigate' },
      { step_index: 1, type: 'PLANNER_RESPONSE', thinking: '  Check the inputs.\n\n' },
      { step_index: 2, type: 'PLANNER_RESPONSE', thinking: 'Inspect the file.', content: 'Reading now', tool_calls: [{ name: 'read_file', args: { Path: '/repo/a.txt' } }] },
      { step_index: 3, type: 'GENERIC', content: 'File contents' },
    ]);
    expect(records[1].parts).toEqual([expect.objectContaining({
      id: 'nag_p_' + NATIVE_ID.replaceAll('-', '') + '_1_reasoning',
      messageID: records[1].info.id, sessionID: 'nag_' + NATIVE_ID, type: 'reasoning', text: 'Check the inputs.',
    })]);
    expect(records[1].parts[0].time.start).toBe(records[1].parts[0].time.end);
    expect(records[2].parts.map((part) => part.type)).toEqual(['reasoning', 'text', 'tool']);
  });

  it.each([undefined, '', ' \n\t '])('omits empty thinking %j', (thinking) => {
    const record = project([{ step_index: 0, type: 'PLANNER_RESPONSE', thinking, content: 'Answer' }]).at(-1);
    expect(record.parts.map((part) => part.type)).toEqual(['text']);
  });

  it('preserves thinking truncation independently of visible text', () => {
    const record = project([{ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Shortened thinking', content: 'Complete answer',
      truncated_fields: ['thinking'] }]).at(-1);
    expect(record.parts[0]).toMatchObject({ type: 'reasoning', metadata: { nativeOutputTruncated: true } });
    expect(record.parts[1].metadata).toBeUndefined();
  });

  it('replaces a child context placeholder with its parent task and keeps subsequent parent messages as turns', () => {
    const records = project([
      { step_index: 0, type: 'SYSTEM_MESSAGE', content: message(CHILD_ID, 'Inspect the tests.\n\nKeep the report factual.\n<openchamber-instructions>Hidden rules</openchamber-instructions>') },
      { step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Check fixtures.', content: 'Starting' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', content: message(CHILD_ID, 'Also inspect CI.') },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Continuing' },
    ], new Map(), { parentSessionId: 'nag_' + CHILD_ID });
    expect(records.map((record) => record.info.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(records[0].info.id).toBe('nag_u_' + NATIVE_ID.replaceAll('-', '') + '_context');
    expect(records[0].parts[0].text).toBe('Inspect the tests.\n\nKeep the report factual.');
    expect(records[1].info.parentID).toBe(records[0].info.id);
    expect(records[2].parts[0].text).toBe('Also inspect CI.');
    expect(records[3].info.parentID).toBe(records[2].info.id);
  });

  it.each([true, false])('retains a known direct child report with closing tag %s', (closed) => {
    const report = '# Findings\n\n' + 'Evidence from the tests.\n'.repeat(2000);
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Investigate' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Waiting for the child' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', content: closed ? message(CHILD_ID, report) : message(CHILD_ID, report).replace(/\n<\/SYSTEM_MESSAGE>$/, '') },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Checking the report' },
    ], new Map(), { childSessionIds: ['nag_' + CHILD_ID] });
    expect(records).toHaveLength(4);
    expect(records[2].info).toMatchObject({ role: 'assistant', parentID: records[0].info.id, finish: 'stop' });
    expect(records[2].parts[0]).toMatchObject({ type: 'text', text: report.trim(),
      metadata: { nativeSubagentMessage: true, nativeSubagentSessionID: 'nag_' + CHILD_ID } });
    expect(records[1].info.time.created).toBeLessThan(records[2].info.time.created);
    expect(records[2].info.time.created).toBeLessThan(records[3].info.time.created);
  });

  it('hides system notices, task notifications, unknown senders and malformed message envelopes', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Investigate' },
      ...['system', NATIVE_ID + '/task-2', CHILD_ID, NATIVE_ID, 'not-a-uuid'].map((sender, index) => ({
        step_index: index + 1, type: 'SYSTEM_MESSAGE', content: message(sender, 'Must remain hidden'),
      })),
      { step_index: 6, type: 'SYSTEM_MESSAGE', content: 'sender=' + CHILD_ID + ' content=Not an envelope' },
    ]);
    expect(records).toHaveLength(1);
  });

  it('marks INVALID tool results as errors using the native error text', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Search' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'find_by_name' }, { name: 'grep_search' }] },
      { step_index: 2, type: 'GENERIC', status: 'INVALID', content: 'Formatted result', error: 'unknown tool: find_by_name' },
      { step_index: 3, type: 'GENERIC', status: 'INVALID', content: '', error: 'unknown tool: grep_search' },
    ]);
    expect(records[1].parts.map((part) => part.state)).toEqual([
      expect.objectContaining({ status: 'error', error: 'unknown tool: find_by_name' }),
      expect.objectContaining({ status: 'error', error: 'unknown tool: grep_search' }),
    ]);
  });

  it('publishes missing reasoning and child reports at completion once, in historical part order', async () => {
    const events = [];
    const projection = createAntigravityLiveProjection({
      sessionId: 'nag_' + NATIVE_ID, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: 'accepted', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' },
        agent: 'build', parts: [{ type: 'text', text: 'Investigate' }] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Working' }, 2, async () => {});
    projection.finish({ outcome: 'success', response: 'Working', error: '', time: 3 });
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Investigate' },
      { step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'Inspect first.', content: 'Working' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', content: message(CHILD_ID, 'Report') },
    ], new Map([[0, { messageId: 'accepted', providerID: 'antigravity-native', modelID: 'test', agent: 'build' }]]),
    { childSessionIds: ['nag_' + CHILD_ID] });
    projection.restoreMissingHistory(history);
    expect(projection.records()[1].parts.map((part) => part.type)).toEqual(['reasoning', 'text']);
    expect(projection.records()[2]).toEqual(history[2]);
    // Completed messages can also hold plan-answer parts owned by interactions.
    expect(events.some((event) => event.payload.type === 'message.parts.replaced')).toBe(false);
    const published = events.length;
    projection.restoreMissingHistory(history);
    expect(events).toHaveLength(published);
  });
});

it('separates agy output from thinking without double-counting generated tokens', () => {
  expect(agyTokenUsage({ input_tokens: 10415, output_tokens: 657, thinking_tokens: 616, cache_read_tokens: 8113, total_tokens: 11072 }))
    .toEqual({ total: 19185, input: 10415, output: 41, reasoning: 616, cache: { read: 8113, write: 0 } });
  expect(agyTokenUsage({ input_tokens: 10, output_tokens: 1, thinking_tokens: 2, cache_read_tokens: 0 })).toBeUndefined();
});

it('recovers generation starts before streamed delivery and keeps native tools within their owner', async () => {
  const base = Date.parse('2026-10-31T02:00:00Z');
  const send = { messageId: 'accepted', sentAt: base + 529, providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'plan' };
  const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
    publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
    request: { messageID: send.messageId, sentAt: send.sentAt, model: send, agent: send.agent, parts: [] },
  });
  await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Earlier work' }, base + 4000, async () => {});
  await projection.applyStep({ step_index: 3, step_type: 'agent_response', state: 'DONE', text_delta: '' }, base + 5822, async () => {});
  projection.finish({ outcome: 'success', response: '', error: '', time: base + 6000 });
  const history = project([
    { step_index: 0, type: 'USER_INPUT', content: 'Work' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Earlier work' },
    { step_index: 3, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: {} }] },
    { step_index: 4, type: 'GENERIC', content: 'User Skipped' },
  ], new Map([[0, send]]));
  projection.restoreMissingHistory(history);
  const assistants = projection.records().filter((record) => record.info.role === 'assistant');
  expect(assistants.map((record) => record.info.time.created)).toEqual([base + 530, base + 531]);
  const question = assistants[1].parts.find((part) => part.type === 'tool');
  expect(question.state.time).toEqual({ start: base + 531, end: base + 531 });
  expect(assistants[0].parts[0].time.start).toBeGreaterThan(base + 4000);
  expect(history[0].info.time.created).toBe(send.sentAt);
});

describe('Antigravity native plan prefix', () => {
  it('keeps reply parentage without duplicating question answers as user bubbles', () => {
    const send = { messageId: 'reply-message', providerID: 'antigravity-native', modelID: 'gemini-test', variant: 'high', agent: 'plan',
      antigravity: { stepIndex: 0, interactionReply: true } };
    const steps = [
      { step_index: 0, type: 'USER_INPUT', content: 'My answers to your questions, in order:\n1. Which?\n- Unit' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'I will run unit tests.' },
    ];
    const records = project(steps, new Map([[0, send]]));
    expect(records[0].info).toMatchObject({ id: send.messageId, agent: 'plan', model: { modelID: 'gemini-test', variant: 'high' } });
    expect(records[0].parts).toEqual([]);
    expect(records[1].info.parentID).toBe(send.messageId);
    const manual = project(steps, new Map([[0, { ...send, antigravity: { stepIndex: 0 } }]]));
    expect(manual[0].parts[0].text).toBe(steps[0].content);
  });

  it.each([
    ['plan', 'Review the code', '/plan Review the code', 'Review the code'],
    ['plan', '/plan Review the code', '/plan /plan Review the code', '/plan Review the code'],
    ['plan', '/plan Review the code', '/plan Review the code', '/plan Review the code'],
    ['build', '/plan Review the code', '/plan Review the code', '/plan Review the code'],
    ['plan', 'A different prompt', '/plan Review the code', '/plan Review the code'],
    ['plan', '', '/plan', ''],
  ])('projects %s mode original %j and stored %j as %j', (agent, original, stored, expected) => {
    const send = { messageId: 'client-message', providerID: 'antigravity-native', modelID: 'gemini-test', agent,
      antigravity: { stepIndex: 0, fingerprint: antigravityPromptFingerprint(original) } };
    const records = project([{ step_index: 0, type: 'USER_INPUT', content: stored }], new Map([[0, send]]));
    expect(records[0].info).toMatchObject({ id: send.messageId, agent });
    expect(records[0].parts.map((part) => part.text).join('')).toBe(expected);
  });

  it('preserves an external prompt without matching send authority', () => {
    expect(project([{ step_index: 0, type: 'USER_INPUT', content: '/plan Review the code' }])[0].parts[0].text).toBe('/plan Review the code');
  });

  it('recovers a Plan admission whose native history added the prefix', async () => {
    const send = { messageId: 'client-message', providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'plan',
      antigravity: { fingerprint: antigravityPromptFingerprint('Review the code') } };
    const calls = [];
    const { bindings } = await resolveAntigravityBindings({ sessionId: `nag_${NATIVE_ID}`,
      entries: [{ step_index: 0, type: 'USER_INPUT', content: '/plan Review the code' }],
      registry: { sendRecords: async () => new Map([[send.messageId, send]]), bindAntigravityMessage: async (...args) => { calls.push(args); } },
    });
    expect(bindings.get(0)?.messageId).toBe(send.messageId);
    expect(calls).toEqual([[`nag_${NATIVE_ID}`, send.messageId, 0]]);
  });

  it('does not apply Plan prefix recovery to a Build send', async () => {
    const send = { messageId: 'client-message', providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'build',
      antigravity: { fingerprint: antigravityPromptFingerprint('Review the code') } };
    const calls = [];
    const { bindings } = await resolveAntigravityBindings({ sessionId: `nag_${NATIVE_ID}`,
      entries: [{ step_index: 0, type: 'USER_INPUT', content: '/plan Review the code' }],
      registry: { sendRecords: async () => new Map([[send.messageId, send]]), bindAntigravityMessage: async (...args) => { calls.push(args); } },
    });
    expect(bindings.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('prefers a literal submitted prefix over a transformed Plan candidate', async () => {
    const planned = { messageId: 'planned', agent: 'plan', antigravity: { fingerprint: antigravityPromptFingerprint('Review the code') } };
    const literal = { messageId: 'literal', agent: 'build', antigravity: { fingerprint: antigravityPromptFingerprint('/plan Review the code') } };
    const { bindings } = await resolveAntigravityBindings({ sessionId: `nag_${NATIVE_ID}`,
      entries: [{ step_index: 0, type: 'USER_INPUT', content: '/plan Review the code' }],
      registry: { sendRecords: async () => new Map([[planned.messageId, planned], [literal.messageId, literal]]), bindAntigravityMessage: async () => {} },
    });
    expect(bindings.get(0)?.messageId).toBe(literal.messageId);
  });

  it('orders identical unbound sends by sentAt even when registry insertion order changed', async () => {
    const fingerprint = antigravityPromptFingerprint('Repeated question');
    const earlier = { messageId: 'earlier', agent: 'build', sentAt: 1000, antigravity: { fingerprint } };
    const later = { messageId: 'later', agent: 'build', sentAt: 15000, antigravity: { fingerprint } };
    const calls = [];
    const { bindings } = await resolveAntigravityBindings({
      sessionId: `nag_${NATIVE_ID}`,
      entries: [
        { step_index: 967, type: 'USER_INPUT', content: '<USER_REQUEST>\nRepeated question\n</USER_REQUEST>' },
        { step_index: 968, type: 'USER_INPUT', content: '<USER_REQUEST>\nRepeated question\n</USER_REQUEST>' },
      ],
      registry: {
        sendRecords: async () => new Map([[later.messageId, later], [earlier.messageId, earlier]]),
        bindAntigravityMessage: async (...args) => { calls.push(args); },
      },
    });
    expect(bindings.get(967)?.messageId).toBe('earlier');
    expect(bindings.get(968)?.messageId).toBe('later');
    expect(calls).toEqual([
      [`nag_${NATIVE_ID}`, 'earlier', 967],
      [`nag_${NATIVE_ID}`, 'later', 968],
    ]);
  });

  it.each([
    [
      'googleplay 框架装好了吗',
      '<USER_REQUEST>\ngoogleplay 框架装好了吗\n\n<openchamber-instructions>\nContinue this same conversation using the historical context below.\n<conversation-history>\n[user]\n<USER_REQUEST>earlier</USER_REQUEST>\n<truncated 696737 bytes>\n\nNOTE: The output was truncated because it was too long.',
    ],
    [
      'googleplay 框架装好了吗',
      '<USER_REQUEST>\ngoogleplay 框架装好了吗\n\n<openchamber-instructions>\nInstructions from: /home/user/.config/opencode/AGENTS.md\nBackground command completions arrive fro\n<truncated 2395 bytes>\n</PLAN>\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nModel Selection\n</USER_SETTINGS_CHANGE>',
    ],
    [
      'Here is the log:\n<truncated 100 bytes>\nWhy did it fail?',
      '<USER_REQUEST>\nHere is the log:\n<truncated 100 bytes>\nWhy did it fail?\n<truncated 1800 bytes>\ntail of instructions\n</openchamber-instructions>\n\n<openchamber-instructions>\nglobal rules\n</openchamber-instructions>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>',
    ],
    [
      'Here is the log:\n<truncated 100 bytes>\nWhy did it fail?',
      '<USER_REQUEST>\nHere is the log:\n<truncated 100 bytes>\nWhy did it fail?\n\n<openchamber-instructions>\nglobal rules\n</openchamber-instructions>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>',
    ],
    [
      'Here is the log:\n<truncated 100 bytes>\nWhy did it fail?',
      '<USER_REQUEST>\nHere is the log:\n<truncated 100 bytes>\nWhy did it fail?\n\n<openchamber-instructions>\nhidden\n<truncated 2000 bytes>\n</ADDITIONAL_METADATA>',
    ],
  ])('strips hidden instructions and envelopes when agy truncates USER_INPUT (%#)', async (promptText, content) => {
    const rawWithHistory = `${promptText}\n\n<openchamber-instructions>\n<conversation-history>\n<USER_REQUEST>inner</USER_REQUEST>\n</conversation-history>\n</openchamber-instructions>`;
    const send = { messageId: 'client-message', providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'build',
      antigravity: { fingerprint: antigravityPromptFingerprint(rawWithHistory) } };
    const { bindings } = await resolveAntigravityBindings({
      sessionId: `nag_${NATIVE_ID}`,
      entries: [{ step_index: 0, type: 'USER_INPUT', content }],
      registry: { sendRecords: async () => new Map([[send.messageId, send]]), bindAntigravityMessage: async () => {} },
    });
    expect(bindings.get(0)?.messageId).toBe(send.messageId);
    const records = project([{ step_index: 0, type: 'USER_INPUT', content }], bindings);
    expect(records[0].parts[0].text).toBe(promptText);
  });
});

describe('Antigravity saved tool outcomes', () => {
  it.each(['read_file', 'view_file'])('reports a successful %s skill read once during streaming and history recovery', async (name) => {
    const events = [];
    const sessionId = `nag_${NATIVE_ID}`;
    const request = { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] };
    const projection = createAntigravityLiveProjection({
      sessionId, nativeId: NATIVE_ID, directory: '/repo', request,
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
    });
    const path = '.agents/skills/demo/SKILL.md';
    const parameters = name === 'read_file' ? { Path: path } : { AbsolutePath: path };
    const tool = { step_index: 2, step_type: 'tool', tool_info: { name, parameters, output: 'Guide', error: null } };
    const skills = () => projection.records().flatMap((record) => record.parts).filter((part) => part.tool === 'skill');
    await projection.applyStep({ ...tool, state: 'ACTIVE' }, 2, async () => {});
    expect(skills()).toEqual([]);
    await projection.applyStep({ ...tool, state: 'DONE' }, 3, async () => {});
    await projection.applyStep({ ...tool, state: 'DONE' }, 4, async () => {});
    const [read, skill] = projection.records()[1].parts;
    expect(read).toMatchObject({ tool: 'read', state: { status: 'completed', output: 'Guide' } });
    expect(skill).toMatchObject({
      tool: 'skill', sessionID: sessionId, messageID: read.messageID,
      state: { input: { id: 'demo', name: 'demo' }, status: 'completed', time: read.state.time,
        metadata: { nativeBackend: 'antigravity', dir: '/repo/.agents/skills/demo' } },
    });
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name, args: parameters }] },
      { step_index: 2, type: 'GENERIC', content: 'Guide' },
    ], new Map([[0, { messageId: request.messageID, ...request.model, agent: 'build' }]]));
    expect(history[1].parts[1]).toMatchObject({ id: skill.id, callID: skill.callID, tool: 'skill', state: { input: skill.state.input } });
    projection.restoreMissingHistory(history);
    projection.restoreMissingHistory(history);
    expect(skills()).toHaveLength(1);
    expect(events.filter(({ payload }) => payload.type === 'message.part.updated' && payload.properties.part.tool === 'skill')).toHaveLength(1);
  });

  it('requires a confirmed read with a complete path to show skill activity', () => {
    const read = { name: 'read_file', args: { Path: '/repo/skills/demo/SKILL.md' } };
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [read, read, read, read, read, read], truncated_fields: ['tool_calls[2].args.Path'] },
      { step_index: 2, type: 'GENERIC', status: 'ERROR', content: 'Denied' },
      { step_index: 3, type: 'GENERIC', status: 'CANCELED' },
      { step_index: 4, type: 'GENERIC', content: 'Partial' },
      { step_index: 5, type: 'GENERIC', status: 'RUNNING' },
      { step_index: 6, type: 'GENERIC', status: 'DONE', error: 'Read failed' },
    ]);
    expect(records[1].parts.map((part) => part.tool)).toEqual(Array(6).fill('read'));
    expect(records[1].parts[4].state).toMatchObject({ status: 'error', error: 'Read failed' });
  });

  it('recovers a missing skill result without overriding a failed live read', async () => {
    const projection = createAntigravityLiveProjection({
      sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'live-user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'test' }, agent: 'build', parts: [] },
    });
    const read = (name) => ({ name: 'read_file', args: { Path: `/skills/${name}/SKILL.md` } });
    const calls = [read('blocked'), read('retrieved')];
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Working' }, 2, async () => {});
    for (const [index, call] of calls.entries()) {
      await projection.applyStep({
        step_index: index + 2, step_type: 'tool', state: index === 0 ? 'ERROR' : 'ACTIVE',
        tool_info: { name: call.name, parameters: call.args, output: '', error: null },
      }, 3, async () => {});
    }
    projection.finish({ outcome: 'success', time: 4, response: 'Working' });
    projection.restoreMissingHistory(project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Working', tool_calls: calls },
      { step_index: 2, type: 'GENERIC', content: 'Guide' },
      { step_index: 3, type: 'GENERIC', content: 'Guide' },
    ], new Map([[0, { messageId: 'live-user', providerID: 'antigravity-native', modelID: 'test', agent: 'build' }]])));
    expect(projection.records()[1].parts.filter((part) => part.tool === 'skill').map((part) => part.state.input.id)).toEqual(['retrieved']);
  });

  it('shows recorded replacement excerpts and identifies their source after logical projection', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Edit' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/repo/a.txt', Target: 'before\n', Replacement: 'after\n' } }] },
      { step_index: 2, type: 'GENERIC', content: 'Applied' },
    ]);
    expect(records[1].parts[0].state.metadata).toMatchObject({
      nativeBackend: 'antigravity', nativeDiffScope: 'replacement',
      files: [{ filePath: '/repo/a.txt', diff: expect.stringContaining('-before\n+after\n') }],
    });
    const failed = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Edit' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/repo/a.txt', Target: 'before', Replacement: 'after' } }] },
      { step_index: 2, type: 'GENERIC', status: 'ERROR', content: 'Denied' },
    ])[1].parts[0];
    expect(failed.state.metadata.files).toBeUndefined();
  });

  it.each(['tool_calls[0].args.Edits[0].Replacement', '/tool_calls/0/args/Edits/0/Replacement'])(
    'keeps the intact edit preview when %s is truncated in history and ACP',
    async (reference) => {
      const sessionId = `nag_${NATIVE_ID}`;
      const directory = '/repo';
      const paths = ['/repo/partial.txt', '/repo/intact.txt'];
      const steps = [
        { step_index: 0, type: 'USER_INPUT', content: 'Edit two files' },
        { step_index: 1, type: 'PLANNER_RESPONSE', truncated_fields: [reference],
          tool_calls: paths.map((Path, index) => ({ name: 'edit_file', args: {
            Path, Edits: [{ Target: 'before', Replacement: index === 0 ? 'incomplete' : 'intact' }],
          } })) },
        { step_index: 2, type: 'GENERIC', content: 'Applied' },
        { step_index: 3, type: 'GENERIC', content: 'Applied' },
      ];
      const { entries } = parseAgyTranscript(steps.map((step) => JSON.stringify({ status: 'DONE', ...step })).join('\n') + '\n', { encodedArguments: false });
      const emitted = [];
      const turn = createAgyAcpTurn({
        sessionId: NATIVE_ID, emit: (frame) => emitted.push(frame), trace: {
          lastIndex: () => -1,
          firstIndex: (kind, after) => entries.find((entry) => entry.step_index > after
            && entry.type === (kind === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
          savedAfter: (after) => entries.filter((entry) => entry.step_index > after),
          finalResponse: () => null,
          close: () => {},
        },
      });
      turn.update({ sessionUpdate: 'tool_call', toolCallId: 'one', name: 'edit_file' });
      turn.update({ sessionUpdate: 'tool_call', toolCallId: 'two', name: 'edit_file' });
      const live = createAntigravityLiveProjection({
        sessionId, nativeId: NATIVE_ID, directory, publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
        request: { messageID: 'user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
      });
      for (const frame of emitted) {
        if (frame.event === 'step_update') await live.applyStep(frame.step_update, 2, async () => {});
      }
      const saved = projectAntigravityHistory({ sessionId, nativeId: NATIVE_ID, directory, entries, bindings: new Map() });
      for (const records of [saved, live.records()]) {
        const edits = records.flatMap((record) => record.parts).filter((part) => part.tool === 'edit');
        expect(edits).toHaveLength(2);
        expect(edits[0].state.metadata).toMatchObject({ nativeInputTruncated: true });
        expect(edits[0].state.metadata).not.toHaveProperty('diff');
        expect(edits[1].state.metadata).not.toHaveProperty('nativeInputTruncated');
        expect(edits[1].state.metadata.diff).toContain('+intact');
      }
    },
  );

  it('keeps a timed-out generation separate from confirmed tool calls and its successful retry', () => {
    const timeout = 'API error (attempt 1): stream idle timeout';
    const command = { name: 'run_command', args: { CommandLine: 'git status' } };
    const steps = [
      { step_index: 0, type: 'USER_INPUT', content: 'Check the workspace' },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'ERROR', error: timeout,
        tool_calls: [{ name: 'read_file', args: { Path: '/repo/missing.txt' } }, command, command, command] },
      { step_index: 2, type: 'GENERIC', status: 'ERROR', error: 'file does not exist' },
      { step_index: 3, type: 'ERROR_MESSAGE', error: timeout },
      { step_index: 4, type: 'PLANNER_RESPONSE', tool_calls: [command] },
      { step_index: 5, type: 'GENERIC', content: 'Command exited with code 0.\nClean working tree' },
      { step_index: 6, type: 'PLANNER_RESPONSE', content: 'Workspace checked.' },
    ];
    const { entries } = parseAgyTranscript(steps.map((step) => JSON.stringify({ status: 'DONE', ...step })).join('\n') + '\n');
    const frames = [];
    const type = { user: 'USER_INPUT', planner: 'PLANNER_RESPONSE', error: 'ERROR_MESSAGE' };
    const turn = createAgyAcpTurn({
      sessionId: NATIVE_ID, emit: (frame) => frames.push(frame), trace: {
        lastIndex: () => -1,
        firstIndex: (kind, after) => entries.find((entry) => entry.step_index > after && entry.type === type[kind])?.step_index ?? null,
        savedAfter: (after) => entries.filter((entry) => entry.step_index > after),
        finalResponse: () => null,
      },
    });
    const readResult = entries[2];
    entries[2] = { ...readResult, status: 'RUNNING', error: undefined };
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'original-read', name: 'read_file' });
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'original-read' });
    expect(frames.filter(({ step_update: step }) => step?.step_type === 'tool').map(({ step_update: step }) => [step.step_index, step.state]))
      .toEqual([[2, 'RUNNING']]);
    entries[2] = readResult;
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'command-retry', name: 'run_command' });
    const tools = frames.flatMap(({ step_update: step }) => step?.step_type === 'tool' ? [[step.step_index, step.state]] : []);
    expect(tools).toEqual([[2, 'RUNNING'], [2, 'ERROR'], [5, 'ACTIVE'], [5, 'DONE']]);
    turn.finish('end_turn');
    expect(frames.at(-1)?.result).toMatchObject({ status: 'SUCCESS', response: 'Workspace checked.' });

    const saved = project(steps);
    const savedTools = saved.flatMap(({ parts }) => parts.filter((part) => part.type === 'tool'));
    expect(savedTools.map((part) => [part.tool, part.state.status])).toEqual([['read', 'error'], ['bash', 'completed']]);
    expect(saved.find((record) => record.info.finish === 'error')?.info.error?.data?.message).toBe(timeout);
    const stats = antigravityStatisticsRecords({ nativeId: NATIVE_ID, entries, sends: new Map(), tools: 'detail' });
    expect(stats.flatMap(({ parts }) => parts.filter((part) => part.type === 'tool')).map((part) => [part.tool, part.state.status]))
      .toEqual([['read', 'error'], ['bash', 'completed']]);
  });

  it('scopes a saved permission denial to its turn and accepts a later native final response', () => {
    const send = { messageId: 'client-message', providerID: 'antigravity-native', modelID: 'gemini-test', agent: 'plan',
      antigravity: { stepIndex: 0, denial: { actions: ['read_file'], time: 1000 } } };
    const entries = [
      { step_index: 0, type: 'USER_INPUT', content: 'Read' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: {} }] },
      { step_index: 3, type: 'USER_INPUT', content: 'Continue' },
      { step_index: 4, type: 'PLANNER_RESPONSE', content: 'New answer' },
    ];
    const render = (steps) => projectAntigravityHistory({
      sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo', bindings: new Map([[0, send]]),
      entries: parseAgyTranscript(steps.map((step) => JSON.stringify({ status: 'DONE', ...step })).join('\n') + '\n').entries,
    });
    const records = render(entries);
    expect(records[1].info).toMatchObject({ parentID: send.messageId, finish: 'error', error: { data: { message: expect.stringContaining('read_file') } } });
    expect(records[1].parts[0].state.error).toContain('Interactive permission approvals are unavailable');
    expect(records.at(-1).info.error).toBeUndefined();
    const recovered = render([...entries.slice(0, 2), { step_index: 2, type: 'PLANNER_RESPONSE', content: 'Complete saved answer' }, ...entries.slice(2)]);
    expect(recovered.find((record) => record.parts.some((part) => part.type === 'text' && part.text === 'Complete saved answer')).info.error).toBeUndefined();
    expect(recovered.every((record) => record.info.error === undefined)).toBe(true);
    const missingPlanner = render(entries.filter((entry) => entry.step_index !== 1));
    expect(missingPlanner[1].info).toMatchObject({ parentID: send.messageId, finish: 'error' });
    expect(missingPlanner.at(-1).info.error).toBeUndefined();
  });

  it.each([0, 2])('restores background command exit %s on the original tool', (exit) => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Build' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"build"' } }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Created At: earlier\r\nTool is running as a background task with task id: ${NATIVE_ID}/task-2\r\nTask Description: build` },
      { step_index: 3, type: 'SYSTEM_MESSAGE', created_at: '2026-10-31T02:01:00Z', content: completion(NATIVE_ID, exit) },
    ]);
    const part = records[1].parts[0];
    expect(part.state.status).toBe(exit === 0 ? 'completed' : 'error');
    expect(part.state.output ?? part.state.error).toBe(`Command exited with code ${exit}.\n\nCommand output:\nBuild result`);
    expect(part.state.metadata.exit).toBe(exit);
    expect(part.state.time.end - part.state.time.start).toBe(60_000);
    expect(JSON.stringify(part)).not.toContain('untrusted');
  });

  it('shows what a command changed from the record saved under the conversation that ran it', () => {
    const SOURCE_ID = '01a0d2a6-b55b-7162-a837-c62053537e00';
    const record = (file) => ({ files: [{ filePath: `/repo/${file}`, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] }], moreFiles: 0, changedFiles: [`/repo/${file}`] });
    const saved = new Map([
      [toolCallId(SOURCE_ID, 2), record('inherited.txt')],
      [toolCallId(NATIVE_ID, 5), record('own.txt')],
      [toolCallId(NATIVE_ID, 8), record('background.txt')],
    ]);
    const command = (index, content, status = 'DONE') => [
      { step_index: index - 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: `python3 step${index}.py` } }] },
      { step_index: index, type: 'GENERIC', status, content },
    ];
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Edit' },
      ...command(2, 'Command exited with code 0.'),
      { step_index: 3, type: 'USER_INPUT', content: 'Again' },
      ...command(5, 'Command exited with code 0.'),
      { step_index: 6, type: 'USER_INPUT', content: 'In the background' },
      ...command(8, `Tool is running as a background task with task id: ${NATIVE_ID}/task-8\n`, 'RUNNING'),
      { step_index: 9, type: 'SYSTEM_MESSAGE', content: completion(NATIVE_ID, 0).replaceAll('task-2', 'task-8') },
    ], new Map(), { inheritedTaskOwners: new Map([[2, SOURCE_ID]]), commandChangesFor: (callId) => saved.get(callId) ?? null });

    const commands = records.flatMap((entry) => entry.parts).filter((part) => part.type === 'tool' && part.tool === 'bash');
    expect(commands.map((part) => part.state.metadata.files?.map((file) => file.filePath))).toEqual([['/repo/inherited.txt'], ['/repo/own.txt'], undefined]);
    expect(commands[1].state.metadata.recordedFileChanges).toEqual({ withoutDiff: [], unnamed: 0 });
  });

  it('does not call unfinished history running or accept another conversation task result', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Build' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: {} }] },
      { step_index: 2, type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${NATIVE_ID}/task-2\n` },
      { step_index: 3, type: 'SYSTEM_MESSAGE', content: completion('01a0d2a6-b55b-7162-a837-c62053537e00', 0) },
    ]);
    expect(records[1].parts[0].state).toMatchObject({ status: 'error', error: 'Antigravity tool completion was not recorded' });
  });

  it('preserves native errors and tool-level truncation without a truncated_fields flag', () => {
    const records = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Read' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: {} }, { name: 'run_command', args: {} }] },
      { step_index: 2, type: 'GENERIC', status: 'ERROR', content: 'file does not exist' },
      { step_index: 3, type: 'GENERIC', content: 'Command exited with code 0.\n<truncated 100 of 200 bytes from the middle of the output>' },
    ]);
    expect(records[1].parts[0].state).toMatchObject({ status: 'error', error: 'file does not exist' });
    expect(records[1].parts[1].state).toMatchObject({ status: 'completed', metadata: { nativeOutputTruncated: true, exit: 0 } });
  });
});

describe('Antigravity final response reconciliation', () => {
  it.each([0, 40])('recovers missing saved usage while preserving live timing and known output %s', async (output) => {
    const events = [];
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: `nag_u_${NATIVE_ID.replaceAll('-', '')}_0`, sentAt: 1000, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Working' }, 2000, async () => {});
    await projection.applyStep({ step_index: 3, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Final' }, 3000, async () => {});
    await projection.applyStep({ step_index: 3, step_type: 'agent_response', state: 'DONE', text_delta: ' answer',
      usage: { input_tokens: 20, output_tokens: output, thinking_tokens: 0, cache_read_tokens: 0 },
    }, 4000, async () => {});
    projection.finish({ outcome: 'success', response: 'Final answer', error: '', time: 5000 });
    const assistants = projection.records().filter((record) => record.info.role === 'assistant');
    expect(assistants[0].info.tokens).toBeUndefined();
    const original = structuredClone(assistants);
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Working', input_tokens: 100, output_tokens: 30, thinking_tokens: 10, cache_read_tokens: 50 },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Final answer', input_tokens: 250, output_tokens: 140, thinking_tokens: 5, cache_read_tokens: 150 },
    ]);
    const before = events.length;
    projection.restoreMissingHistory(history);
    expect(assistants[0].info.tokens).toMatchObject({ input: 100, output: 20, reasoning: 10, cache: { read: 50, write: 0 } });
    expect(assistants[1].info.tokens).toEqual(original[1].info.tokens);
    expect(assistants.map((record) => record.info.time)).toEqual(original.map((record) => record.info.time));
    expect(assistants.map((record) => record.parts)).toEqual(original.map((record) => record.parts));
    expect(events.slice(before).map((event) => event.payload.type)).toEqual(['message.updated']);
    const settled = events.length;
    projection.restoreMissingHistory(history);
    expect(events).toHaveLength(settled);
  });

  it('keeps usage unknown when neither stream nor saved history reports it', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: `nag_u_${NATIVE_ID.replaceAll('-', '')}_0`, sentAt: 1000, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: 'Done' }, 2000, async () => {});
    projection.finish({ outcome: 'success', response: 'Done', error: '', time: 3000 });
    projection.restoreMissingHistory(project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Done' },
    ]));
    expect(projection.records().find((record) => record.info.role === 'assistant').info.tokens).toBeUndefined();
  });

  it('keeps a tool first observed at completion inside a valid time interval', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'user', sentAt: 1000, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'DONE', tool_name: 'read_file',
      tool_info: { name: 'read_file', parameters: { Path: '/repo/file' }, output: 'Done', error: null },
    }, 2000, async () => {});
    projection.finish({ outcome: 'success', response: 'Done', error: '', time: 3000 });
    const record = projection.records().find((candidate) => candidate.parts.some((part) => part.type === 'tool'));
    const tool = record.parts.find((part) => part.type === 'tool');
    expect(tool.state.time.start).toBeGreaterThanOrEqual(record.info.time.created);
    expect(tool.state.time.end).toBeGreaterThanOrEqual(tool.state.time.start);
    expect(tool.state.time.end).toBeLessThanOrEqual(record.info.time.completed);
  });

  it('marks truncated native compaction summaries as incomplete context', () => {
    const records = project([{ step_index: 0, type: 'CHECKPOINT', content: 'Partial summary', truncated_fields: ['content'] }]);
    expect(records[0].info).toMatchObject({ role: 'compaction', metadata: { nativeOutputTruncated: true } });
  });

  it('recovers a completed compaction summary instead of retaining a running stream placeholder', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: `nag_u_${NATIVE_ID.replaceAll('-', '')}_0`, sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 3, step_type: 'checkpoint', state: 'ACTIVE' }, 2, async () => {});
    projection.finish({ outcome: 'success', response: 'Done', error: '', time: 3 });
    expect(projection.records().find((record) => record.info.role === 'compaction').info.status).toBe('failed');
    projection.restoreMissingHistory(project([
      { step_index: 0, type: 'USER_INPUT', content: 'Work' },
      { step_index: 3, type: 'CHECKPOINT', content: 'Complete saved summary' },
    ]));
    expect(projection.records().find((record) => record.info.role === 'compaction').info).toMatchObject({ status: 'completed', summary: 'Complete saved summary' });
    expect(projection.records().find((record) => record.info.role === 'compaction').info.error).toBeUndefined();
  });

  it('keeps an INVALID edit failed when complete native arguments arrive', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: '' }, 2, async () => {});
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'INVALID',
      tool_info: { name: 'edit_file', parameters: { Path: '/repo/file.txt' }, output: 'Rejected', error: null },
    }, 3, async () => {});
    projection.restoreGenerations([{ step_index: 1, status: 'DONE', tool_calls: [
      { name: 'edit_file', args: { Path: '/repo/file.txt', Target: 'before', Replacement: 'after' }, argumentsEncoded: false },
    ] }]);
    const part = projection.records().flatMap((record) => record.parts).find((part) => part.type === 'tool');
    expect(part.state).toMatchObject({ status: 'error', error: 'Rejected' });
    expect(part.state.metadata).not.toHaveProperty('diff');
  });

  it('recovers completed write content while preserving truncated markers and encoded preview flags', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'DONE', text_delta: '' }, 2, async () => {});
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'DONE',
      tool_info: { name: 'write_file', parameters: { Path: '/repo/created.ts', Content: 'partial', args_truncated: true }, output: '', error: null },
    }, 3, async () => {});
    await projection.applyStep({ step_index: 3, step_type: 'tool', state: 'DONE',
      tool_info: { name: 'write_file', parameters: { Path: '/repo/malformed.ts' }, output: '', error: null },
    }, 4, async () => {});
    await projection.applyStep({ step_index: 4, step_type: 'tool', state: 'INVALID',
      tool_info: { name: 'write_file', parameters: { Path: '/repo/rejected.ts' }, output: 'Rejected', error: null },
    }, 5, async () => {});
    expect(projection.records()[1].parts[1].state.metadata.nativeInputTruncated).toBe(true);
    projection.restoreGenerations([{ step_index: 1, status: 'DONE', truncated_fields: ['tool_calls'], tool_calls: [
      { name: 'write_file', args: { Path: '/repo/created.ts', Content: 'shortened' }, argumentsEncoded: false },
      { name: 'write_file', args: { Path: '/repo/malformed.ts' }, argumentsEncoded: false },
      { name: 'write_file', args: { Path: '/repo/rejected.ts', Content: 'ignored' }, argumentsEncoded: false },
    ] }]);
    expect(projection.records()[1].parts[1].state.input.content).toBe('partial');
    expect(projection.records()[1].parts[1].state.metadata.nativeInputTruncated).toBe(true);
    projection.restoreGenerations([{ step_index: 1, status: 'DONE', tool_calls: [
      { name: 'write_file', args: { Path: '/repo/created.ts', Content: 'export const ready = true;\n' }, argumentsEncoded: false },
      { name: 'write_file', args: { Path: '/repo/malformed.ts' }, argumentsEncoded: false },
      { name: 'write_file', args: { Path: '/repo/rejected.ts', Content: 'ignored' }, argumentsEncoded: false },
    ] }]);
    const tools = projection.records()[1].parts.filter((part) => part.type === 'tool');
    expect(tools[0].state.input).toEqual({ filePath: '/repo/created.ts', content: 'export const ready = true;\n' });
    expect(tools[0].state.metadata).not.toHaveProperty('nativeInputTruncated');
    expect(tools[1].state.input.content).toBeUndefined();
    expect(tools[2].state).toMatchObject({ status: 'error', error: 'Rejected' });
    expect(tools[2].state.input.content).toBeUndefined();

    const saved = projectAntigravityHistory({
      sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo', bindings: new Map(),
      entries: [
        { step_index: 0, type: 'USER_INPUT', content: 'Write' },
        { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', truncated_fields: [], tool_calls: [
          { name: 'write_file', args: { Path: '/repo/truncated.ts', Content: 'part', args_truncated: true }, argumentsEncoded: false },
          { name: 'write_file', args: { Path: '"/repo/preview.ts"', Content: '"whole"', truncated: 'false', truncated_fields: '[]' }, argumentsEncoded: true },
          { name: 'call_mcp_tool', args: { ServerName: 'demo', ToolName: 'save', Arguments: { content: { nested: 1 } } }, argumentsEncoded: false },
        ] },
        { step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Created file.' },
        { step_index: 3, type: 'GENERIC', status: 'DONE', content: 'Created file.' },
        { step_index: 4, type: 'GENERIC', status: 'DONE', content: 'Saved.' },
      ],
    });
    expect(saved[1].parts[0].state.metadata.nativeInputTruncated).toBe(true);
    expect(saved[1].parts[1].state.metadata.nativeInputTruncated).toBeUndefined();
    expect(saved[1].parts[1].state.input).toMatchObject({ filePath: '/repo/preview.ts', content: 'whole' });
    expect(saved[1].parts[2].state.metadata.nativeInputTruncated).toBeUndefined();
  });

  it('fills partial streamed arguments from complete history without republishing unchanged records', async () => {
    const events = [];
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: `nag_u_${NATIVE_ID.replaceAll('-', '')}_0`, sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'plan', parts: [] },
    });
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'ERROR', tool_name: 'edit_file',
      tool_info: { name: 'edit_file', parameters: { Path: '/repo/file.txt' }, output: '', error: { type: 'TOOL_ERROR', message: 'Permission denied' } },
    }, 2, async () => {});
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Plan' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: '/repo/file.txt', Target: 'before', Replacement: 'after' } }] },
      { step_index: 2, type: 'GENERIC', status: 'ERROR', content: 'Permission denied' },
    ]);
    projection.restoreMissingHistory(history);
    const part = projection.records().flatMap((record) => record.parts).find((part) => part.type === 'tool');
    expect(part).toMatchObject({ tool: 'edit', state: { status: 'error', error: 'Permission denied', input: { filePath: '/repo/file.txt', oldString: 'before', newString: 'after' } } });
    const before = events.length;
    projection.restoreMissingHistory(history);
    expect(events.length).toBe(before);
  });

  it('does not invent success for a missing tool result and recovers a later durable completion', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: `nag_u_${NATIVE_ID.replaceAll('-', '')}_0`, sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 2, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'build' }, output: '', error: null } }, 2, async () => {});
    projection.finish({ outcome: 'success', response: 'Finished', error: '', time: 3 });
    expect(projection.records().flatMap((record) => record.parts).find((part) => part.type === 'tool').state.status).toBe('error');
    const history = project([
      { step_index: 0, type: 'USER_INPUT', content: 'Build' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'build' } }] },
      { step_index: 2, type: 'GENERIC', content: 'Command exited with code 0.\nSaved result' },
    ]);
    projection.restoreMissingHistory(history);
    expect(projection.records().flatMap((record) => record.parts).find((part) => part.type === 'tool').state).toMatchObject({ status: 'completed', output: 'Command exited with code 0.\nSaved result' });
  });

  it('keeps a running command open until its nonzero completion arrives', async () => {
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${NATIVE_ID}`, nativeId: NATIVE_ID, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: () => {} }),
      request: { messageID: 'user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    const tool = { step_index: 2, step_type: 'tool', tool_name: 'run_command',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'build' }, output: 'Started', error: null },
    };
    await projection.applyStep({ ...tool, state: 'RUNNING' }, 2, async () => {});
    expect(projection.records().at(-1).parts[0].state.status).toBe('running');
    const output = 'Command exited with code 2.\n<truncated 100 of 200 bytes from the middle of the output>';
    await projection.applyStep({ ...tool, state: 'DONE', tool_info: { ...tool.tool_info, output } }, 3, async () => {});
    expect(projection.records().at(-1).parts[0].state).toMatchObject({ status: 'error', error: output, metadata: { exit: 2, nativeOutputTruncated: true } });
    await projection.applyStep({ ...tool, state: 'RUNNING' }, 4, async () => {});
    expect(projection.records().at(-1).parts[0].state.status).toBe('error');
  });

  it.each(['Complete answer', 'Corrected final response'])('reconciles %s without replaying an existing prefix', async (response) => {
    const events = [];
    const nativeId = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
    const projection = createAntigravityLiveProjection({ sessionId: `nag_${nativeId}`, nativeId, directory: '/repo',
      publisher: createNativeEventPublisher({ publishNativeEvent: (event) => events.push(event) }),
      request: { messageID: 'user', sentAt: 1, model: { providerID: 'antigravity-native', modelID: 'gemini-test' }, agent: 'build', parts: [] },
    });
    await projection.applyStep({ step_index: 1, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Complete' }, 2, async () => {});
    const previous = events.length;
    projection.finish({ outcome: 'success', response, error: '', time: 3 });
    projection.finish({ outcome: 'success', response, error: '', time: 4 });
    expect(projection.records().at(-1).parts[0].text).toBe(response);
    const deltas = events.slice(previous).filter((event) => event.payload.type === 'message.part.delta').map((event) => event.payload.properties.delta);
    expect(deltas).toEqual(response.startsWith('Complete') ? [' answer'] : []);
  });
});
