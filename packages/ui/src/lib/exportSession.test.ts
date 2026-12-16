import { describe, expect, test } from 'bun:test';
import type { Message, Part } from '@/lib/opencode/model';
import { createContextPart } from '@/lib/messages/contextParts';
import { formatSessionAsMarkdown } from './exportSession';

const text = (messageID: string, content: string): Part => ({
  id: `${messageID}-text`, sessionID: 'session', messageID, type: 'text', text: content,
});

type SessionRecord = { info: Message; parts: Part[] };

const user = (): SessionRecord => ({
  info: { id: 'u1', sessionID: 'session', role: 'user', time: { created: 1 } },
  parts: [text('u1', 'Fix the build')],
});

const answer = (variant?: string): SessionRecord => ({
  info: {
    id: 'a1', sessionID: 'session', role: 'assistant', agent: 'build',
    providerID: 'anthropic', modelID: 'claude-opus-4-1', variant, time: { created: 2, completed: 3 },
  },
  parts: [text('a1', 'Fixed it')],
});

const assistantDetails = (markdown: string): string[] =>
  [...markdown.matchAll(/\*\*Assistant\*\*\n\n\*[^*]*\(([^)]*)\)\*/g)].map((match) => match[1]);

describe('session export', () => {
  test('exports attached context as context and drops server prompt plumbing', () => {
    const attached: SessionRecord = {
      info: {
        id: 's1', sessionID: 'session', role: 'synthetic', time: { created: 0 },
        ...createContextPart({ kind: 'chat-quote', quote: 'Earlier answer', text: 'Fix this detail' }),
      },
      parts: [],
    };
    const plumbing: SessionRecord = {
      info: { id: 's2', sessionID: 'session', role: 'synthetic', time: { created: 0 }, text: 'The user is returning after a break.' },
      parts: [],
    };

    const markdown = formatSessionAsMarkdown([plumbing, attached, user(), answer()], 'Session');

    expect(markdown).toContain('**Context**');
    expect(markdown).toContain('Fix this detail');
    expect(markdown).not.toContain('returning after a break');
    expect(markdown).toContain('Fixed it');
  });

  test('names the thinking level next to the model for the main agent and sub-agents', () => {
    const child = { title: 'Explore', agent: 'explore', records: [answer('max')], children: [] };

    const markdown = formatSessionAsMarkdown([user(), answer('high')], 'Session', [child]);

    expect(assistantDetails(markdown)).toEqual([
      'anthropic/claude-opus-4-1, thinking: high',
      'anthropic/claude-opus-4-1, thinking: max',
    ]);
  });

  test('writes each compaction summary under its own heading, from a native session or OpenCode', () => {
    const compaction = (id: string, summary: string, status: 'completed' | 'failed' = 'completed'): SessionRecord => ({
      info: { id, sessionID: 'session', role: 'compaction', time: { created: 4 }, status, reason: 'auto', summary },
      parts: [],
    });
    // A native Claude Code session keeps the summary in a message after an empty marker.
    const nativeSummary: SessionRecord = {
      info: {
        id: 'k1_summary', sessionID: 'session', role: 'assistant', agent: 'build', providerID: 'claude-native', modelID: '',
        parentID: 'k1', summary: true, time: { created: 5, completed: 5 },
      },
      parts: [text('k1_summary', 'Work so far.')],
    };

    const markdown = formatSessionAsMarkdown([
      user(), answer(), compaction('k1', ''), nativeSummary, compaction('c1', 'OpenCode wrote this.'), compaction('c2', 'Half written.', 'failed'),
    ], 'Session');

    expect(markdown.match(/\*\*Compaction summary\*\*/g)).toHaveLength(2);
    expect(markdown).toContain('Work so far.');
    expect(markdown).toContain('OpenCode wrote this.');
    expect(markdown).not.toContain('Half written.');
    expect(markdown).not.toContain('claude-native');
    expect(assistantDetails(markdown)).toEqual(['anthropic/claude-opus-4-1']);
  });

  test('keeps the model alone when no thinking level was picked', () => {
    const markdown = [undefined, 'default', 'none']
      .map((variant) => formatSessionAsMarkdown([answer(variant)], 'Session'))
      .join('\n');

    expect(assistantDetails(markdown)).toEqual([
      'anthropic/claude-opus-4-1',
      'anthropic/claude-opus-4-1',
      'anthropic/claude-opus-4-1',
    ]);
  });
});
