import { describe, expect, test } from 'bun:test';

import type { AssistantMessage, ToolPart } from '@/lib/opencode/model';
import { summarizeLiveActivity } from './liveActivitySummary';
import { projectTurnChangedFiles } from './projectTurnSummary';
import type { ChatMessageEntry } from './types';

const makeAssistant = (parts: ToolPart[]): ChatMessageEntry => {
    const info: AssistantMessage = {
        id: 'msg_1',
        sessionID: 'ses_1',
        role: 'assistant',
        parentID: 'usr_1',
        modelID: 'claude',
        providerID: 'claude-native',
        agent: 'build',
        time: { created: 1, completed: 2 },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    };
    return { info, parts };
};

const tool = (id: string, name: string, state: ToolPart['state']): ToolPart => ({
    id,
    sessionID: 'ses_1',
    messageID: 'msg_1',
    type: 'tool',
    callID: `call_${id}`,
    tool: name,
    state,
});

describe('summarizeLiveActivity', () => {
    test('includes inferred cross-worktree shell edits without fabricating diff counts', () => {
        const bashEdit = tool('t1', 'bash', {
            status: 'completed',
            input: { command: 'cd /opt/openchamber-worktrees/fix-1 && sed -i "s/a/b/" src/app.ts && mv src/old.ts src/new.ts' },
            output: '',
            title: 'bash',
            metadata: {},
            time: { start: 1, end: 2 },
        });
        const realEdit = tool('t2', 'edit', {
            status: 'completed',
            input: { filePath: '/opt/openchamber/src/main.ts' },
            output: '',
            title: 'edit',
            metadata: { diff: '@@ -1,1 +1,2 @@\n-old\n+new\n+more' },
            time: { start: 2, end: 3 },
        });

        const messages = [makeAssistant([bashEdit, realEdit])];
        const summary = summarizeLiveActivity(messages);

        expect(summary.files).toBe(3);
        expect(summary.hasCompleteDiff).toBe(false);
        expect(summary.changedFiles).toEqual([
            { path: '/opt/openchamber-worktrees/fix-1/src/app.ts', inferred: true },
            { path: '/opt/openchamber-worktrees/fix-1/src/new.ts', inferred: true },
            { path: '/opt/openchamber/src/main.ts', additions: 2, deletions: 1 },
        ]);

        const projected = projectTurnChangedFiles(messages);
        expect(projected).toEqual([
            { file: '/opt/openchamber-worktrees/fix-1/src/app.ts', inTurnDiff: false },
            { file: '/opt/openchamber-worktrees/fix-1/src/new.ts', inTurnDiff: false },
            { file: '/opt/openchamber/src/main.ts', additions: 2, deletions: 1, inTurnDiff: true },
        ]);
    });

    test('counts a command\'s recorded changes only when no git step brought them in', () => {
        const record = {
            files: [{ filePath: '/opt/openchamber/src/app.ts', diff: '--- a\n+++ b\n@@ -1 +1,2 @@\n-old\n+new\n+more\n' }],
            recordedFileChanges: { withoutDiff: [], unnamed: 0 },
        };
        const command = (id: string, line: string) => tool(id, 'bash', {
            status: 'completed', input: { command: line }, output: '', title: 'bash', metadata: record, time: { start: 1, end: 2 },
        });
        const edited = summarizeLiveActivity([makeAssistant([command('t1', 'python3 tools/bump.py')])]);
        expect(edited.changedFiles).toEqual([{ path: '/opt/openchamber/src/app.ts', additions: 2, deletions: 1 }]);
        const merged = summarizeLiveActivity([makeAssistant([command('t2', 'git worktree prune; git fetch -q origin main && git merge --ff-only origin/main')])]);
        expect(merged.files).toBe(0);
        expect(merged.changedFiles).toEqual([]);
    });

    test('tracks latest checklist progress from update_steps and todowrite', () => {
        const steps = tool('s1', 'update_steps', {
            status: 'completed',
            input: {
                steps: [
                    { title: 'Inspect', status: 'done' },
                    { title: 'Implement', status: 'in_progress' },
                    { title: 'Verify', status: 'pending' },
                ],
            },
            output: 'ok',
            title: 'Update steps',
            metadata: {},
            time: { start: 1, end: 2 },
        });

        const summary = summarizeLiveActivity([makeAssistant([steps])]);
        expect(summary.steps).toEqual({ done: 1, total: 3 });
    });
});
