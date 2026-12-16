import { describe, expect, test } from 'bun:test';

import type { Message, Part } from '@/lib/opencode/model';
import { foldCompactionSummaries } from './compactionSummaries';
import type { ChatMessageEntry } from './turns/types';

const sessionID = 'ncl_session';
const time = { created: 1, completed: 2 };

const text = (messageID: string, value: string, index = 0): Part => ({ id: `${messageID}_p${index}`, sessionID, messageID, type: 'text', text: value });

const marker = (id: string, overrides: Partial<Extract<Message, { role: 'compaction' }>> = {}): ChatMessageEntry => ({
    info: { id, sessionID, role: 'compaction', time, status: 'completed', reason: 'auto', summary: '', ...overrides },
    parts: [],
});

// A native Claude Code session writes its compaction summary as an assistant
// message after the marker, pointing back at it.
const summaryReply = (parentID: string, ...parts: Part[]): ChatMessageEntry => ({
    info: { id: `${parentID}_summary`, sessionID, role: 'assistant', time, agent: 'build', providerID: 'claude-native', modelID: '', finish: 'stop', parentID, summary: true },
    parts,
});

const reply = (id: string, value: string): ChatMessageEntry => ({
    info: { id, sessionID, role: 'assistant', time, agent: 'build', providerID: 'claude-native', modelID: 'claude-opus-5-5', finish: 'stop' },
    parts: [text(id, value)],
});

describe('compaction summaries', () => {
    test('a native summary moves into its marker, which folds it, and leaves the reply list', () => {
        const before = reply('ncl_a_1', 'Earlier answer.');
        const after = reply('ncl_a_2', 'Next answer.');
        const messages = [before, marker('ncl_k_1'), summaryReply('ncl_k_1', text('ncl_k_1_summary', 'Work so far.'), text('ncl_k_1_summary', 'Next steps.', 1)), after];

        const folded = foldCompactionSummaries(messages);

        expect(folded.map((entry) => entry.info.id)).toEqual(['ncl_a_1', 'ncl_k_1', 'ncl_a_2']);
        expect(folded[1]?.info).toMatchObject({ role: 'compaction', summary: 'Work so far.\n\nNext steps.' });
        expect(folded[0]).toBe(before);
        expect(folded[2]).toBe(after);
    });

    test('the folded marker stays the same object while its messages do', () => {
        const messages = [marker('ncl_k_1'), summaryReply('ncl_k_1', text('ncl_k_1_summary', 'Work so far.'))];
        expect(foldCompactionSummaries(messages)[0]).toBe(foldCompactionSummaries([...messages])[0]);
    });

    test('an OpenCode summary, a summary without its marker and an empty one stay as they are', () => {
        const opencode = [marker('cmp_1', { summary: 'OpenCode wrote this.' }), summaryReply('cmp_1', text('cmp_1_summary', 'Another summary.'))];
        const orphan = [summaryReply('ncl_k_unloaded', text('ncl_k_unloaded_summary', 'Work so far.'))];
        const empty = [marker('ncl_k_2'), summaryReply('ncl_k_2')];
        for (const messages of [opencode, orphan, empty]) {
            expect(foldCompactionSummaries(messages)).toBe(messages);
        }
    });
});
