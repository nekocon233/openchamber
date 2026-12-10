import { describe, expect, it } from 'vitest';
import { agyProcessArgs } from './process.js';
import { createAgyAcpTurn } from './acp-turn.js';
import { createAgyAcp } from './acp.js';
import { createQuestionRegistry } from '../questions.js';

describe('Antigravity ACP questions', () => {
  const directory = '/fixture';
  const sessionId = '2bf3cf66-a910-4fc3-ad3c-5d42ec0932ba';
  const toolCallId = 'tool-fixture';
  const formId = 'request-fixture';
  const options = (labels) => labels.map((title, index) => ({ const: String(index + 1), title }));
  const singleChoice = (title, labels) => ({ type: 'string', title, oneOf: options(labels) });
  const other = { type: 'string', title: 'Other' };

  const start = async () => {
    const outbound = [];
    const frames = [];
    const events = [];
    const registry = createQuestionRegistry({ publish: (_, event) => events.push(event.type) });
    const wire = createAgyAcp({
      cwd: directory,
      trace: () => ({ lastIndex: () => -1, firstIndex: () => null, savedAfter: () => [], finalResponse: () => null, close: () => {} }),
      askQuestion: (input) => registry.ask({ ...input, directory, sessionID: sessionId }),
      emit: (frame) => frames.push(frame),
      fail: (error) => { throw error; },
      writeLine: async (line) => {
        const frame = JSON.parse(line);
        outbound.push(frame);
        if (frame.method === 'initialize') receive({ id: frame.id, result: { protocolVersion: 1 } });
        if (frame.method === 'session/new') receive({ id: frame.id, result: { sessionId } });
      },
    });
    const receive = (frame) => wire.receive(JSON.stringify({ jsonrpc: '2.0', ...frame }));
    const ask = (properties, session = sessionId) => {
      receive({
        method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', name: 'ask_question', toolCallId } },
      });
      receive({
        id: formId, method: 'elicitation/create',
        params: { sessionId: session, toolCallId, mode: 'form', requestedSchema: { type: 'object', properties } },
      });
    };
    await wire.initialize();
    wire.preparePrompt();
    await wire.prompt('Review the plan');
    expect(outbound[0].params.clientCapabilities.elicitation).toEqual({ form: {} });
    return {
      wire, registry, events, ask, frames, receive,
      response: () => outbound.find(({ id }) => id === formId),
      end: () => receive({ id: outbound.find(({ method }) => method === 'session/prompt').id, result: { stopReason: 'end_turn' } }),
    };
  };

  it('sends selected values and free-form answers through the pending ACP request', async () => {
    const h = await start();
    h.ask({
      q1: singleChoice('Which scope?', ['File', 'Module']), q1_other: other,
      q2: { type: 'array', title: 'Which checks?', items: { anyOf: options(['Lint', 'Tests']) } }, q2_other: other,
    });
    const [request] = h.registry.list(directory);
    expect(request.questions).toMatchObject([{ question: 'Which scope?' }, { question: 'Which checks?', multiple: true }]);
    await expect(h.registry.reply(request.id, [['Module']])).rejects.toMatchObject({ status: 400 });
    expect(h.response()).toBeUndefined();
    expect(h.registry.list(directory)).toEqual([request]);

    await h.registry.reply(request.id, [['Module'], ['Lint', 'Tests', 'Browser check']]);
    expect(h.response().result).toEqual({ action: 'accept', content: { q1: '2', q2: ['1', '2'], q2_other: 'Browser check' } });
    expect(h.registry.list(directory)).toEqual([]);
    expect(h.events).toEqual(['question.asked', 'question.replied']);
    h.wire.close(new Error('Test complete'));
  });

  it('sends primitive MCP form values back under their original keys after a valid answer', async () => {
    const h = await start();
    h.receive({ id: formId, method: 'elicitation/create', params: {
      sessionId, mode: 'form', message: 'Choose report details', requestedSchema: { type: 'object',
        required: ['format', 'attempts', 'checks'], properties: {
          format: { type: 'string', oneOf: [{ title: 'Short report', const: 'short' }], default: 'short' },
          note: { type: 'string' },
          published: { type: 'boolean', default: false },
          attempts: { type: 'integer', minimum: 1, maximum: 4 },
          threshold: { type: 'number' },
          checks: { type: 'array', items: { type: 'string', enum: ['lint', 'test'] }, minItems: 1 },
        },
      },
    } });
    const [request] = h.registry.list(directory);
    expect(request.form).toMatchObject({ title: 'Choose report details', fields: [
      { required: true, default: 'short' }, { required: false }, { default: false },
      { minimum: 1, maximum: 4 }, { type: 'number' }, { type: 'multiselect', minItems: 1 },
    ] });
    await expect(h.registry.reply(request.id, [['short'], [], ['false'], ['7'], ['1.25'], ['test']])).rejects.toMatchObject({ status: 400 });
    expect(h.registry.list(directory)).toEqual([request]);
    expect(h.response()).toBeUndefined();
    await h.registry.reply(request.id, [['short'], [], ['false'], ['3'], ['1.25'], ['lint', 'test']]);
    expect(h.response().result).toEqual({ action: 'accept', content: {
      format: 'short', published: false, attempts: 3, threshold: 1.25, checks: ['lint', 'test'],
    } });
    expect(h.registry.list(directory)).toEqual([]);
    h.wire.close(new Error('Test complete'));
  });

  it('defers a marked plan to post-turn approval and refuses forms from another session', async () => {
    const h = await start();
    h.ask({ q1: singleChoice('<openchamber-plan-v1>\nReview the implementation plan.', ['build', 'plan']), q1_other: other });
    expect(h.response().result).toEqual({ action: 'decline' });
    expect(h.registry.list(directory)).toEqual([]);
    h.wire.close(new Error('Test complete'));

    const foreign = await start();
    foreign.ask({ q1: singleChoice('Choose a file', ['A', 'B']), q1_other: other }, 'wrong-session');
    expect(foreign.response().error).toMatchObject({ code: -32602 });
    expect(foreign.registry.list(directory)).toEqual([]);
    foreign.wire.close(new Error('Test complete'));
  });

  it.each(['turn ended', 'session stopped', 'pipe closed'])('withdraws a question when the %s', async (ending) => {
    const h = await start();
    h.ask({ q1: singleChoice('Choose a file', ['A', 'B']), q1_other: other });
    expect(h.registry.list(directory)).toHaveLength(1);
    if (ending === 'turn ended') {
      h.end();
      await new Promise((resolve) => setImmediate(resolve));
      expect(h.frames.at(-1).result).toMatchObject({ status: 'ERROR', error: expect.stringContaining('waiting for a question answer') });
    } else if (ending === 'session stopped') h.wire.cancel();
    else h.wire.close(new Error('ACP pipe closed'));
    expect(h.registry.list(directory)).toEqual([]);
    expect(h.events).toEqual(['question.asked', 'question.rejected']);
    expect(h.response()).toBeUndefined();
    h.wire.close(new Error('Test complete'));
  });
});

