import { describe, expect, test } from 'bun:test';
import type { AssistantMessage, Part, SyntheticMessage, TextPart, TokenUsageInfo, UserMessage } from '@/lib/opencode/model';
import { formatTelemetryDuration, formatTelemetryTokens, formatThroughputRate, getCompletedTurnTelemetry, getLatestCompletedTurnStats, mergeTimeIntervals, sumIntervalsDuration } from './telemetry';

const user: UserMessage = { id: 'u1', sessionID: 'session-1', role: 'user', time: { created: 0 } };
const baseTokens = (): TokenUsageInfo => ({ input: 100, output: 100, reasoning: 0, cache: { read: 0, write: 0 } });
const assistant = (overrides: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1', sessionID: 'session-1', role: 'assistant',
  agent: 'build', providerID: 'test', modelID: 'test',
  time: { created: 1000, completed: 5000 }, cost: 0,
  tokens: baseTokens(),
  ...overrides,
});
const tool = (start: number, end: number): Part => ({
  id: `tool-${start}`, sessionID: user.sessionID, messageID: 'a1', type: 'tool', tool: 'bash', callID: 'call',
  state: { status: 'completed', input: {}, output: '', metadata: {}, time: { start, end } },
});
const text = (start: number): TextPart => ({ id: `text-${start}`, sessionID: user.sessionID, messageID: 'a1', type: 'text', text: 'Measured text', time: { start } });
const turn = (info = assistant(), parts: Part[] = []) => [{ info: user, parts: [] }, { info, parts }];

