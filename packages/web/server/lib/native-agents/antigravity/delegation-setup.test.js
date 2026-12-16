import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'jsonc-parser';
import { prepareAgyCommandChanges, prepareAgyDelegation, prepareAgyChecklist } from './mcp-setup.js';

const cleanup = [];
afterEach(async () => { for (const directory of cleanup.splice(0)) await fs.rm(directory, { recursive: true, force: true }); });
const fixture = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-agy-tools-'));
  cleanup.push(directory);
  const config = path.join(directory, '.gemini', 'config');
  await fs.mkdir(config, { recursive: true });
  const tools = { command: process.execPath, args: ['/managed/native-delegation-mcp.mjs'], env: { OPENCHAMBER_DELEGATION_TOKEN: 'must-not-be-written' } };
  return { directory, config, tools };
};
describe('Antigravity managed delegation registration', () => {
  it('registers an independent checklist without writing environment or delegation hooks', async () => {
    const { directory, config } = await fixture();
    const tools = { command: process.execPath, args: ['/managed/native-agy-checklist-mcp.mjs'], env: { OPENCHAMBER_AGY_CHECKLIST: '1' } };
    await prepareAgyChecklist(tools, { HOME: directory });
    const file = path.join(config, 'mcp_config.json');
    const first = await fs.readFile(file, 'utf8');
    await prepareAgyChecklist(tools, { HOME: directory });
    expect(await fs.readFile(file, 'utf8')).toBe(first);
    expect(parse(first).mcpServers.openchamber_checklist).toEqual({ command: tools.command, args: tools.args });
    expect(first).not.toContain('OPENCHAMBER_AGY_CHECKLIST');
    await expect(fs.stat(path.join(config, 'hooks.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses user-owned checklist registrations and malformed configuration', async () => {
    const { directory, config } = await fixture();
    for (const original of ['{broken', '{"mcpServers":{"openchamber_checklist":{"command":"user-owned"}}}']) {
      const file = path.join(config, 'mcp_config.json');
      await fs.writeFile(file, original);
      await expect(prepareAgyChecklist({ command: 'node', args: ['/managed/checklist-mcp.mjs'] }, { HOME: directory }))
        .rejects.toMatchObject({ code: 'NATIVE_ANTIGRAVITY_CHECKLIST_SETUP_FAILED' });
      expect(await fs.readFile(file, 'utf8')).toBe(original);
    }
  });
  it('preserves JSONC comments and unrelated servers without persisting credentials', async () => {
    const { directory, config, tools } = await fixture();
    await fs.writeFile(path.join(config, 'mcp_config.json'), '// user servers\n{"mcpServers":{"existing":{"command":"existing-worker"}},}\n');
    await fs.writeFile(path.join(config, 'hooks.json'), '{"user-hook":{"enabled":false}}');
    await prepareAgyDelegation(tools, { HOME: directory });
    const mcp = await fs.readFile(path.join(config, 'mcp_config.json'), 'utf8');
    const hooks = await fs.readFile(path.join(config, 'hooks.json'), 'utf8');
    expect(mcp).toContain('// user servers');
    expect(parse(mcp).mcpServers.existing).toEqual({ command: 'existing-worker' });
    expect(parse(hooks)['user-hook']).toEqual({ enabled: false });
    expect(mcp + hooks).not.toContain('must-not-be-written');
    expect(parse(hooks)['openchamber-delegation'].PreToolUse[0].matcher).toContain('invoke_subagent');
  });
  it('accepts the CLI empty MCP file and makes repeated registration idempotent', async () => {
    const { directory, config, tools } = await fixture();
    const file = path.join(config, 'mcp_config.json');
    await fs.writeFile(file, '');
    await prepareAgyDelegation(tools, { HOME: directory });
    const before = await fs.readFile(file, 'utf8');
    await prepareAgyDelegation(tools, { HOME: directory });
    expect(await fs.readFile(file, 'utf8')).toBe(before);
    expect(Object.keys(parse(before).mcpServers)).toEqual(['openchamber_subagents']);
  });
  it('refuses malformed hooks before changing the MCP configuration', async () => {
    const { directory, config, tools } = await fixture();
    const original = '{"mcpServers":{"existing":{"command":"existing-worker"}}}';
    await fs.writeFile(path.join(config, 'mcp_config.json'), original);
    await fs.writeFile(path.join(config, 'hooks.json'), '{broken');
    await expect(prepareAgyDelegation(tools, { HOME: directory })).rejects.toMatchObject({ code: 'NATIVE_DELEGATION_SETUP_FAILED' });
    expect(await fs.readFile(path.join(config, 'mcp_config.json'), 'utf8')).toBe(original);
  });
  it('preserves a user-owned MCP entry using the reserved name', async () => {
    const { directory, config, tools } = await fixture();
    const original = '{"mcpServers":{"openchamber_subagents":{"command":"user-worker"}}}';
    await fs.writeFile(path.join(config, 'mcp_config.json'), original);
    await expect(prepareAgyDelegation(tools, { HOME: directory })).rejects.toMatchObject({ code: 'NATIVE_DELEGATION_SETUP_FAILED' });
    expect(await fs.readFile(path.join(config, 'mcp_config.json'), 'utf8')).toBe(original);
  });

  it.skipIf(process.platform === 'win32')('hooks run_command before and after for command records, beside user hooks and without the bridge credential', async () => {
    const { directory, config } = await fixture();
    const file = path.join(config, 'hooks.json');
    await fs.writeFile(file, '// mine\n{"user-hook":{"enabled":false}}');
    const script = path.join(directory, 'command-hook.mjs');
    const marker = path.join(directory, 'ran');
    await fs.writeFile(script, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' ')); process.stdout.write('{}');`);
    const launch = { node: process.execPath, script, env: {
      OPENCHAMBER_COMMAND_HOOK_NODE: process.execPath,
      OPENCHAMBER_COMMAND_HOOK_SCRIPT: script,
      OPENCHAMBER_COMMAND_HOOK_URL: 'http://127.0.0.1:9/command-hook',
      OPENCHAMBER_COMMAND_HOOK_TOKEN: 'must-not-be-written',
    } };
    await prepareAgyCommandChanges(launch, { HOME: directory });
    const written = await fs.readFile(file, 'utf8');
    expect(written).toContain('// mine');
    expect(written).not.toContain('must-not-be-written');
    expect(written).not.toContain('127.0.0.1');
    const hooks = parse(written);
    expect(hooks['user-hook']).toEqual({ enabled: false });
    const entry = hooks['openchamber-command-changes'];
    expect(Object.keys(entry)).toEqual(['PreToolUse', 'PostToolUse']);
    expect([...entry.PreToolUse, ...entry.PostToolUse].map(({ matcher, hooks: [hook] }) => [matcher, hook.type, hook.timeout])).toEqual([
      ['^run_command$', 'command', 60], ['^run_command$', 'command', 60],
    ]);

    // AGY runs a hook through `sh -c` with the session's environment. A
    // session OpenChamber did not start has no bridge address, and its
    // commands start no Node process; the file names no install's paths.
    expect(written).not.toContain(script);
    const run = (command, env) => execFileSync('sh', ['-c', command], { env: { PATH: process.env.PATH, ...env }, input: '{}', encoding: 'utf8' });
    expect(run(entry.PreToolUse[0].hooks[0].command, {})).toBe('{}\n');
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(run(entry.PostToolUse[0].hooks[0].command, launch.env)).toBe('{}');
    expect(await fs.readFile(marker, 'utf8')).toBe('antigravity after');

    const userOwned = '{"openchamber-command-changes":{"PreToolUse":[]}}';
    await fs.writeFile(file, userOwned);
    await expect(prepareAgyCommandChanges(launch, { HOME: directory })).rejects.toThrow('Hook name collision');
    expect(await fs.readFile(file, 'utf8')).toBe(userOwned);
  });
});