describe('Antigravity native execution modes', () => {
  it('does not request full access while discovering a new session before its first selected mode', () => {
    const args = agyProcessArgs({ cwd: '/project', agent: null });
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).not.toContain('--mode');
  });

  it('uses native plan expansion with full tool access', () => {
    const args = agyProcessArgs({ cwd: '/project', agent: 'plan', effort: 'high' });
    expect(args).toContain('--dangerously-skip-permissions');
    expect(args).toContain('--disable-slash-commands=false');
    expect(args[args.indexOf('--mode') + 1]).toBe('plan');
    expect(args[args.indexOf('--effort') + 1]).toBe('high');
    expect(args).not.toContain('--settings');
  });

  it('explicitly leaves saved plan mode when the user chooses build', () => {
    const args = agyProcessArgs({ cwd: '/project', agent: 'build' });
    expect(args[args.indexOf('--mode') + 1]).toBe('accept-edits');
    expect(args).toContain('--dangerously-skip-permissions');
    expect(args).not.toContain('--settings');
  });
});

describe('Antigravity ACP live history', () => {
  const entry = (index, type, fields = {}) => ({
    step_index: index, type, status: 'DONE', truncated_fields: [], tool_calls: [], ...fields,
  });

  it('reconciles a complete reply past a dispatched background command without reading the next turn', () => {
    const frames = [];
    const sessionId = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
    const saved = [
      entry(11, 'USER_INPUT'),
      entry(12, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: {} }] }),
      entry(13, 'GENERIC', { status: 'RUNNING', content: `Tool is running as a background task with task id: ${sessionId}/task-13` }),
      entry(14, 'PLANNER_RESPONSE', { content: 'Saved first reply.' }),
      entry(15, 'SYSTEM_MESSAGE'),
      entry(16, 'USER_INPUT'),
      entry(17, 'PLANNER_RESPONSE', { content: 'Saved follow-up reply.' }),
    ];
    const turn = createAgyAcpTurn({ sessionId, emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 10,
      firstIndex: (type, after) => saved.find((step) => step.step_index > after
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => saved.filter((step) => step.step_index > after),
      finalResponse: () => null,
    } });
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'background', name: 'run_command' });
    turn.finish('end_turn');
    expect(frames).toContainEqual(expect.objectContaining({ step_update: expect.objectContaining({ step_index: 13, state: 'RUNNING' }) }));
    expect(frames.at(-1)?.result).toMatchObject({ status: 'SUCCESS', response: 'Saved first reply.' });
  });

  it('leaves a reply unbound when the first known planner step belongs to the next input', () => {
    const frames = [];
    const saved = [entry(11, 'USER_INPUT'), entry(12, 'USER_INPUT'), entry(13, 'PLANNER_RESPONSE', { content: 'Later reply' })];
    const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 10,
      firstIndex: (type, after) => saved.find((step) => step.step_index > after
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => saved.filter((step) => step.step_index > after),
      finalResponse: () => null,
    } });
    turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Unconfirmed reply' } });
    turn.finish('end_turn');
    expect(frames.filter(({ event }) => event === 'step_update').map(({ step_update }) => step_update.step_index)).toEqual([11]);
    expect(frames.at(-1)?.result).toMatchObject({ status: 'ERROR', response: '' });
  });

  it('keeps the history boundary captured before sending a follow-up', async () => {
    const sessionId = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
    const saved = [];
    const frames = [];
    const prompts = [];
    const receive = (message) => wire.receive(JSON.stringify({ jsonrpc: '2.0', ...message }));
    const wire = createAgyAcp({ cwd: '/fixture', emit: (frame) => frames.push(frame), fail: (error) => { throw error; }, trace: () => ({
      lastIndex: () => saved.at(-1)?.step_index ?? 10,
      firstIndex: (type, after) => saved.find((step) => step.step_index > after
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => saved.filter((step) => step.step_index > after), finalResponse: () => null, close: () => {},
    }), writeLine: async (line) => {
      const request = JSON.parse(line);
      if (request.method === 'initialize') receive({ id: request.id, result: { protocolVersion: 1, agentInfo: { version: '1.5.26' } } });
      if (request.method === 'session/new') receive({ id: request.id, result: { sessionId } });
      if (request.method === 'session/prompt') prompts.push(request.id);
    } });
    const text = (value) => receive({ method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } } });

    await wire.initialize();
    wire.preparePrompt();
    await wire.prompt('First prompt');
    saved.push(entry(11, 'USER_INPUT'), entry(12, 'PLANNER_RESPONSE', { content: 'First reply' }));
    text('First reply');
    saved.push(entry(13, 'USER_INPUT', { content: 'Previously written outside this send' }));
    await wire.steer('Follow-up');
    saved.push(entry(14, 'USER_INPUT'), entry(15, 'PLANNER_RESPONSE', { content: 'Follow-up reply' }));
    await receive({ id: prompts[0], result: { stopReason: 'end_turn' } });
    text('Follow-up reply');
    await receive({ id: prompts[1], result: { stopReason: 'end_turn' } });

    expect(frames.filter(({ step_update: step }) => step?.step_type === 'user_input').map(({ step_update: step }) => step.step_index))
      .toEqual([11, 14]);
    expect(frames.filter(({ event }) => event === 'result').map(({ result }) => result.response)).toEqual(['First reply', 'Follow-up reply']);
    wire.close(new Error('Test complete'));
  });

  it.each(['ahead', 'late', 'index-delayed'])('streams each reply under its native step identity when history is %s', (historyTiming) => {
    const frames = [];
    const saved = [
      entry(11, 'USER_INPUT'),
      entry(12, 'SYSTEM_MESSAGE'),
      entry(13, 'PLANNER_RESPONSE', { content: 'Checking.', tool_calls: [{ name: 'read_file', args: { Path: '/fixture' } }] }),
      entry(14, 'GENERIC', { content: 'Fixture tool output' }),
      entry(15, 'PLANNER_RESPONSE', { content: 'Done.' }),
    ];
    let savedIndex = historyTiming === 'ahead' ? 15 : 12;
    let databaseIndex = historyTiming === 'index-delayed' ? 10 : 15;
    const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 10,
      firstIndex: (type, after) => saved.find((step) => step.step_index > after && step.step_index <= databaseIndex
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => saved.filter(({ step_index: index }) => index > after && index <= savedIndex),
      finalResponse: () => null,
    } });
    const text = (value) => turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });
    text('Check');
    turn.update({ sessionUpdate: 'usage_update' });
    text('ing.');
    turn.update({ sessionUpdate: 'tool_call', toolCallId: 'tool-id', name: 'read_file' });
    if (historyTiming === 'index-delayed') text('Done');
    savedIndex = 15;
    databaseIndex = 15;
    turn.update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool-id' });
    expect(frames.find(({ step_update: step }) => step?.step_index === 14 && step.state === 'DONE')?.step_update.tool_info.output)
      .toBe('Fixture tool output');
    if (historyTiming !== 'index-delayed') {
      expect(frames.some(({ step_update: step }) => step?.step_index === 15)).toBe(false);
      text('Done');
    }
    text('.');
    turn.finish('end_turn');
    const textByStep = new Map();
    for (const { step_update: update } of frames) {
      if (update?.text_delta) textByStep.set(update.step_index, (textByStep.get(update.step_index) ?? '') + update.text_delta);
    }
    expect([...textByStep]).toEqual([[13, 'Checking.'], [15, 'Done.']]);
    expect(frames.filter(({ step_update: step }) => step?.step_type === 'user_input').map(({ step_update: step }) => step.step_index)).toEqual([11]);
    expect(frames.at(-1)?.result).toMatchObject({ status: 'SUCCESS', response: 'Done.' });
  });

  it.each(['missing', 'repeated', 'truncated'])('settles a reply whose native snapshot is %s', (kind) => {
    const frames = [];
    const steps = kind === 'repeated' ? [
      entry(2, 'PLANNER_RESPONSE', { content: 'Complete answer', tool_calls: [{ name: 'read_file', args: {} }] }),
      entry(3, 'GENERIC', { content: 'read succeeded' }),
    ] : kind === 'truncated' ? [entry(2, 'PLANNER_RESPONSE', {
      content: 'Complete ans<truncated 3 bytes>', truncated_fields: ['content'],
    })] : [];
    const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 0,
      firstIndex: (type, after) => type === 'user' ? 1 : type === 'planner' && steps.length && after < 2 ? 2 : null,
      savedAfter: (after) => steps.filter(({ step_index: index }) => index > after),
      finalResponse: () => null,
    } });
    const answer = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Complete answer' } };
    if (kind === 'repeated') {
      turn.update(answer);
      turn.update({ sessionUpdate: 'tool_call', name: 'read_file', toolCallId: 'file-tool' });
    }
    turn.update(answer);
    turn.finish('end_turn');
    const expected = kind !== 'truncated'
      ? { status: 'ERROR', response: '', error: expect.stringContaining('has not saved the reply yet') }
      : { status: 'SUCCESS', response: 'Complete answer' };
    expect(frames.at(-1)?.result).toMatchObject(expected);
  });

  it.each([
    ['matches the whole saved reply', '', 'The native reply was saved.', 'SUCCESS'],
    ['includes the ACP paragraph separator', '', '\n\nThe native reply was saved.', 'SUCCESS'],
    ['matches the saved reply with a streamed prefix', 'The native ', 'reply was saved.', 'SUCCESS'],
    ['has not been saved', '', 'The later reply is still missing.', 'ERROR'],
  ])('settles text that %s when a tool notification blocks the ACP queue', (_, emitted, finalText, status) => {
    const frames = [];
    const savedReply = entry(13, 'PLANNER_RESPONSE', { content: 'The native reply was saved.' });
    const steps = [
      entry(9, 'USER_INPUT'),
      entry(10, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: {} }] }),
      entry(11, 'GENERIC', { status: 'RUNNING', content: 'Tool is running as a background task with task id: native-id/task-11' }),
      entry(12, 'CHECKPOINT'),
      savedReply,
    ];
    const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 8,
      firstIndex: (type, after) => steps.find((step) => step.step_index > after
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => steps.filter((step) => step.step_index > after),
      finalResponse: (after) => after === 9 ? savedReply : null,
    } });
    turn.update({ sessionUpdate: 'tool_call', name: 'run_command', toolCallId: 'background' });
    if (emitted) turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: emitted } });
    turn.update({ sessionUpdate: 'tool_call', name: 'unmatched', toolCallId: 'unmatched' });
    turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: finalText.slice(0, 12) } });
    turn.update({ sessionUpdate: 'usage_update' });
    turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: finalText.slice(12) } });
    turn.finish('end_turn');
    expect(frames.filter(({ step_update: update }) => update?.step_index === 13).map(({ step_update: update }) => update.text_delta).join(''))
      .toBe(savedReply.content);
    expect(frames.at(-1)?.result).toMatchObject({ status, response: status === 'SUCCESS' ? savedReply.content : '' });
  });

  const savedProgress = 'The background check is still running.\n\nWaiting for the result.';
  it.each([
    ['saved progress and final reply', savedProgress, '', 'SUCCESS'],
    ['only a later saved passage', 'Waiting for the result.', '', 'SUCCESS'],
    ['unrelated progress', 'Unknown contents.', '', 'ERROR'],
    ['text after the saved reply', savedProgress, '\n\nThis newer answer is missing.', 'ERROR'],
  ])('settles buffered ACP commentary with %s', (_, progress, extra, status) => {
    const frames = [];
    const final = 'The scheduled verification is complete.';
    const reply = entry(15, 'PLANNER_RESPONSE', { content: final });
    const saved = [
      entry(9, 'USER_INPUT'),
      entry(10, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'schedule', args: {} }] }),
      entry(11, 'GENERIC', { status: 'RUNNING', content: 'Tool is running as a background task with task id: native-id/task-11' }),
      entry(12, 'PLANNER_RESPONSE', { content: savedProgress }),
      entry(13, 'PLANNER_RESPONSE', { content: 'Waiting for the result.' }),
      entry(14, 'SYSTEM_MESSAGE'),
      reply,
    ];
    const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
      lastIndex: () => 8,
      firstIndex: (type, after) => saved.find((step) => step.step_index > after
        && step.type === (type === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE'))?.step_index ?? null,
      savedAfter: (after) => saved.filter((step) => step.step_index > after),
      finalResponse: (after) => after === 9 ? reply : null,
    } });
    const text = (value) => turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });
    turn.update({ sessionUpdate: 'tool_call', name: 'schedule', toolCallId: 'scheduled-check' });
    turn.update({ sessionUpdate: 'tool_call', name: 'unmatched', toolCallId: 'unmatched' });
    text('\n\n' + progress + '\n\n' + final.slice(0, 14));
    turn.update({ sessionUpdate: 'tool_call_update', name: 'schedule', toolCallId: 'scheduled-check' });
    text(final.slice(14) + extra);
    turn.finish('end_turn');
    expect(frames.at(-1)?.result).toMatchObject({ status, response: status === 'SUCCESS' ? final : '' });
  });
});


it('surfaces a native executor error even if ACP ends the turn normally', () => {
  const frames = [];
  const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
    lastIndex: () => 3,
    firstIndex: (type) => ({ user: 4, planner: null, error: 5 })[type],
    savedAfter: () => [],
    finalResponse: () => null,
  } });
  turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ agent executor error: Error 403: account refused\n' } });
  turn.finish('end_turn');
  expect(frames.at(-1)?.result).toMatchObject({ status: 'ERROR', response: '', error: 'Error 403: account refused' });
});
