import { z } from 'zod';

import type { CommandHookLaunch, CommandHookPhase } from '../command-hooks.js';
import type { CodexConnectionOverrides } from './connections.js';
import type { JsonRpcRequest } from './rpc.js';

const HOOK_TIMEOUT_SECONDS = 60;
const PHASES: readonly CommandHookPhase[] = ['before', 'after'];
const EVENTS = { before: 'PreToolUse', after: 'PostToolUse' } as const satisfies Record<CommandHookPhase, string>;

const listedHooks = z.object({
  data: z.array(z.object({
    hooks: z.array(z.object({
      key: z.string(),
      source: z.string(),
      command: z.string().optional(),
      currentHash: z.string(),
      trustStatus: z.string(),
    }).passthrough()),
  }).passthrough()),
}).passthrough();

const quote = (value: string): string => `"${value.replaceAll('"', '""')}"`;

export const codexHookCommand = (launch: CommandHookLaunch, phase: CommandHookPhase): string => (
  process.platform === 'win32'
    ? `${quote(launch.node)} ${quote(launch.script)} codex ${phase}`
    : `"$OPENCHAMBER_COMMAND_HOOK_NODE" "$OPENCHAMBER_COMMAND_HOOK_SCRIPT" codex ${phase}`
);

export const withCodexCommandHooks = (overrides: CodexConnectionOverrides, launch: CommandHookLaunch | null): CodexConnectionOverrides => {
  if (!launch) return overrides;
  const flags = PHASES.flatMap((phase) => [
    '-c',
    `hooks.${EVENTS[phase]}=[{matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(codexHookCommand(launch, phase))},timeout=${HOOK_TIMEOUT_SECONDS}}]}]`,
  ]);
  return { arguments: [...overrides.arguments, ...flags], environment: { ...overrides.environment, ...launch.env } };
};

export const trustCodexCommandHooks = async (request: JsonRpcRequest, launch: CommandHookLaunch): Promise<void> => {
  const ours = new Set(PHASES.map((phase) => codexHookCommand(launch, phase)));
  const listed = listedHooks.parse(await request('hooks/list', {}));
  const untrusted = listed.data.flatMap((entry) => entry.hooks)
    .filter((hook) => hook.source === 'sessionFlags' && hook.command !== undefined && ours.has(hook.command) && hook.trustStatus !== 'trusted');
  if (untrusted.length === 0) return;
  await request('config/value/write', {
    keyPath: 'hooks.state',
    value: Object.fromEntries(untrusted.map((hook) => [hook.key, { trusted_hash: hook.currentHash }])),
    mergeStrategy: 'upsert',
  });
};
