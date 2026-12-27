import { describe, expect, test } from 'bun:test';
import type { AssistantMessage, Part, TextPart, ToolPart } from '@/lib/opencode/model';
import { answerChunkCuts } from './answerChunks';
import { projectTurnRecords } from './projectTurnRecords';
import { buildTimelineRows, groupAllKey, type TimelineRowsOptions } from './timelineRows';
import type { TimelineEntry } from './timelineEntries';
import type { ChatMessageEntry } from './types';
import { sliceMessageParts } from '../../message/messageSliceContext';

const paragraph = (index: number) => `Paragraph ${index} explains one more step of the call sequence in plain words, long enough to wrap.\n\n`;
const longAnswer = Array.from({ length: 60 }, (_, index) => paragraph(index)).join('');

const textPart = (id: string, text: string, ended = true): TextPart => {
    const part: TextPart = { type: 'text', id, text, sessionID: 'session', messageID: 'message' };
    if (ended) part.time = { start: 1, end: 2 };
    return part;
};
const readPart: ToolPart = {
    type: 'tool', tool: 'read', id: 'read', callID: 'read', sessionID: 'session', messageID: 'step',
    state: { status: 'completed', input: { filePath: '/project/a.ts' }, output: 'code', metadata: {}, time: { start: 1, end: 2 } },
};

const assistant = (id: string, parts: Part[], finish?: AssistantMessage['finish']): ChatMessageEntry => {
    const info: AssistantMessage = {
        id, sessionID: 'session', role: 'assistant', time: { created: 2, completed: finish ? 3 : undefined },
        modelID: 'model', providerID: 'provider', agent: 'build',
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, finish,
    };
    return { info, parts };
};

const turnEntry = (messages: ChatMessageEntry[], isLastTurn = true): TimelineEntry => {
    const turn = projectTurnRecords([
        { info: { id: 'user', sessionID: 'session', role: 'user', time: { created: 1 } }, parts: [textPart('prompt', 'Explain')] },
        ...messages,
    ]).turns[0]!;
    return { kind: 'turn', key: `turn:${turn.turnId}`, turn, isLastTurn };
};

const summary: TimelineRowsOptions = { expandedTurns: new Map(), showReasoningTraces: true };

describe('answerChunkCuts', () => {
    test('leaves a short text whole', () => {
        expect(answerChunkCuts(textPart('final', paragraph(1).repeat(10)))).toEqual([]);
    });

    test('cuts a long text only where a paragraph starts, into pieces that join back', () => {
        const cuts = answerChunkCuts(textPart('final', longAnswer));
        expect(cuts.length).toBeGreaterThan(1);
        for (const cut of cuts) expect(longAnswer.slice(cut).startsWith('Paragraph ')).toBe(true);
        const pieces = [0, ...cuts].map((start, index) => longAnswer.slice(start, cuts[index]));
        expect(pieces.join('')).toBe(longAnswer);
    });

    test('never starts a piece at a list, a code block or a table', () => {
        const text = Array.from({ length: 40 }, (_, index) => `${paragraph(index)}- item ${index}\n- next\n\n\`\`\`ts\nconst a = ${index};\n\`\`\`\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`).join('');
        const cuts = answerChunkCuts(textPart('final', text));
        expect(cuts.length).toBeGreaterThan(0);
        for (const cut of cuts) expect(text.slice(cut).startsWith('Paragraph ')).toBe(true);
    });

    test('leaves a text with footnotes or link definitions whole', () => {
        expect(answerChunkCuts(textPart('final', `${longAnswer}[^1]: The note.\n`))).toEqual([]);
        expect(answerChunkCuts(textPart('final', `${longAnswer}[docs]: https://example.com\n`))).toEqual([]);
    });

    test('never cuts inside a display equation that spans a blank line', () => {
        const text = `${'Lorem ipsum dolor sit amet. '.repeat(75)}\n\n\\[\nx\n\ny\n\\]\n\n${'Tail words here. '.repeat(75)}`;
        const cuts = answerChunkCuts(textPart('final', text));
        expect(cuts.length).toBeGreaterThan(0);
        for (const cut of cuts) expect(text.slice(cut).startsWith('Tail ')).toBe(true);
    });

    test('cuts each settled answer once, however many long answers the chat holds', () => {
        const answers = Array.from({ length: 65 }, (_, answer) => textPart(`final-${answer}`, `Answer ${answer}.\n\n${longAnswer}`));
        const first = answers.map((part) => answerChunkCuts(part));
        expect(first.every((cuts) => cuts.length > 0)).toBe(true);
        answers.forEach((part, index) => expect(answerChunkCuts(part)).toBe(first[index]));
    });

    test('cuts an answer again when its part holds another text', () => {
        const part = textPart('final', longAnswer);
        expect(answerChunkCuts(part)).toEqual([2080, 4170]);
        part.text = `Answer.\n\n${longAnswer}`;
        expect(answerChunkCuts(part)).toEqual([2089, 4179]);
    });
});

