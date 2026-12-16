import { describe, expect, test } from 'bun:test';

import { countOutputLines, getConciseToolName, getConciseToolResult, type ConciseToolCall } from './conciseToolRow';

const call = (overrides: Partial<ConciseToolCall>): ConciseToolCall => ({
    tool: 'bash',
    phase: 'done',
    error: undefined,
    output: undefined,
    diffStats: null,
    showsFileChanges: false,
    writeLines: null,
    subagentToolCalls: 0,
    ...overrides,
});

describe('concise tool rows', () => {
    test('name built-in tools the way the CLIs do and keep any other name as called', () => {
        expect(getConciseToolName('bash', 'bash')).toBe('Bash');
        expect(getConciseToolName('apply_patch', 'apply_patch')).toBe('Patch');
        expect(getConciseToolName('taskcreate', 'TaskCreate')).toBe('TaskCreate');
        expect(getConciseToolName('github_create_issue', 'github_create_issue')).toBe('github_create_issue');
    });

    test('count output lines without the trailing blank ones', () => {
        expect(countOutputLines('')).toBe(0);
        expect(countOutputLines('  \n\n')).toBe(0);
        expect(countOutputLines('one')).toBe(1);
        expect(countOutputLines('one\ntwo\n\n')).toBe(2);
        expect(countOutputLines(Array.from({ length: 40 }, (_, index) => String(index + 1)).join('\n'))).toBe(40);
    });

    test('show what a finished call produced', () => {
        expect(getConciseToolResult(call({ output: 'a\nb\nc' }))).toEqual({ kind: 'lines', count: 3 });
        expect(getConciseToolResult(call({ output: '' }))).toEqual({ kind: 'noOutput' });
        expect(getConciseToolResult(call({ tool: 'edit', output: 'Edited.', diffStats: { added: 1, removed: 1 } }))).toEqual({ kind: 'diff', added: 1, removed: 1 });
        expect(getConciseToolResult(call({ tool: 'write', output: 'Wrote file.', writeLines: 4 }))).toEqual({ kind: 'added', lines: 4 });
    });

    test('leave the line out where a count would only restate a status sentence', () => {
        expect(getConciseToolResult(call({ tool: 'edit', output: 'The file has been updated.' }))).toBeNull();
        expect(getConciseToolResult(call({ tool: 'todowrite', output: '[{"content":"a"}]' }))).toBeNull();
        expect(getConciseToolResult(call({ tool: 'mystery' }))).toBeNull();
    });

    test('show what a command changed in files instead of its output, when its CLI recorded it', () => {
        expect(getConciseToolResult(call({ output: 'done', showsFileChanges: true, diffStats: { added: 20, removed: 3 } }))).toEqual({ kind: 'diff', added: 20, removed: 3 });
        // Some files without a diff: no total rather than a partial one.
        expect(getConciseToolResult(call({ output: 'done', showsFileChanges: true }))).toBeNull();
        expect(getConciseToolResult(call({ showsFileChanges: true, diffStats: { added: 0, removed: 0 } }))).toBeNull();
    });

    test('show what a finished check counted, else how it ended when that is known, and a timer while it runs', () => {
        expect(getConciseToolResult(call({ output: ' 27 pass\n 0 fail', checks: { passed: 27, failed: 0, outcome: null } }))).toEqual({ kind: 'checks', passed: 27, failed: 0, skipped: undefined, errors: undefined, outcome: null });
        expect(getConciseToolResult(call({ phase: 'failed', error: 'exit 1', checks: { passed: 12, failed: 2, skipped: 1, outcome: 'failed' } }))).toEqual({ kind: 'checks', passed: 12, failed: 2, skipped: 1, errors: undefined, outcome: 'failed' });
        // Without counts, as after a reload that left the output on the server, a known exit code says how the check ended.
        expect(getConciseToolResult(call({ output: '', checks: { outcome: 'failed' } }))).toEqual({ kind: 'checks', outcome: 'failed' });
        expect(getConciseToolResult(call({ output: '', suppressLineCount: true, checks: { outcome: 'passed' } }))).toEqual({ kind: 'checks', outcome: 'passed' });
        // A check that never ran shows why, and one whose end is unknown claims nothing.
        expect(getConciseToolResult(call({ phase: 'failed', error: 'bun: command not found', checks: { outcome: 'failed' } }))).toEqual({ kind: 'error', text: 'bun: command not found' });
        expect(getConciseToolResult(call({ output: 'Command running in background', suppressLineCount: true, checks: { outcome: null } }))).toBeNull();
        expect(getConciseToolResult(call({ phase: 'running', checks: { passed: 4, outcome: null } }))).toEqual({ kind: 'running' });
    });

    test('show the first line of a failure', () => {
        expect(getConciseToolResult(call({ phase: 'failed', error: '\n  Command exited with code 1\nstack…' }))).toEqual({ kind: 'error', text: 'Command exited with code 1' });
        expect(getConciseToolResult(call({ phase: 'failed', error: '   ' }))).toBeNull();
    });

    test('while running, show a timer for commands and progress for subagents', () => {
        expect(getConciseToolResult(call({ phase: 'running' }))).toEqual({ kind: 'running' });
        expect(getConciseToolResult(call({ tool: 'grep', phase: 'running' }))).toBeNull();
        expect(getConciseToolResult(call({ tool: 'task', phase: 'running', subagentToolCalls: 3 }))).toEqual({ kind: 'toolCalls', count: 3 });
        expect(getConciseToolResult(call({ tool: 'task', phase: 'done', output: 'Report' }))).toBeNull();
    });
});
