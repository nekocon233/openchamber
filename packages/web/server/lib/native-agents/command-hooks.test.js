import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { toolCallId } from './antigravity/history-projection.js';
import { createNativeCommandHooks } from './command-hooks.js';

const HELPER = fileURLToPath(new URL('./command-hook.mjs', import.meta.url));
const THREAD = '01a27e46-cf24-7792-9fc5-6d156c9d3822';
const SUBAGENT_THREAD = '01a27e67-1b33-73a0-b75c-eb8a3cdb4b82';
const CONVERSATION = '67b84ea9-449c-4922-969a-e883c2e104bf';

const cleanup = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const tempDir = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const repository = () => {
  const root = tempDir('openchamber-command-hook-repo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '--quiet');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'alpha\nbeta\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'start');
  return root;
};

// The helper a CLI runs for each hook, started the way the CLI starts it:
// the hook payload on stdin and only the environment the CLI passes down.
const runHook = (env, args, input) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [HELPER, ...args], { env: { PATH: process.env.PATH ?? '', ...env } }, (error, stdout) => {
    if (error) reject(error);
    else resolve(stdout);
  });
  child.stdin.end(JSON.stringify(input));
});

const startHooks = async () => {
  const hooks = createNativeCommandHooks({ dataDir: tempDir('openchamber-command-hook-data-'), resolveNode: async () => process.execPath });
  cleanup.push(() => hooks.close());
  return { hooks, launch: await hooks.launch() };
};

const codexCall = (root, phase) => ({
  session_id: THREAD,
  turn_id: 'turn-1',
  cwd: root,
  hook_event_name: phase === 'before' ? 'PreToolUse' : 'PostToolUse',
  tool_name: 'Bash',
  tool_use_id: 'exec-1',
  tool_input: { command: 'python3 rewrite.py' },
});

const agyCall = (root, phase, stepIdx, args = {}) => ({
  conversationId: CONVERSATION,
  cwd: root,
  stepIdx,
  hookEventName: phase === 'before' ? 'PreToolUse' : 'PostToolUse',
  toolCall: { id: `toolu_${stepIdx}`, name: 'run_command', args: { CommandLine: 'python3 rewrite.py', WaitMsBeforeAsync: 5000, ...args } },
});

describe('Command hooks from Codex and Antigravity', () => {
  it('records what a Codex shell call changed in the session worktree under the call id, whatever it printed', async () => {
    const root = repository();
    const { hooks, launch } = await startHooks();

    expect(await runHook(launch.env, ['codex', 'before'], codexCall(root, 'before'))).toBe('');
    fs.writeFileSync(path.join(root, 'notes.txt'), 'alpha\ngamma\n');
    expect(await runHook(launch.env, ['codex', 'after'], { ...codexCall(root, 'after'), tool_response: 'x'.repeat(2 * 1024 * 1024) })).toBe('');

    expect(hooks.changes.recordFor('exec-1')).toEqual({
      files: [{ filePath: path.join(root, 'notes.txt'), hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' alpha', '-beta', '+gamma'] }] }],
      moreFiles: 0,
      changedFiles: [path.join(root, 'notes.txt')],
    });
  });

  it('files a Codex subagent call under the subagent thread', async () => {
    const root = repository();
    const { hooks, launch } = await startHooks();
    const call = (phase) => ({ ...codexCall(root, phase), agent_id: SUBAGENT_THREAD, agent_type: 'default' });

    await runHook(launch.env, ['codex', 'before'], call('before'));
    fs.writeFileSync(path.join(root, 'notes.txt'), 'from the subagent\n');
    await runHook(launch.env, ['codex', 'after'], call('after'));

    expect([...(await hooks.changes.sessionRecords(`ncx_${SUBAGENT_THREAD}`)).keys()]).toEqual(['exec-1']);
    expect((await hooks.changes.sessionRecords(`ncx_${THREAD}`)).size).toBe(0);
  });

  it('records an Antigravity command under its step and leaves daemons alone', async () => {
    const root = repository();
    const { hooks, launch } = await startHooks();

    expect(await runHook(launch.env, ['antigravity', 'before'], agyCall(root, 'before', 2))).toBe('{}');
    expect(await runHook(launch.env, ['antigravity', 'before'], agyCall(root, 'before', 4, { IsDaemon: true }))).toBe('{}');
    fs.writeFileSync(path.join(root, 'made.txt'), 'new\n');
    await runHook(launch.env, ['antigravity', 'after'], agyCall(root, 'after', 2));
    await runHook(launch.env, ['antigravity', 'after'], agyCall(root, 'after', 4, { IsDaemon: true }));

    expect(hooks.changes.recordFor(toolCallId(CONVERSATION, 2))).toMatchObject({ files: [{ filePath: path.join(root, 'made.txt'), created: true }] });
    expect(hooks.changes.recordFor(toolCallId(CONVERSATION, 4))).toBeNull();
  });

  it('records nothing for a caller without the token and lets commands outside OpenChamber run', async () => {
    const root = repository();
    const { hooks, launch } = await startHooks();
    const forged = { ...launch.env, OPENCHAMBER_COMMAND_HOOK_TOKEN: 'f'.repeat(64) };

    await runHook(forged, ['codex', 'before'], codexCall(root, 'before'));
    fs.writeFileSync(path.join(root, 'notes.txt'), 'forged\n');
    await runHook(forged, ['codex', 'after'], codexCall(root, 'after'));

    expect(hooks.changes.recordFor('exec-1')).toBeNull();
    expect(await runHook({}, ['antigravity', 'before'], agyCall(root, 'before', 2))).toBe('{}');
    expect(await runHook({}, ['codex', 'before'], codexCall(root, 'before'))).toBe('');
  });
});
