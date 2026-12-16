import { describe, expect, it } from 'vitest';

import { mapClaudeToolResult, mapClaudeToolUse, slimToolResult } from './tools.js';
import { recordedFileChanges } from '@openchamber/ui/lib/opencode/tools';

describe('Claude tool source mapping', () => {
  it('marks the raw MCP namespace without guessing from the mapped name', () => {
    const input = { query: 'parser', limit: 3 };
    const mcp = mapClaudeToolUse('mcp__docs__search', input);
    const ordinary = mapClaudeToolUse('docs_search', input);
    expect(mcp).toEqual({
      tool: 'docs_search', input, title: 'parser', metadata: { openchamberToolSource: 'mcp' },
    });
    expect(ordinary).toEqual({ tool: 'docs_search', input, title: 'parser' });
  });

  it.each(['mcp__docs__read', 'mcp__docs__skill', 'mcp__docs__Bash'])('keeps %s in the MCP namespace with its original input', (name) => {
    expect(mapClaudeToolUse(name, { query: 'parser' })).toEqual({
      tool: name.slice('mcp__'.length).replace('__', '_'),
      input: { query: 'parser' },
      title: 'parser',
      metadata: { openchamberToolSource: 'mcp' },
    });
  });

  it.each(['docs_search', 'mcp__docs', 'mcp____search', 'mcp__docs__', 'MCP__docs__search'])('does not infer MCP provenance for %s', (name) => {
    expect(mapClaudeToolUse(name, {}).metadata).toBeUndefined();
  });

  it('identifies Skill for both work status and transcript navigation', () => {
    expect(mapClaudeToolUse('Skill', { skill: 'theme-system', args: 'buttons' })).toEqual({
      tool: 'skill', input: { id: 'theme-system', name: 'theme-system' }, title: 'theme-system',
    });
  });
});

const hunk = (oldStart, oldLines, newStart, newLines, lines) => ({ oldStart, oldLines, newStart, newLines, lines });
const file = (name, hunks, flags = {}) => ({ filePath: `/work/project/${name}`, hunks, ...flags });
const path = (name) => `/work/project/${name}`;
const typeFix = hunk(593, 4, 593, 3, ['     {', '-        var a = b as C;', '-        if (a == null) return;', '+        if (b is not C a) return;', '     }']);
const oneLine = hunk(10, 1, 10, 1, ['-old', '+new']);

// The Bash result Claude Code writes for a command that changed files: the
// command's output plus the record of what it changed.
const commandResult = (record) => ({ stdout: 'done', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, bashEditDiff: record });
const bashMetadata = (record) => mapClaudeToolResult('bash', 'done', commandResult(record)).metadata;

describe('structured Claude terminal answers', () => {
  it('preserves quoted, multiline and comma-separated native answers without presentation parsing', () => {
    const result = {
      questions: [{ question: 'Which "features"?', multiSelect: true }],
      answers: { 'Which "features"?': 'A, B, "custom"\n第二行' }, response: 'Additional\nnotes',
    };
    const slim = slimToolResult(result);
    expect(mapClaudeToolResult('question', 'Unparseable presentation', slim)).toEqual({
      output: 'Unparseable presentation',
      metadata: { questionAnswers: [['A, B, "custom"\n第二行']], questionStatus: 'answered', questionResponse: 'Additional\nnotes' },
    });
  });
});

