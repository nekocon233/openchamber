import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createNativeCommandChanges } from './command-changes.js';

const SESSION_ID = 'ncl_5b1f0c1e-2d3a-4b5c-8d6e-7f8091a2b3c4';
const FORK_ID = 'ncl_6c2a1d2f-3e4b-4c6d-9e7f-8091a2b3c4d5';
const CODEX_ID = 'ncx_01a27e46-cf24-7792-9fc5-6d156c9d3822';

const directories = [];
afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const tempDir = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  directories.push(dir);
  return dir;
};

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// The session works in `session`; the agent edits a linked worktree of the
// same repository that sits beside it, the way agents here keep one worktree
// per task. Claude Code only records the session's own repository.
const createWorkspace = () => {
  const session = tempDir('openchamber-command-session-');
  git(session, 'init', '--quiet');
  write(session, 'edited.txt', 'one\ntwo\nthree\n');
  write(session, 'removed.txt', 'gone soon\n');
  write(session, '.gitignore', 'build/\n');
  git(session, 'add', '.');
  git(session, 'commit', '--quiet', '-m', 'start');
  const worktree = path.join(tempDir('openchamber-command-worktrees-'), 'task');
  git(session, 'worktree', 'add', '--quiet', '-b', 'task', worktree);
  return { session, worktree, dataDir: tempDir('openchamber-command-data-') };
};

const start = (command, cwd, sessionWorktree = false) => ({ command, cwd, background: false, sessionWorktree });