describe('buildTimelineRows', () => {
    test('draws a turn of one work item as its prompt row and a row per step, with no header', () => {
        const rows = buildTimelineRows([turnEntry([
            assistant('step', [readPart], 'tool-calls'),
            assistant('answer', [textPart('final', 'Done')], 'stop'),
        ])], summary, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'step:step', 'step:answer']);
        expect(rows.map((row) => row.kind !== 'ungrouped' && row.gapBelow)).toEqual([false, false, true]);
    });

    test('a turn ending in a line has no gap before a prompt another session sent, drawn as a line too', () => {
        const entry = turnEntry([assistant('step', [textPart('empty', '')], 'stop')]);
        const next: ChatMessageEntry = { info: { id: 'prompted', sessionID: 'session', role: 'user', time: { created: 9 } }, parts: [textPart('asked', 'Check this')] };
        const withNext: TimelineEntry = entry.kind === 'turn' ? { ...entry, isLastTurn: false, nextEntryFirstMessage: next } : entry;
        const gapOf = (sessionPrompts: ReadonlySet<string>) => {
            const superseded = { plan: { superseded: new Map(), sessionPrompts, latestExchangeId: undefined, turnIds: [] }, folded: new Set<string>(), unreadSince: undefined };
            const last = buildTimelineRows([withNext], { ...summary, superseded }, []).at(-1);
            return last?.kind !== 'ungrouped' && last?.gapBelow;
        };
        expect(gapOf(new Set(['prompted']))).toBe(false);
        expect(gapOf(new Set())).toBe(true);
    });

    test('cuts a finished long answer into rows that name their slice', () => {
        const rows = buildTimelineRows([turnEntry([assistant('answer', [textPart('final', longAnswer)], 'stop')])], summary, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'step:answer', 'step:answer:final:2080', 'step:answer:final:4170']);
        const slices = rows.flatMap((row) => (row.kind === 'turn-message' ? [row.slice] : []));
        expect(slices).toEqual([
            { to: { partId: 'final', offset: 2080 }, index: 0, count: 3 },
            { from: { partId: 'final', offset: 2080 }, to: { partId: 'final', offset: 4170 }, index: 1, count: 3 },
            { from: { partId: 'final', offset: 4170 }, index: 2, count: 3 },
        ]);
    });

    test('cuts a step that ran dozens of calls into rows of parts under its opened group, while it still runs', () => {
        const calls: Part[] = Array.from({ length: 30 }, (_, index) => ({ ...readPart, id: `read-${index}`, callID: `read-${index}` }));
        const rows = buildTimelineRows([turnEntry([assistant('step', calls)])], { ...summary, working: true, expandedTurns: new Map([['group:read-0', true], [groupAllKey('group:read-0'), true]]) }, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'group:read-0', 'step:step', 'step:step:read-24:0']);
        expect(rows[2]?.kind === 'turn-message' && rows[2].slice).toEqual({ to: { partId: 'read-24', offset: 0 }, index: 0, count: 2 });
        expect(rows[2]?.kind === 'turn-message' && rows[2].lineKeys).toEqual(['group:read-0']);
        expect(rows[3]?.kind === 'turn-message' && rows[3].lineKeys).toEqual(['group:read-0']);
    });

    test('keeps an answer still being written in one row', () => {
        const rows = buildTimelineRows([turnEntry([assistant('answer', [textPart('final', longAnswer, false)])])], summary, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'step:answer']);
    });

    test('an answered turn of several work items is its header and the answer, and its steps once opened', () => {
        const entry = turnEntry([
            assistant('step', [readPart, textPart('note', 'Reading')], 'tool-calls'),
            assistant('answer', [textPart('final', 'Done')], 'stop'),
        ]);
        const rows = buildTimelineRows([entry], summary, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'fold:user', 'step:answer']);

        const opened = buildTimelineRows([entry], { ...summary, expandedTurns: new Map([['user', true]]) }, []);
        expect(opened.map((row) => row.key)).toEqual(['turn:user', 'fold:user', 'step:step', 'step:step:note:0', 'step:answer']);
    });

    test('a finished turn is walked once, and again when its steps open or notes are kept', () => {
        let reads = 0;
        const step = assistant('step', [readPart], 'tool-calls');
        const parts = step.parts;
        Object.defineProperty(step, 'parts', { get: () => { reads += 1; return parts; } });
        const entry = turnEntry([step, assistant('final', [textPart('answer', 'Done')], 'stop')], false);
        const first = buildTimelineRows([entry], summary, []);
        reads = 0;
        expect(buildTimelineRows([entry], { ...summary, working: true }, first)).toBe(first);
        expect(reads).toBe(0);

        const turnId = entry.kind === 'turn' ? entry.turn.turnId : '';
        const opened = { ...summary, expandedTurns: new Map([[turnId, true]]) };
        const fresh = buildTimelineRows([{ ...entry }], opened, []);
        expect(buildTimelineRows([entry], opened, first).map((row) => row.key)).toEqual(fresh.map((row) => row.key));
        reads = 0;
        buildTimelineRows([entry], { ...opened, keepNotes: true }, first);
        expect(reads).toBeGreaterThan(0);
    });

    test('keeps the row objects that did not change', () => {
        const entry = turnEntry([assistant('answer', [textPart('final', 'Done')], 'stop')]);
        const first = buildTimelineRows([entry], summary, []);
        expect(buildTimelineRows([entry], summary, first)).toBe(first);
        const opened = buildTimelineRows([entry], { ...summary, expandedTurns: new Map([['user', true]]) }, first);
        expect(opened[0]).toBe(first[0]);
    });

    test('claude-code style lists file changes and milestones and groups the routine calls between them', () => {
        const editPart: ToolPart = {
            type: 'tool', tool: 'edit', id: 'edit-1', callID: 'edit-1', sessionID: 'session', messageID: 'step-edit',
            state: { status: 'completed', input: { filePath: '/project/a.ts' }, output: 'ok', metadata: {}, time: { start: 1, end: 2 } },
        };
        const skillPart: ToolPart = {
            type: 'tool', tool: 'skill', id: 'skill-1', callID: 'skill-1', sessionID: 'session', messageID: 'step-skill',
            state: { status: 'completed', input: { name: 'demo' }, output: 'loaded', metadata: {}, time: { start: 1, end: 2 } },
        };
        const entry = turnEntry([
            assistant('step-read', [readPart], 'tool-calls'),
            assistant('step-edit', [editPart], 'tool-calls'),
            assistant('step-skill', [skillPart], 'tool-calls'),
            assistant('answer', [textPart('final', 'Done')], 'stop'),
        ]);

        // One work item: the three calls share one closed group line, and the turn has no fold header.
        const grouped = buildTimelineRows([entry], { ...summary, chatTranscriptStyle: 'openchamber' }, []);
        expect(grouped.map((row) => row.key)).toEqual(['turn:user', 'group:read', 'step:answer']);

        const flatAll = buildTimelineRows([entry], {
            ...summary,
            chatTranscriptStyle: 'claude-code',
            transcriptFileChangesOnly: false,
            transcriptHideFileOperations: false,
        }, []);
        expect(flatAll.map((row) => row.key)).toEqual(['turn:user', 'step:step-read', 'step:step-edit', 'step:step-skill', 'step:answer']);
        expect(flatAll.every((row) => row.kind !== 'turn-fold' && row.kind !== 'turn-group')).toBe(true);

        const routine: TimelineRowsOptions = { ...summary, chatTranscriptStyle: 'claude-code', transcriptFileChangesOnly: true };
        const groupRoutine = buildTimelineRows([entry], routine, []);
        expect(groupRoutine.map((row) => row.key)).toEqual(['turn:user', 'group:read', 'step:step-edit', 'step:step-skill', 'step:answer']);
        expect(groupRoutine.some((row) => row.kind === 'turn-fold')).toBe(false);
        const opened = buildTimelineRows([entry], { ...routine, expandedTurns: new Map([['group:read', true]]) }, groupRoutine);
        expect(opened.map((row) => [row.key, row.kind === 'ungrouped' ? 0 : row.depth])).toEqual([
            ['turn:user', 0], ['group:read', 0], ['step:step-read', 1], ['step:step-edit', 0], ['step:step-skill', 0], ['step:answer', 0],
        ]);

        const groupFileOps = buildTimelineRows([entry], { ...routine, transcriptHideFileOperations: true }, []);
        expect(groupFileOps.map((row) => row.key)).toEqual(['turn:user', 'group:read', 'step:step-skill', 'step:answer']);
        const fileGroup = groupFileOps.find((row) => row.kind === 'turn-group');
        expect(fileGroup?.kind === 'turn-group' && fileGroup.parts.map((part) => part.id)).toEqual(['read', 'edit-1']);
    });

    test('claude-code style lists a build or test run between the routine groups around it', () => {
        const checkPart: ToolPart = {
            type: 'tool', tool: 'bash', id: 'check-1', callID: 'check-1', sessionID: 'session', messageID: 'step-check',
            state: { status: 'completed', input: { command: 'bun test src/app.test.ts' }, output: ' 27 pass\n 0 fail', metadata: {}, time: { start: 1, end: 2 } },
        };
        const entry = turnEntry([
            assistant('step-read', [readPart], 'tool-calls'),
            assistant('step-check', [checkPart], 'tool-calls'),
            assistant('step-read-2', [{ ...readPart, id: 'read-2', callID: 'read-2', messageID: 'step-read-2' }], 'tool-calls'),
            assistant('answer', [textPart('final', 'Done')], 'stop'),
        ]);
        const rows = buildTimelineRows([entry], { ...summary, chatTranscriptStyle: 'claude-code', transcriptFileChangesOnly: true }, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'group:read', 'step:step-check', 'group:read-2', 'step:answer']);
    });

    test('a running claude-code group previews its latest rows and stays a line once work stops', () => {
        const working: TimelineRowsOptions = { ...summary, working: true, chatTranscriptStyle: 'claude-code', transcriptFileChangesOnly: true };
        const running = { ...readPart, id: 'running', state: { status: 'running', input: {}, time: { start: 1 } } } satisfies ToolPart;
        const steps = [assistant('old', [readPart], 'tool-calls'), assistant('next', [running])];
        const live = buildTimelineRows([turnEntry(steps)], working, []);
        expect(live.map((row) => [row.key, row.kind === 'ungrouped' ? 0 : row.depth])).toEqual([['turn:user', 0], ['group:read', 0], ['step:old', 1], ['step:next', 1]]);
        const group = live.find((row) => row.kind === 'turn-group');
        expect(group?.kind === 'turn-group' && [group.open, group.preview]).toEqual([true, true]);

        const done = assistant('done', [textPart('answer', 'Done')], 'stop');
        expect(buildTimelineRows([turnEntry([...steps, done])], working, live).map((row) => row.key)).toEqual(['turn:user', 'group:read', 'step:done']);
        expect(buildTimelineRows([turnEntry(steps)], { ...working, working: false }, live).map((row) => row.key)).toEqual(['turn:user', 'group:read']);
    });

    test('openchamber style keeps final plan rows pinned outside collapsed turn activity', () => {
        const planPart: ToolPart = {
            type: 'tool', tool: 'plan_exit', id: 'plan-1', callID: 'plan-1', sessionID: 'session', messageID: 'step-plan',
            state: { status: 'completed', input: { plan: '# Plan\n\nStep 1' }, output: 'ok', metadata: {}, time: { start: 1, end: 2 } },
        };
        // Two work items fold; the plan follows the read group, which would otherwise take it in.
        const entry = turnEntry([
            assistant('step-read', [textPart('note', 'Reading'), readPart, { ...readPart, id: 'read-2', callID: 'read-2' }], 'tool-calls'),
            assistant('step-plan', [planPart], 'tool-calls'),
            assistant('answer', [textPart('final', 'Done')], 'stop'),
        ]);
        const rows = buildTimelineRows([entry], { ...summary, chatTranscriptStyle: 'openchamber' }, []);
        expect(rows.map((row) => row.key)).toEqual(['turn:user', 'fold:user', 'step:step-plan', 'step:answer']);
    });
});