describe('file changes Claude Code recorded for a Bash command', () => {
  it('shows the hunks it kept as the diffs the edit renderers read', () => {
    const metadata = bashMetadata({ files: [file('src/Service.cs', [typeFix])], moreFiles: 0, changedFiles: [path('src/Service.cs')] });
    const diff = '--- /work/project/src/Service.cs\n+++ /work/project/src/Service.cs\n@@ -593,4 +593,3 @@\n'
      + '     {\n-        var a = b as C;\n-        if (a == null) return;\n+        if (b is not C a) return;\n     }\n';
    expect(metadata).toEqual({
      files: [{ filePath: path('src/Service.cs'), type: 'update', diff, additions: 1, deletions: 2 }],
      diff,
      recordedFileChanges: { withoutDiff: [], unnamed: 0 },
      exit: 0,
    });
  });

  it('names the changed files past its five diffs in the order the CLI listed them', () => {
    const shown = ['a.md', 'b.md', 'c.cs', 'd.cs', 'e.cs'];
    const metadata = bashMetadata({
      files: shown.map((name) => file(name, [oneLine])),
      moreFiles: 4,
      changedFiles: [...shown, 'f.cs', 'g.cs', 'h.cs', 'i.cs'].map(path),
    });
    expect(metadata.files.map((entry) => entry.filePath)).toEqual(shown.map(path));
    expect(metadata.recordedFileChanges).toEqual({ withoutDiff: ['f.cs', 'g.cs', 'h.cs', 'i.cs'].map(path), unnamed: 0 });
  });

  it('names a file whose change was too large to keep, with no diff', () => {
    expect(bashMetadata({ files: [], moreFiles: 1, changedFiles: [path('src/Big.cs')] })).toEqual({
      recordedFileChanges: { withoutDiff: [path('src/Big.cs')], unnamed: 0 },
      exit: 0,
    });
  });

  it('counts the changed files the CLI did not name once its list is cut', () => {
    const named = Array.from({ length: 200 }, (_, index) => path(`gen/${index}.txt`));
    const { recordedFileChanges } = bashMetadata({ files: [], moreFiles: 305, changedFiles: named });
    expect(recordedFileChanges.withoutDiff).toHaveLength(200);
    expect(recordedFileChanges.unnamed).toBe(105);
  });

  it('keeps an unavailable diff and changes shared with another command as flags', () => {
    expect(bashMetadata({ files: [file('a.cs', [oneLine])], moreFiles: 1, changedFiles: [path('a.cs'), path('huge.bin')], unavailable: true }).recordedFileChanges)
      .toEqual({ withoutDiff: [path('huge.bin')], unnamed: 0, unavailable: true });
    expect(bashMetadata({ files: [file('a.cs', [oneLine])], moreFiles: 0, changedFiles: [path('a.cs')], shared: true }).recordedFileChanges)
      .toEqual({ withoutDiff: [], unnamed: 0, shared: true });
  });

  it('tells created and deleted files from updates, empty ones included', () => {
    const metadata = bashMetadata({
      files: [
        file('new.txt', [hunk(0, 0, 1, 2, ['+one', '+two'])], { created: true }),
        file('empty.txt', [], { created: true }),
        file('gone.txt', [], { deleted: true }),
      ],
      moreFiles: 0,
      changedFiles: ['new.txt', 'empty.txt', 'gone.txt'].map(path),
    });
    expect(metadata.files.map((entry) => [entry.type, entry.diff])).toEqual([
      ['add', '--- /dev/null\n+++ /work/project/new.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n'],
      ['add', '--- /dev/null\n+++ /work/project/empty.txt\n@@ -0,0 +0,0 @@\n'],
      ['delete', '--- /work/project/gone.txt\n+++ /dev/null\n@@ -0,0 +0,0 @@\n'],
    ]);
    expect(metadata.recordedFileChanges.withoutDiff).toEqual([]);
  });

  it.each([
    ['a skipped git command', { files: [], moreFiles: 0, skipped: true }],
    ['a record that names nothing', { files: [], moreFiles: 0, unavailable: true }],
    ['a malformed record', { files: 'src/a.cs', moreFiles: 1 }],
    ['a negative count', { files: [], moreFiles: -1, changedFiles: [path('a.cs')] }],
  ])('adds no change record for %s', (_name, record) => {
    expect(bashMetadata(record)).toEqual({ exit: 0 });
  });

  it('gives a finished foreground run exit code 0 and a failed command nothing', () => {
    expect(mapClaudeToolResult('bash', 'done', { stdout: 'done', stderr: '', interrupted: false, isImage: false }).metadata).toEqual({ exit: 0 });
    expect(mapClaudeToolResult('bash', 'Exit code 1', 'Error: Exit code 1').metadata).toEqual({});
  });

  it.each([
    ['an interrupted run', { interrupted: true }, {}],
    ['a run sent to the background', { backgroundTaskId: 'b3fh1k1k9', backgroundOutputPath: '/tmp/claude-0/tasks/b3fh1k1k9.output' }, {}],
    ['a non-zero exit the CLI read as success', { returnCodeInterpretation: 'No matches found' }, {}],
    ['tests that failed behind a masked exit code', { hiddenRunFailure: 'tests' }, { hiddenRunFailure: 'tests' }],
  ])('claims no clean exit for %s, live and from history', (_name, fields, expected) => {
    const raw = { stdout: ' 6 pass\n 1 fail', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, ...fields };
    expect(mapClaudeToolResult('bash', 'done', raw).metadata).toEqual(expected);
    expect(mapClaudeToolResult('bash', 'done', slimToolResult(raw)).metadata).toEqual(expected);
  });

  it('adds what OpenChamber recorded in other worktrees to the record of the session repository, counting a file both name once', () => {
    const own = {
      files: [file('a.cs', [oneLine]), { filePath: '/work/task/b.cs', hunks: [oneLine] }],
      moreFiles: 1,
      changedFiles: [path('a.cs'), '/work/task/b.cs', '/work/task/c.bin'],
    };
    const metadata = mapClaudeToolResult('bash', 'done', commandResult({ files: [file('a.cs', [typeFix])], moreFiles: 0, changedFiles: [path('a.cs')] }), own).metadata;
    expect(metadata.files.map((entry) => [entry.filePath, entry.deletions])).toEqual([[path('a.cs'), 2], ['/work/task/b.cs', 1]]);
    expect(metadata.recordedFileChanges).toEqual({ withoutDiff: ['/work/task/c.bin'], unnamed: 0 });
    expect(metadata.exit).toBe(0);
  });

  it('shows what a failed command changed in another worktree, with no exit code', () => {
    const own = { files: [{ filePath: '/work/task/b.cs', hunks: [oneLine] }], moreFiles: 0, changedFiles: ['/work/task/b.cs'] };
    const metadata = mapClaudeToolResult('bash', 'Exit code 1', 'Error: Exit code 1', own).metadata;
    expect(metadata.files.map((entry) => entry.filePath)).toEqual(['/work/task/b.cs']);
    expect(metadata.recordedFileChanges).toEqual({ withoutDiff: [], unnamed: 0 });
    expect(metadata.exit).toBeUndefined();
  });

  it('reads the record only on a Bash call', () => {
    const record = { files: [file('a.cs', [oneLine])], moreFiles: 0, changedFiles: [path('a.cs')] };
    expect(mapClaudeToolResult('read', 'text', commandResult(record)).metadata).toEqual({});
  });

  it('keeps the record and drops the output when history slims the result, and projects it the same way', () => {
    const record = { files: [file('a.cs', [oneLine])], moreFiles: 1, changedFiles: [path('a.cs'), path('b.cs')] };
    const slim = slimToolResult(commandResult(record));
    expect(slim).toEqual({ interrupted: false, bashEditDiff: record });
    expect(mapClaudeToolResult('bash', 'done', slim)).toEqual(mapClaudeToolResult('bash', 'done', commandResult(record)));
  });

  it('gives the UI a record it reads', () => {
    const metadata = bashMetadata({ files: [file('a.cs', [oneLine])], moreFiles: 1, changedFiles: [path('a.cs'), path('b.cs')], shared: true });
    expect(recordedFileChanges('bash', metadata)).toEqual({
      hasDiffs: true, withoutDiff: [path('b.cs')], unnamed: 0, unavailable: false, shared: true, complete: false,
    });
  });

  it('keeps only how a command without a change record ended', () => {
    expect(slimToolResult(commandResult({ files: [], moreFiles: 0, skipped: true }))).toEqual({ interrupted: false });
    expect(slimToolResult({ stdout: 'done', stderr: '', interrupted: false, isImage: false })).toEqual({ interrupted: false });
  });

  it('preserves lightweight metadata for TaskCreate, TaskUpdate and TaskStop across history slimming', () => {
    const createRaw = { task: { id: '41', subject: 'Implement parser' }, extra: 'drop-me' };
    const createSlim = slimToolResult(createRaw);
    expect(createSlim).toEqual({ task: { id: '41', subject: 'Implement parser' } });
    expect(mapClaudeToolResult('TaskCreate', 'Created #41', createSlim).metadata).toEqual({
      taskCreate: { taskId: '41', subject: 'Implement parser' },
    });

    const updateRaw = {
      taskId: '41',
      statusChange: { from: 'in_progress', to: 'completed' },
      updatedFields: ['status', 'description'],
      noise: 123,
    };
    const updateSlim = slimToolResult(updateRaw);
    expect(updateSlim).toEqual({
      taskId: '41',
      statusChange: { from: 'in_progress', to: 'completed' },
      updatedFields: ['status', 'description'],
    });
    expect(mapClaudeToolResult('TaskUpdate', 'Updated #41', updateSlim).metadata).toEqual({
      taskUpdate: {
        taskId: '41',
        statusChange: { from: 'in_progress', to: 'completed' },
        updatedFields: ['status', 'description'],
      },
    });

    const stopRaw = {
      task_id: 'bg-7',
      task_type: 'local_bash',
      command: 'bun run dev --port 3100',
    };
    const stopSlim = slimToolResult(stopRaw);
    expect(stopSlim).toEqual(stopRaw);
    expect(mapClaudeToolResult('TaskStop', JSON.stringify(stopRaw), stopSlim).metadata).toEqual({
      taskStop: { taskId: 'bg-7', taskType: 'local_bash', command: 'bun run dev --port 3100' },
    });
  });
});