describe('Command changes in worktrees of the session repository', () => {
  it('records what a command changed in another worktree and nothing that was there before', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    write(worktree, 'dirty.txt', 'edited before the command\n');
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_edit', start(`cd ${worktree} && python3 - <<'EOF'\nprint('edit')\nEOF`, session));
    write(worktree, 'edited.txt', 'one\nTWO\nthree\n');
    write(worktree, 'created.txt', 'new\n');
    fs.rmSync(path.join(worktree, 'removed.txt'));
    write(worktree, 'build/out.js', 'ignored\n');
    write(session, 'edited.txt', 'the CLI records this one\n');
    await changes.after('toolu_edit');

    const record = changes.recordFor('toolu_edit');
    expect(record).toEqual({
      files: [
        { filePath: path.join(worktree, 'created.txt'), hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+new'] }], created: true },
        { filePath: path.join(worktree, 'edited.txt'), hunks: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' one', '-two', '+TWO', ' three'] }] },
        { filePath: path.join(worktree, 'removed.txt'), hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ['-gone soon'] }], deleted: true },
      ],
      moreFiles: 0,
      changedFiles: ['created.txt', 'edited.txt', 'removed.txt'].map((file) => path.join(worktree, file)),
    });
    expect((await changes.sessionRecords(SESSION_ID)).get('toolu_edit')).toEqual(record);
    expect(fs.readdirSync(path.join(dataDir, 'native-agents', 'command-snapshots'))).toEqual([]);
  });

  it('keeps diffs for five files and names the rest, a change too large for a diff included', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_many', start(`node ${worktree}/scripts/generate.js`, session));
    write(worktree, 'big.txt', Array.from({ length: 500 }, (_, index) => `line ${index}`).join('\n'));
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) write(worktree, `small/${name}.txt`, `${name}\n`);
    await changes.after('toolu_many');

    const record = changes.recordFor('toolu_many');
    expect(record.files.map((file) => path.relative(worktree, file.filePath))).toEqual(['small/a.txt', 'small/b.txt', 'small/c.txt', 'small/d.txt', 'small/e.txt']);
    expect(record.changedFiles).toHaveLength(8);
    expect(record.changedFiles).toContain(path.join(worktree, 'big.txt'));
    expect(record.moreFiles).toBe(3);
  });

  it('leaves a repository of its own alone, whatever its config would run on git add', async () => {
    const { session, dataDir } = createWorkspace();
    const unrelated = tempDir('openchamber-command-unrelated-');
    git(unrelated, 'init', '--quiet');
    write(unrelated, 'README.md', 'downloaded\n');
    const marker = path.join(tempDir('openchamber-command-marker-'), 'ran');
    git(unrelated, 'config', 'core.fsmonitor', `touch ${marker}; true`);
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_unrelated', start(`sed -i s/downloaded/edited/ ${unrelated}/README.md`, session));
    write(unrelated, 'README.md', 'edited\n');
    await changes.after('toolu_unrelated');

    expect(changes.recordFor('toolu_unrelated')).toBeNull();
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('records nothing for a command that names no other worktree, runs in the background or changes nothing', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_own', start(`sed -i s/one/ONE/ ${session}/edited.txt 2>/dev/null`, session));
    write(session, 'edited.txt', 'ONE\n');
    await changes.after('toolu_own');
    await changes.before(SESSION_ID, 'toolu_background', { command: `cd ${worktree} && bun run dev`, cwd: session, background: true, sessionWorktree: false });
    write(worktree, 'log.txt', 'started\n');
    await changes.after('toolu_background');
    await changes.before(SESSION_ID, 'toolu_read', start(`cat ${worktree}/edited.txt`, session));
    await changes.after('toolu_read');

    expect(['toolu_own', 'toolu_background', 'toolu_read'].map((id) => changes.recordFor(id))).toEqual([null, null, null]);
    expect((await changes.sessionRecords(SESSION_ID)).size).toBe(0);
  });

  it('records the session worktree itself for a CLI that records nothing of its own', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(CODEX_ID, 'exec-1', start(`python3 rewrite.py && cp out.txt ${worktree}/copied.txt`, session, true));
    write(session, 'edited.txt', 'one\nTWO\nthree\n');
    write(worktree, 'copied.txt', 'copy\n');
    await changes.after('exec-1');

    expect(changes.recordFor('exec-1')).toMatchObject({
      files: [
        { filePath: path.join(session, 'edited.txt'), hunks: [{ lines: [' one', '-two', '+TWO', ' three'] }] },
        { filePath: path.join(worktree, 'copied.txt'), created: true },
      ],
      moreFiles: 0,
    });
    expect([...(await changes.sessionRecords(CODEX_ID)).keys()]).toEqual(['exec-1']);
  });

  it('marks commands that changed the same worktree at the same time as shared', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_first', start(`cd ${worktree} && ./first.sh`, session));
    await changes.before(SESSION_ID, 'toolu_second', start(`cd ${worktree} && ./second.sh`, session));
    write(worktree, 'first.txt', 'first\n');
    await changes.after('toolu_first');
    write(worktree, 'second.txt', 'second\n');
    await changes.after('toolu_second');

    // Neither window can tell whose change a file is, so the second command's
    // record holds both files and both carry the flag.
    expect(changes.recordFor('toolu_first')).toMatchObject({ changedFiles: [path.join(worktree, 'first.txt')], shared: true });
    expect(changes.recordFor('toolu_second')).toMatchObject({ changedFiles: ['first.txt', 'second.txt'].map((file) => path.join(worktree, file)), shared: true });
  });

  it('forgets a call that never ran, so it neither records nor marks a later command as shared', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });

    await changes.before(SESSION_ID, 'toolu_denied', start(`rm -rf ${worktree}/edited.txt`, session));
    await changes.discard('toolu_denied');
    await changes.before(SESSION_ID, 'toolu_stopped', start(`cd ${worktree} && make`, session));
    await changes.discardSession(SESSION_ID);
    const racing = changes.before(SESSION_ID, 'toolu_racing', start(`cd ${worktree} && make test`, session));
    await changes.discardSession(SESSION_ID);
    await racing;
    await changes.before(SESSION_ID, 'toolu_next', start(`cd ${worktree} && ./edit.sh`, session));
    write(worktree, 'edited.txt', 'next\n');
    await changes.after('toolu_denied');
    await changes.after('toolu_stopped');
    await changes.after('toolu_racing');
    await changes.after('toolu_next');

    expect(changes.recordFor('toolu_denied')).toBeNull();
    expect(changes.recordFor('toolu_stopped')).toBeNull();
    expect(changes.recordFor('toolu_racing')).toBeNull();
    expect(changes.recordFor('toolu_next').shared).toBeUndefined();
  });

  it('copies the records to a fork and removes them with the session', async () => {
    const { session, worktree, dataDir } = createWorkspace();
    const changes = createNativeCommandChanges({ dataDir });
    for (const id of ['toolu_first', 'toolu_second']) {
      await changes.before(SESSION_ID, id, start(`cd ${worktree} && ./edit.sh`, session));
      write(worktree, `${id}.txt`, `${id}\n`);
      await changes.after(id);
    }

    await changes.fork(SESSION_ID, FORK_ID);
    expect([...(await changes.sessionRecords(FORK_ID)).keys()]).toEqual(['toolu_first', 'toolu_second']);
    await changes.forget(SESSION_ID);
    expect((await changes.sessionRecords(SESSION_ID)).size).toBe(0);
    expect((await changes.sessionRecords(FORK_ID)).size).toBe(2);
  });
});
