import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { configuredAgyAcpMcpServers } from './acp-mcp.js';

it('sends only the configured ACP servers for the selected native source and gates enterprise mode', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-agy-mcp-'));
  const file = path.join(root, 'mcp.json');
  const cwd = path.join(root, 'project');
  const conversationId = 'f1033b7a-88c5-4b77-bbec-6d63ec3a1188';
  const env = { OPENCHAMBER_AGY_ACP_MCP_SERVERS_FILE: file, ACP_TEST_HEADER: 'fixture-value' };
  const setup = { protocolVersion: 1, agentInfo: { version: '1.5.26' }, agentCapabilities: { mcpCapabilities: { http: true } } };
  const remote = { type: 'http', name: 'fixture', url: 'https://mcp.example.test/', headers: [{ name: 'x-fixture', valueFromEnv: 'ACP_TEST_HEADER' }] };
  const local = { name: 'local', command: path.join(root, 'local-mcp') };
  try {
    await writeFile(file, JSON.stringify({ defaults: [local], directories: { [cwd]: [remote] }, sessions: { [conversationId]: [] } }));
    expect(await configuredAgyAcpMcpServers({ cwd, conversationId: null, setup }, { env })).toEqual([
      { ...remote, headers: [{ name: 'x-fixture', value: 'fixture-value' }] },
    ]);
    expect(await configuredAgyAcpMcpServers({ cwd: root, conversationId: null, setup }, { env })).toEqual([
      { ...local, args: [], env: [] },
    ]);
    expect(await configuredAgyAcpMcpServers({ cwd, conversationId, setup }, { env })).toEqual([]);
    expect(await configuredAgyAcpMcpServers({ cwd, conversationId: null, setup }, { env, blocked: () => true })).toEqual([]);
    await expect(configuredAgyAcpMcpServers({ cwd, conversationId: null, setup: { ...setup, agentCapabilities: {} } }, { env }))
      .rejects.toMatchObject({ code: 'NATIVE_ANTIGRAVITY_MCP_CONFIG' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
