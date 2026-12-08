import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { isEnterpriseMode } from '../../enterprise-mode.js';
import { NativeAgentError } from '../errors.js';
import { isAgyAcp126OrLater, type AgyAcpSetup } from './acp-capabilities.js';

const absolutePath = z.string().refine((value) => path.isAbsolute(value) && !value.includes('\0'));
const variable = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
const header = z.string().regex(/^[!#$%&'*+.^_`|~\w-]+$/);
const secretValue = (name: z.ZodString) => z.union([
  z.strictObject({ name, value: z.string() }),
  z.strictObject({ name, valueFromEnv: variable }),
]);
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/)
  .refine((value) => !value.toLowerCase().startsWith('openchamber_'));
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  const endpoint = new URL(value);
  return !endpoint.username && !endpoint.password;
});
const server = z.union([
  z.strictObject({ type: z.literal('stdio').optional(), name, command: absolutePath,
    args: z.array(z.string()).max(64).default([]), env: z.array(secretValue(variable)).max(64).default([]) }),
  z.strictObject({ type: z.enum(['http', 'sse']), name, url,
    headers: z.array(secretValue(header)).max(64).default([]) }),
]);
const servers = z.array(server).max(32).refine((items) => new Set(items.map(({ name }) => name.toLowerCase())).size === items.length);
const configuration = z.strictObject({
  defaults: servers.default([]),
  directories: z.record(absolutePath, servers).optional(),
  sessions: z.record(z.uuid(), servers).optional(),
});

type NameValue = { name: string; value: string };
export type AgyAcpMcpServer =
  | { name: string; command: string; args: string[]; env: NameValue[] }
  | { type: 'http' | 'sse'; name: string; url: string; headers: NameValue[] };

const configError = (message: string): NativeAgentError => new NativeAgentError(message, { code: 'NATIVE_ANTIGRAVITY_MCP_CONFIG', status: 502 });

export const configuredAgyAcpMcpServers = async (
  { cwd, conversationId, setup }: { cwd: string; conversationId: string | null | undefined; setup: AgyAcpSetup },
  { env = process.env, blocked = isEnterpriseMode }: { env?: NodeJS.ProcessEnv; blocked?: () => boolean } = {},
): Promise<AgyAcpMcpServer[]> => {
  const file = env.OPENCHAMBER_AGY_ACP_MCP_SERVERS_FILE?.trim();
  if (!file || blocked()) return [];
  if (!path.isAbsolute(file)) throw configError('OpenChamber requires an absolute path to the Antigravity MCP configuration file');
  let raw: unknown;
  try {
    const contents = await readFile(file, 'utf8');
    if (contents.length > 128 * 1024) throw configError('Antigravity MCP configuration exceeded its size limit');
    raw = JSON.parse(contents);
  } catch {
    throw configError('OpenChamber could not read the Antigravity MCP configuration as JSON');
  }
  if (blocked()) return [];
  const parsed = configuration.safeParse(raw);
  if (!parsed.success) throw configError('OpenChamber could not validate the Antigravity MCP configuration');
  const { defaults, directories, sessions } = parsed.data;
  const directoryServers = directories && Object.entries(directories).find(([dir]) => path.resolve(dir) === path.resolve(cwd))?.[1];
  const selected = (conversationId ? sessions?.[conversationId] : undefined) ?? directoryServers ?? defaults;
  if (selected.length && !isAgyAcp126OrLater(setup.agentInfo?.version)) {
    throw configError('Antigravity ACP 1.5.26 or later is required for OpenChamber-managed MCP servers');
  }
  const resolveValues = (values: Array<NameValue | { name: string; valueFromEnv: string }>): NameValue[] => values.map((item) => {
    const value = 'value' in item ? item.value : env[item.valueFromEnv];
    if (value === undefined) throw configError('An environment variable required by the Antigravity MCP configuration is missing');
    return { name: item.name, value };
  });
  return selected.map((item): AgyAcpMcpServer => {
    if ('command' in item) return { name: item.name, command: item.command, args: item.args, env: resolveValues(item.env) };
    if (!setup.agentCapabilities?.mcpCapabilities?.[item.type]) {
      throw configError(`The configured Antigravity ACP runtime does not advertise ${item.type.toUpperCase()} MCP support`);
    }
    const headers = resolveValues(item.headers);
    if (headers.some(({ value }) => /[\r\n\0]/.test(value))) throw configError('An Antigravity MCP header value is invalid');
    return { ...item, headers };
  });
};