describe('turn telemetry', () => {
  test('Codex throughput subtracts measured tool waits instead of background process lifetimes', () => {
    const elapsed = [667710, 497827, 3842013];
    const waits = [428604, 181431, 42515];
    const tools = [428006, 181013, 3720339];
    const generated = [9334, 12626, 154811];
    const records = elapsed.flatMap((duration, index) => {
      const start = index * 5_000_000;
      return [
        { info: { ...user, id: `u${index}`, time: { created: start } }, parts: [] },
        { info: assistant({ id: `a${index}`, providerID: 'codex-native',
          time: { created: start + 1, completed: start + duration },
          tokens: { ...baseTokens(), output: generated[index] },
          metadata: { openchamber: { telemetry: { toolWaitDurationMs: waits[index] } } },
        }), parts: [tool(start + duration - tools[index], start + duration)] },
      ];
    });
    const stats = getLatestCompletedTurnStats(records);
    expect(stats?.totalToolDurationMs).toBe(3720339);
    expect(stats?.totalLlmDurationMs).toBe(3799498);
    expect(stats?.tokensPerSecond).toBeCloseTo(40.745119, 5);
  });

  test('unknown Codex wait timing hides only duration-dependent metrics and accepts a measured zero', () => {
    for (const value of [null, -1, '10', Number.NaN, 6000]) {
      const records = turn(assistant({ providerID: 'codex-native',
        metadata: { openchamber: { telemetry: { toolWaitDurationMs: value } } },
      }), [tool(2000, 4000)]);
      const stats = getLatestCompletedTurnStats(records);
      expect(stats?.totalToolDurationMs).toBe(2000);
      expect(stats?.totalLlmDurationMs).toBeNull();
      expect(stats?.tokensPerSecond).toBeNull();
      expect(stats?.totalGeneratedTokens).toBe(100);
    }
    expect(getLatestCompletedTurnStats(turn(assistant({ providerID: 'codex-native' })))?.tokensPerSecond).toBeNull();
    const measured = turn(assistant({ providerID: 'codex-native',
      metadata: { openchamber: { telemetry: { toolWaitDurationMs: 0 } } },
    }), [tool(2000, 4000)]);
    expect(getLatestCompletedTurnStats(measured)?.totalLlmDurationMs).toBe(5000);
  });

  test('application approval cards do not suppress response speed or invalidate tool timing', () => {
    const approval: Part = {
      id: 'approval', sessionID: user.sessionID, messageID: 'a1', type: 'tool', tool: 'question', callID: 'app-question',
      state: { status: 'running', input: {}, time: { start: 900 }, metadata: { openchamberToolSource: 'native-interaction' } },
    };
    const stats = getLatestCompletedTurnStats(turn(assistant(), [
      { ...text(2000), time: { start: 2000, end: 4000 } }, approval,
    ]));
    expect(stats?.totalToolDurationMs).toBe(0);
    expect(stats?.totalLlmDurationMs).toBe(5000);
    expect(stats?.responseTokensPerSecond).toBe(50);
    const native = { ...approval, state: { ...approval.state, metadata: {} } };
    expect(getLatestCompletedTurnStats(turn(assistant(), [native]))?.totalToolDurationMs).toBeNull();
  });

  test('empty stream placeholders do not supply a first-token sample', () => {
    const empty = { ...text(1001), text: '' };
    expect(getLatestCompletedTurnStats(turn(assistant(), [empty]))?.avgTtftMs).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant(), [empty, text(1800)]))?.avgTtftMs).toBe(800);
  });

  test('merges unsorted parallel, nested, adjoining and invalid tool intervals', () => {
    expect(mergeTimeIntervals([])).toEqual([]);
    const merged = mergeTimeIntervals([[3000, 4000], [1000, 3000], [1500, 2500], [6000, 7000], [NaN, 1], [9, 8]]);
    expect(merged).toEqual([[1000, 4000], [6000, 7000]]);
    expect(sumIntervalsDuration(merged)).toBe(4000);
  });

  test('formats durations, counts and approximate throughput', () => {
    expect(formatTelemetryDuration(0)).toBe('0.0s');
    expect(formatTelemetryDuration(49)).toBe('<0.1s');
    expect(formatTelemetryDuration(50)).toBe('0.1s');
    expect(formatTelemetryDuration(1234)).toBe('1.2s');
    expect(formatTelemetryDuration(84000)).toBe('1m 24s');
    expect(formatTelemetryDuration(2796044)).toBe('46m 36s');
    expect(formatTelemetryDuration(119_600)).toBe('2m 0s');
    expect(formatTelemetryDuration(84600)).toBe('1m 25s');
    expect(formatTelemetryDuration(3_600_000)).toBe('1h');
    expect(formatTelemetryDuration(3_930_000)).toBe('1h 5m');
    expect(formatTelemetryTokens(0)).toBe('0');
    expect(formatTelemetryTokens(500)).toBe('500');
    expect(formatTelemetryTokens(1234)).toBe('1.2K');
    expect(formatTelemetryTokens(1500000)).toBe('1.5M');
    expect(formatThroughputRate(52.3)).toBe('~52 tok/s');
  });

  test('aggregates a multi-step turn, subtracting the tool union and including reasoning tokens', () => {
    const records = turn(assistant({
      time: { created: 10000, completed: 20000 }, cost: 0.01,
      tokens: { input: 1000, output: 200, reasoning: 300, cache: { read: 2000, write: 0 } },
    }), [text(11500), tool(13000, 15000), tool(14000, 16000)]);
    records.push({ info: assistant({ id: 'a2', time: { created: 21000, completed: 24000 }, cost: 0.005,
      tokens: { input: 1500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    }), parts: [text(21500)] });
    const stats = getLatestCompletedTurnStats(records);
    expect(stats).toEqual({ stepsCount: 2, lastAssistantMessageId: 'a2', previousTurn: false, elapsedDurationMs: 24000, totalToolDurationMs: 3000,
      totalLlmDurationMs: 21000, outputTokens: 300, reasoningTokens: 300, totalGeneratedTokens: 600,
      inputTokens: 2500, cost: 0.015, tokensPerSecond: 600 / 21, responseTokensPerSecond: null, avgTtftMs: 1000, avgFirstOutputMs: null, cacheHitPercent: 44 });
  });

  test('a tool stops blocking when the next step starts, and overlapping tools count once', () => {
    // Antigravity's shape: every step completes at the turn's end, a background
    // command keeps running while later steps generate, and a late tool frame
    // is stamped after the next step started.
    const step = (id: string, created: number) => assistant({
      id, providerID: 'antigravity-native', time: { created, completed: 100_000 },
      tokens: { ...baseTokens(), output: 2000 },
    });
    const stats = getLatestCompletedTurnStats([
      { info: user, parts: [] },
      { info: step('a1', 1000), parts: [tool(2000, 40_000)] },
      { info: step('a2', 5000), parts: [tool(6000, 45_000), tool(60_000, 60_002)] },
      { info: step('a3', 20_000), parts: [text(21_000)] },
    ]);
    expect(stats?.totalToolDurationMs).toBe(43_002);
    // Blocking: 2000..5000 before a2 starts, 6000..20000 before a3 starts.
    expect(stats?.totalLlmDurationMs).toBe(83_000);
    expect(stats?.tokensPerSecond).toBeCloseTo(6000 / 83, 6);
  });

  test('measures from the prompt when the first content block lands late', () => {
    const stats = getLatestCompletedTurnStats(turn(assistant({
      time: { created: 4000, completed: 5000 },
      tokens: { ...baseTokens(), output: 100, reasoning: 0 },
    })));
    // 100 tokens over the 5s prompt-to-completion window, not the 1s step window.
    expect(stats?.totalLlmDurationMs).toBe(5000);
    expect(stats?.tokensPerSecond).toBe(20);
  });

  test('includes the gap between steps in the turn window', () => {
    const records = turn(assistant({ time: { created: 1000, completed: 2000 } }));
    records.push({ info: assistant({ id: 'a2', time: { created: 6000, completed: 7000 } }), parts: [] });
    const stats = getLatestCompletedTurnStats(records);
    expect(stats?.totalLlmDurationMs).toBe(7000);
    expect(stats?.tokensPerSecond).toBe(200 / 7);
  });

  test('leaves a pause longer than five minutes out of the turn window', () => {
    const records = turn(assistant({ time: { created: 1000, completed: 5000 } }));
    // A background task kept the turn open: 10 minutes between the two steps.
    records.push({ info: assistant({ id: 'a2', time: { created: 605_000, completed: 609_000 } }), parts: [] });
    const stats = getLatestCompletedTurnStats(records);
    expect(stats?.elapsedDurationMs).toBe(609_000);
    expect(stats?.totalLlmDurationMs).toBe(9_000);
    expect(stats?.tokensPerSecond).toBe(200 / 9);
  });

  test('keeps a four minute pause and drops a six minute one', () => {
    const under = getLatestCompletedTurnStats([
      { info: user, parts: [] },
      { info: assistant({ time: { created: 1000, completed: 5000 } }), parts: [] },
      { info: assistant({ id: 'a2', time: { created: 245_000, completed: 249_000 } }), parts: [] },
    ]);
    expect(under?.totalLlmDurationMs).toBe(249_000);

    const over = getLatestCompletedTurnStats([
      { info: user, parts: [] },
      { info: assistant({ time: { created: 1000, completed: 5000 } }), parts: [] },
      { info: assistant({ id: 'a2', time: { created: 365_000, completed: 369_000 } }), parts: [] },
    ]);
    expect(over?.totalLlmDurationMs).toBe(9_000);
  });

  test('reports background-task waits as idle instead of generation', () => {
    const records = [
      { info: user, parts: [] },
      { info: assistant({ id: 's1', time: { created: 10_000, completed: 40_000 } }), parts: [] },
      // 18 minutes, 6 minutes and 1.9 hours of waiting for task notifications.
      { info: assistant({ id: 's2', time: { created: 1_120_000, completed: 1_150_000 } }), parts: [] },
      { info: assistant({ id: 's3', time: { created: 1_510_000, completed: 1_540_000 } }), parts: [] },
      { info: assistant({ id: 's4', time: { created: 8_380_000, completed: 8_410_000 } }), parts: [] },
    ];
    const stats = getLatestCompletedTurnStats(records);
    expect(stats?.elapsedDurationMs).toBe(8_410_000);
    expect(stats?.totalLlmDurationMs).toBe(130_000);
    expect(stats?.stepsCount).toBe(4);
  });

  test('speed and cache use the latest completed turn only', () => {
    const first = turn(assistant({ time: { created: 1000, completed: 5000 },
      tokens: { input: 100, output: 20, reasoning: 10, cache: { read: 40, write: 0 } } }));
    const second = [{ info: { ...user, id: 'u2', time: { created: 5000 } }, parts: [] },
      { info: assistant({ id: 'a2', time: { created: 9000, completed: 10000 },
        tokens: { input: 900, output: 10, reasoning: 0, cache: { read: 100, write: 0 } } }), parts: [] }];
    const current = getCompletedTurnTelemetry([...first, ...second], false)?.stats;
    expect(current?.tokensPerSecond).toBe(2);
    expect(current?.cacheHitPercent).toBe(10);
    const missingOld = [{ ...first[0] }, { ...first[1], info: assistant({ tokens: undefined }) }, ...second];
    expect(getCompletedTurnTelemetry(missingOld, false)?.stats).toEqual(current);
  });

  test('first output averages OpenCode\'s recorded first output across steps, a tool-first step included', () => {
    // A step that opens with a tool call has no text start for TTFT, but
    // OpenCode still records its first output.
    const records = turn(assistant({ time: { created: 1000, firstToken: 1400, completed: 5000 } }), [text(1000), tool(1400, 4000)]);
    records.push({ info: assistant({ id: 'a2', time: { created: 6000, firstToken: 6200, completed: 7000 } }), parts: [] });
    const stats = getLatestCompletedTurnStats(records);
    expect(stats?.avgFirstOutputMs).toBe(300);
    expect(stats?.avgTtftMs).toBeNull();
  });

  test('first output is hidden when a step has no record of it or the record is outside the step', () => {
    const missing = [...turn(assistant({ time: { created: 1000, firstToken: 1400, completed: 5000 } }))];
    missing.push({ info: assistant({ id: 'a2', time: { created: 6000, completed: 7000 } }), parts: [] });
    expect(getLatestCompletedTurnStats(missing)?.avgFirstOutputMs).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant({ time: { created: 1000, firstToken: 900, completed: 5000 } })))?.avgFirstOutputMs).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant({ time: { created: 1000, firstToken: 6000, completed: 5000 } })))?.avgFirstOutputMs).toBeNull();
  });

  test('omits elapsed time when turn boundary timestamps are invalid', () => {
    const invalidStartStats = getLatestCompletedTurnStats([
      { info: { ...user, time: { created: Number.NaN } }, parts: [] },
      { info: assistant(), parts: [] },
    ]);
    const invalidEndStats = getLatestCompletedTurnStats([
      { info: { ...user, time: { created: 6000 } }, parts: [] },
      { info: assistant(), parts: [] },
    ]);

    expect(invalidStartStats?.elapsedDurationMs).toBeNull();
    expect(invalidEndStats?.elapsedDurationMs).toBeNull();
  });

  test('uses only the latest user-bounded turn', () => {
    const records = [...turn(), ...turn(assistant({ id: 'new' }))];
    expect(getLatestCompletedTurnStats(records)?.stepsCount).toBe(1);
    expect(getLatestCompletedTurnStats(records)?.lastAssistantMessageId).toBe('new');
  });

  test('a plumbing message after the final step does not hide the finished turn', () => {
    const synthetic: SyntheticMessage = { id: 's1', sessionID: user.sessionID, role: 'synthetic', time: { created: 6000 }, text: 'plugin prompt' };
    const records = [...turn(assistant(), [text(1500)]), { info: synthetic, parts: [] }];
    expect(getLatestCompletedTurnStats(records)?.lastAssistantMessageId).toBe('a1');
  });

  test('forwarded subagent reports do not affect turn boundaries or measurements', () => {
    const providerID = 'antigravity-native';
    const report = (id: string, created: number) => ({
      info: assistant({ id, providerID, tokens: undefined, cost: undefined, time: { created, completed: created } }),
      parts: [{ ...text(created), messageID: id, metadata: { nativeSubagentMessage: true } }],
    });
    const records = [
      ...turn(assistant({ providerID }), [text(1500)]),
      report('child-progress', 185_000),
      {
        info: assistant({ id: 'final', providerID, time: { created: 365_000, completed: 369_000 } }),
        parts: [{ ...text(366_000), messageID: 'final', time: { start: 366_000, end: 368_000 } }],
      },
      report('child-finished', 370_000),
    ];
    const stats = getLatestCompletedTurnStats(records);
    expect(stats).toMatchObject({
      lastAssistantMessageId: 'final', stepsCount: 2, elapsedDurationMs: 369_000,
      totalLlmDurationMs: 9_000, totalGeneratedTokens: 200, tokensPerSecond: 200 / 9, responseTokensPerSecond: 50,
    });

    const nextUser = { info: { ...user, id: 'u2', time: { created: 371_000 } }, parts: [] };
    expect(getLatestCompletedTurnStats([...records, nextUser, report('child-update', 372_000)]))
      .toEqual({ ...stats, previousTurn: true });
  });

  test('a prompt with no reply yet yields the turn before it, flagged as previous', () => {
    const previous = getLatestCompletedTurnStats([...turn(), { info: { ...user, id: 'u2' }, parts: [] }]);
    expect(previous?.lastAssistantMessageId).toBe('a1');
    expect(previous?.previousTurn).toBe(true);
    expect(getLatestCompletedTurnStats(turn())?.previousTurn).toBe(false);
    expect(getLatestCompletedTurnStats([{ info: user, parts: [] }])).toBeNull();
    expect(getLatestCompletedTurnStats([{ info: user, parts: [] }, { info: { ...user, id: 'u2' }, parts: [] }])).toBeNull();
    expect(getLatestCompletedTurnStats([
      ...turn(assistant({ time: { created: 1000 } })), { info: { ...user, id: 'u2' }, parts: [] },
    ])).toBeNull();
  });

  test('does not publish unfinished or truncated turns, or substitute older results', () => {
    expect(getLatestCompletedTurnStats(null)).toBeNull();
    expect(getLatestCompletedTurnStats([])).toBeNull();
    expect(getLatestCompletedTurnStats([{ info: assistant(), parts: [] }])).toBeNull();
    expect(getLatestCompletedTurnStats([...turn(), ...turn(assistant({ time: { created: 1000 } }))])).toBeNull();
    expect(getLatestCompletedTurnStats([
      ...turn(assistant({ time: { created: 1000 } })), { info: assistant({ id: 'a2' }), parts: [] },
    ])).toBeNull();
  });

  test('running telemetry excludes the whole newest turn, including completed tool steps', () => {
    const records = [
      ...turn(),
      { info: { ...user, id: 'u2', time: { created: 6000 } }, parts: [] },
      { info: assistant({ id: 'tool-step', time: { created: 7000, completed: 10000 },
        tokens: { ...baseTokens(), input: 900, output: 500, cache: { read: 100, write: 0 } },
      }), parts: [tool(7500, 9000)] },
    ];
    expect(getCompletedTurnTelemetry(records, true)).toEqual({
      stats: getLatestCompletedTurnStats(turn()),
    });
  });

  test('pending completion keeps the previous telemetry until the latest turn is ready', () => {
    const nextUser = { ...user, id: 'u2', time: { created: 6000 } };
    const pending = [...turn(), { info: nextUser, parts: [] },
      { info: assistant({ id: 'a2', time: { created: 7000 } }), parts: [] }];
    const previous = getCompletedTurnTelemetry(turn(), false);
    expect(getCompletedTurnTelemetry(pending, true)).toEqual(previous);
    expect(getCompletedTurnTelemetry(pending, false)).toEqual(previous);

    const finished = [...turn(), { info: nextUser, parts: [] },
      { info: assistant({ id: 'a2', time: { created: 7000, completed: 10000 } }), parts: [] }];
    expect(getCompletedTurnTelemetry(finished, true)).toEqual(previous);
    expect(getCompletedTurnTelemetry(finished, false)).toEqual({
      stats: getLatestCompletedTurnStats(finished),
    });
  });

  test('running telemetry requires a complete previous turn with its prompt', () => {
    expect(getCompletedTurnTelemetry([], true)).toBeNull();
    expect(getCompletedTurnTelemetry(turn(), true)).toBeNull();
    expect(getCompletedTurnTelemetry([{ info: user, parts: [] }], true)).toBeNull();
    expect(getCompletedTurnTelemetry([
      { info: assistant(), parts: [] }, { info: { ...user, id: 'u2' }, parts: [] },
    ], true)).toBeNull();
    expect(getCompletedTurnTelemetry([
      ...turn(assistant({ time: { created: 1000 } })), { info: { ...user, id: 'u2' }, parts: [] },
    ], true)).toBeNull();
  });

  test('recomputes after history materializes and after same-ID message or part corrections', () => {
    const info = assistant();
    expect(getLatestCompletedTurnStats([{ info, parts: [] }])).toBeNull();
    expect(getLatestCompletedTurnStats(turn(info))?.tokensPerSecond).toBe(20);
    expect(getLatestCompletedTurnStats(turn({ ...info, tokens: { ...baseTokens(), output: 200 } }))?.tokensPerSecond).toBe(40);
    expect(getLatestCompletedTurnStats(turn(info, [tool(2000, 4000)]))?.tokensPerSecond).toBe(100 / 3);
    // A second directory/runtime may reuse IDs but must never reuse the result.
    expect(getLatestCompletedTurnStats(turn(info))?.tokensPerSecond).toBe(20);
  });

  test('missing usage in one step invalidates whole-turn usage, not valid durations', () => {
    const missing = assistant({ id: 'a2', time: { created: 5000, completed: 6000 } });
    Reflect.deleteProperty(missing, 'tokens');
    Reflect.deleteProperty(missing, 'cost');
    const stats = getLatestCompletedTurnStats([...turn(), { info: missing, parts: [] }]);
    expect(stats?.stepsCount).toBe(2);
    expect(stats?.totalLlmDurationMs).toBe(6000);
    expect(stats?.tokensPerSecond).toBeNull();
    expect(stats?.inputTokens).toBeNull();
    expect(stats?.cost).toBeNull();
  });

  test('missing reasoning is not treated as zero and invalid token counts are not summed', () => {
    const tokens = baseTokens();
    Reflect.deleteProperty(tokens, 'reasoning');
    const info = assistant({ tokens });
    expect(getLatestCompletedTurnStats(turn(info))?.tokensPerSecond).toBeNull();
    for (const output of [-1, NaN, Infinity]) {
      expect(getLatestCompletedTurnStats(turn(assistant({ tokens: { ...baseTokens(), output } })))?.totalGeneratedTokens).toBeNull();
    }
  });

  test('preserves genuine zero usage, cache hits and cost', () => {
    const stats = getLatestCompletedTurnStats(turn(assistant({ tokens: { ...baseTokens(), output: 0 } })));
    expect(stats?.tokensPerSecond).toBe(0);
    expect(stats?.cost).toBe(0);
    expect(stats?.cacheHitPercent).toBe(0);
  });

  test('includes failed tools and chooses the earliest text or reasoning timestamp', () => {
    const failed: Part = { id: 'failed', sessionID: user.sessionID, messageID: 'a1', type: 'tool', tool: 'bash', callID: 'failed',
      state: { status: 'error', input: {}, error: 'failed', time: { start: 2500, end: 4000 } } };
    const reasoning: Part = { id: 'reasoning', sessionID: user.sessionID, messageID: 'a1', type: 'reasoning', text: 'Thinking', time: { start: 1200 } };
    const stats = getLatestCompletedTurnStats(turn(assistant(), [text(1600), reasoning, tool(2000, 3000), failed]));
    expect(stats?.totalToolDurationMs).toBe(2000);
    expect(stats?.totalLlmDurationMs).toBe(3000);
    expect(stats?.avgTtftMs).toBe(200);
  });

  test('a part stamped at step creation is not a measured TTFT', () => {
    const stamped = getLatestCompletedTurnStats(turn(assistant(), [text(1000), tool(1000, 4000)]));
    expect(stamped?.avgTtftMs).toBeNull();
    expect(stamped?.stepsCount).toBe(1);

    const later = getLatestCompletedTurnStats(turn(assistant(), [text(1000), text(1800)]));
    expect(later?.avgTtftMs).toBe(800);
  });

  for (const [start, end] of [[0, 2000], [2000, 6000], [3000, 2000], [NaN, 3000]]) {
    test(`invalid tool interval ${start}..${end} omits duration-dependent metrics`, () => {
    const stats = getLatestCompletedTurnStats(turn(assistant(), [tool(start, end)]));
    expect(stats?.totalToolDurationMs).toBeNull();
    expect(stats?.totalLlmDurationMs).toBeNull();
    expect(stats?.tokensPerSecond).toBeNull();
    expect(stats?.outputTokens).toBe(100);
    });
  }

  test('unfinished tools and missing tool timing cannot produce a rate', () => {
    const unfinished: Part = { id: 'pending', sessionID: user.sessionID, messageID: 'a1', type: 'tool', tool: 'bash', callID: 'pending',
      state: { status: 'pending', input: {}, raw: '' } };
    const missing = tool(2000, 3000);
    if (missing.type !== 'tool') throw new Error('Expected tool fixture');
    Reflect.deleteProperty(missing.state, 'time');
    expect(getLatestCompletedTurnStats(turn(assistant(), [unfinished]))?.tokensPerSecond).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant(), [missing]))?.tokensPerSecond).toBeNull();
  });

  test('invalid step time does not silently remove that step from totals', () => {
    const stats = getLatestCompletedTurnStats([...turn(), { info: assistant({ id: 'a2', time: { created: 6000, completed: 5000 } }), parts: [] }]);
    expect(stats?.stepsCount).toBe(2);
    expect(stats?.totalGeneratedTokens).toBe(200);
    expect(stats?.totalLlmDurationMs).toBeNull();
    expect(stats?.tokensPerSecond).toBeNull();
  });

  test('hides a throughput the measured window cannot have produced', () => {
    // The turn window keeps the residual LLM time after subtracting tools.
    const residual = turn(assistant({ time: { created: 1000, completed: 1560 } }), [tool(1000, 1559)]);
    expect(getLatestCompletedTurnStats(residual)?.tokensPerSecond).toBe(100 / 1.001);
    expect(getLatestCompletedTurnStats(residual)?.totalLlmDurationMs).toBe(1001);

    const finalText = turn(assistant({ tokens: { ...baseTokens(), output: 400 } }),
      [{ ...text(1001), text: 'Final answer', time: { start: 1001, end: 1003 } }]);
    expect(getLatestCompletedTurnStats(finalText)?.responseTokensPerSecond).toBeNull();

    // A fast but possible rate still shows.
    const quick = turn(assistant({ time: { created: 1000, completed: 1100 }, tokens: { ...baseTokens(), output: 200 } }));
    expect(getLatestCompletedTurnStats(quick)?.tokensPerSecond).toBe(200 / 1.1);

    // A rate beyond the plausibility ceiling stays hidden.
    const impossible = turn(assistant({
      time: { created: 1000, completed: 1001 },
      tokens: { ...baseTokens(), output: 10_000 },
    }));
    expect(getLatestCompletedTurnStats(impossible)?.tokensPerSecond).toBeNull();
  });

  test('separates final text delivery from whole-turn throughput on the measured tool-heavy shape', () => {
    const records = turn(assistant({
      time: { created: 1000, completed: 38438 },
      tokens: { ...baseTokens(), output: 223 },
    }), [tool(19950, 38438)]);
    records.push({ info: assistant({ id: 'final', time: { created: 40000, completed: 45598 },
      tokens: { ...baseTokens(), output: 338 },
    }), parts: [{ ...text(42661), text: 'Final answer', time: { start: 42661, end: 45442 } }] });
    const stats = getLatestCompletedTurnStats(records);
    expect(Math.round(stats?.tokensPerSecond ?? 0)).toBe(21);
    expect(Math.round(stats?.responseTokensPerSecond ?? 0)).toBe(122);
  });

  test('measures the final text only, excluding reasoning tokens and their time', () => {
    const stats = getLatestCompletedTurnStats(turn(assistant({ tokens: { ...baseTokens(), output: 260, reasoning: 100 } }), [
      { id: 'reasoning', sessionID: user.sessionID, messageID: 'a1', type: 'reasoning', text: 'Thinking', time: { start: 1200, end: 2000 } },
      { ...text(2500), text: 'Final answer', time: { start: 2500, end: 4500 } },
    ]));
    expect(stats?.responseTokensPerSecond).toBe(130);
    expect(stats?.tokensPerSecond).toBe(72);
  });

  test('unions overlapping text intervals without mutating the authoritative parts', () => {
    const parts = [
      { ...text(2000), text: 'First', time: { start: 2000, end: 3500 } },
      { ...text(3000), text: 'Second', time: { start: 3000, end: 4000 } },
    ];
    const stats = getLatestCompletedTurnStats(turn(assistant(), parts));
    expect(stats?.responseTokensPerSecond).toBe(50);
    expect(parts[0].time.end).toBe(3500);
  });

  test('missing, partial or invalid response timing never falls back to whole-turn speed', () => {
    const invalidParts: Part[][] = [
      [], [{ ...text(2000), text: 'No end' }],
      [{ ...text(2000), text: 'Bad end', time: { start: 2000, end: 1000 } }],
      [{ ...text(2000), text: 'Late end', time: { start: 2000, end: 6000 } }],
      [{ ...text(2000), text: 'Zero span', time: { start: 2000, end: 2000 } }],
      [{ ...text(2000), text: 'Bad time', time: { start: NaN, end: 4000 } }],
      [{ ...text(2000), text: 'Tool preface', time: { start: 2000, end: 3000 } }, tool(3000, 4000)],
      [{ ...text(2000), text: 'Timed', time: { start: 2000, end: 3000 } }, { ...text(3000), text: 'Untimed' }],
    ];
    for (const parts of invalidParts) {
      const stats = getLatestCompletedTurnStats(turn(assistant(), parts));
      expect(stats?.responseTokensPerSecond).toBeNull();
      expect(stats?.tokensPerSecond !== null).toBe(true);
    }
  });

  test('hides response speed for text stamped with the step window on reload', () => {
    // Live, the text window is 2500 to 4500: 130 tok/s.
    const live = turn(assistant({ tokens: { ...baseTokens(), output: 260 } }), [
      { ...text(2500), text: 'Final answer', time: { start: 2500, end: 4500 } },
    ]);
    expect(getLatestCompletedTurnStats(live)?.responseTokensPerSecond).toBe(130);
    // Reloaded, stored text has no timing and takes the step's created and
    // completed, which would read 65 tok/s.
    const reloaded = turn(assistant({ tokens: { ...baseTokens(), output: 260 } }), [
      { ...text(1000), text: 'Final answer', time: { start: 1000, end: 5000 } },
    ]);
    const stats = getLatestCompletedTurnStats(reloaded);
    expect(stats?.responseTokensPerSecond).toBeNull();
    expect(stats?.tokensPerSecond).toBe(52);
  });

  test('response speed needs valid output usage and a successful final reply', () => {
    const parts = [{ ...text(2000), text: 'Final reply', time: { start: 2000, end: 4000 } }];
    const missingOutput = baseTokens();
    Reflect.deleteProperty(missingOutput, 'output');
    const missingUsage = assistant({ tokens: missingOutput });
    expect(getLatestCompletedTurnStats(turn(missingUsage, parts))?.responseTokensPerSecond).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant({ error: { type: 'MessageAbortedError', message: 'Stopped' } }), parts))?.responseTokensPerSecond).toBeNull();
    expect(getLatestCompletedTurnStats(turn(assistant({ time: { created: NaN, completed: 5000 } }), parts))?.responseTokensPerSecond).toBeNull();
  });
});
