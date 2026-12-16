import type { ChatMessageEntry } from './turns/types';

type FoldedCompaction = { summary: ChatMessageEntry; folded: ChatMessageEntry };

const foldedByCompaction = new WeakMap<ChatMessageEntry, FoldedCompaction>();

const summaryText = (entry: ChatMessageEntry): string => entry.parts
    .flatMap((part) => (part.type === 'text' && part.text.trim() ? [part.text] : []))
    .join('\n\n');

const withSummary = (compaction: ChatMessageEntry, summary: ChatMessageEntry): ChatMessageEntry | null => {
    const cached = foldedByCompaction.get(compaction);
    if (cached?.summary === summary) return cached.folded;
    const info = compaction.info;
    const text = summaryText(summary);
    if (info.role !== 'compaction' || info.status === 'failed' || info.summary.trim() || !text) return null;
    const folded: ChatMessageEntry = { ...compaction, info: { ...info, summary: text } };
    foldedByCompaction.set(compaction, { summary, folded });
    return folded;
};

export const foldCompactionSummaries = (messages: ChatMessageEntry[]): ChatMessageEntry[] => {
    const compactionIndexes = new Map<string, number>();
    messages.forEach((entry, index) => {
        if (entry.info.role === 'compaction') compactionIndexes.set(entry.info.id, index);
    });
    if (compactionIndexes.size === 0) return messages;
    const replaced = new Map<number, ChatMessageEntry>();
    const dropped = new Set<number>();
    messages.forEach((entry, index) => {
        const info = entry.info;
        if (info.role !== 'assistant' || info.summary !== true || !info.parentID) return;
        const target = compactionIndexes.get(info.parentID);
        const compaction = target === undefined || replaced.has(target) ? undefined : messages[target];
        const folded = compaction ? withSummary(compaction, entry) : null;
        if (!folded || target === undefined) return;
        replaced.set(target, folded);
        dropped.add(index);
    });
    if (dropped.size === 0) return messages;
    return messages.flatMap((entry, index) => (dropped.has(index) ? [] : [replaced.get(index) ?? entry]));
};