describe('message slice content', () => {
    test('joins text cuts back into the complete answer and keeps tools once', () => {
        const parts = [readPart, textPart('long', longAnswer), textPart('last', 'The last paragraph.')];
        const rows = buildTimelineRows([turnEntry([assistant('answer', parts, 'stop')])], summary, [])
            .filter((row) => row.kind === 'turn-message');
        expect(rows.length).toBeGreaterThan(1);
        const drawn = rows.flatMap((row) => sliceMessageParts(parts, row.slice));
        expect(drawn.filter((part) => part.type === 'tool').map((part) => part.id)).toEqual(['read']);
        expect(drawn.flatMap((part) => part.type === 'text' ? [part.text] : []).join(''))
            .toBe(`${longAnswer}The last paragraph.`);
        expect(parts[1]).toEqual(textPart('long', longAnswer));
    });

    test('draws a 236-part native reply once across its ten rows', () => {
        const parts: Part[] = Array.from({ length: 236 }, (_, index) => ({ ...readPart, id: `call-${index}`, callID: `call-${index}` }));
        const rows = buildTimelineRows([turnEntry([assistant('answer', parts, 'stop')])], { ...summary, chatTranscriptStyle: 'claude-code' }, [])
            .filter((row) => row.kind === 'turn-message');
        expect(rows.length).toBe(10);
        const drawn = rows.flatMap((row) => sliceMessageParts(parts, row.slice));
        expect(drawn.map((part) => part.id)).toEqual(parts.map((part) => part.id));
    });

    test('keeps streaming text whole until completion introduces text cuts', () => {
        const streaming = [textPart('long', longAnswer, false)];
        const liveRows = buildTimelineRows([turnEntry([assistant('answer', streaming)])], summary, [])
            .filter((row) => row.kind === 'turn-message');
        expect(liveRows.length).toBe(1);
        expect(sliceMessageParts(streaming, liveRows[0].slice)).toBe(streaming);
        const completed = [textPart('long', longAnswer)];
        const finishedRows = buildTimelineRows([turnEntry([assistant('answer', completed, 'stop')])], summary, [])
            .filter((row) => row.kind === 'turn-message');
        expect(finishedRows.length).toBeGreaterThan(1);
        expect(finishedRows.flatMap((row) => sliceMessageParts(completed, row.slice))
            .map((part) => part.type === 'text' ? part.text : '').join('')).toBe(longAnswer);
    });

    test('does not draw the whole message when a stale row names an absent boundary', () => {
        expect(sliceMessageParts([readPart], { from: { partId: 'missing', offset: 0 }, index: 1, count: 2 })).toEqual([]);
        expect(sliceMessageParts([readPart], { to: { partId: 'missing', offset: 0 }, index: 0, count: 2 })).toEqual([]);
    });
});
