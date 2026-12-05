import { describe, expect, it } from 'vitest';
import { agyProcessArgs } from './process.js';
import { createAgyAcpTurn } from './acp-turn.js';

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
});


it('surfaces a native executor error even if ACP ends the turn normally', () => {
  const frames = [];
  const turn = createAgyAcpTurn({ sessionId: 'native-id', emit: (frame) => frames.push(frame), trace: {
    lastIndex: () => 3,
    firstIndex: (type) => ({ user: 4, planner: null, error: 5 })[type],
    savedAfter: () => [],
  } });
  turn.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n⚠ agent executor error: Error 403: account refused\n' } });
  turn.finish('end_turn');
  expect(frames.at(-1)?.result).toMatchObject({ status: 'ERROR', response: '', error: 'Error 403: account refused' });
});
