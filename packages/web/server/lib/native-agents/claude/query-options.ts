import type { CanUseTool, HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import type { NativeCommandChanges } from '../command-changes.js';
import { claudeEffortSchema } from './connections.js';
import type { ClaudeLiveConfig, PreparedClaudeConnection } from './connections.js';
import type { ClaudeLiveRewind, ClaudeToolConfiguration } from './live.js';

const bashHookInput = z.object({
  cwd: z.string(),
  tool_input: z.object({ command: z.string(), run_in_background: z.boolean().optional() }).passthrough(),
}).passthrough();

const claudeCommandHooks = (changes: NativeCommandChanges, sessionId: string): NonNullable<Options['hooks']> => {
  const open: HookCallback = async (input, toolUseId) => {
    const parsed = bashHookInput.safeParse(input);
    if (parsed.success && toolUseId) {
      await changes.before(sessionId, toolUseId, {
        command: parsed.data.tool_input.command,
        cwd: parsed.data.cwd,
        background: parsed.data.tool_input.run_in_background === true,
        sessionWorktree: false,
      }).catch(() => undefined);
    }
    return {};
  };
  const close: HookCallback = async (_input, toolUseId) => {
    if (toolUseId) await changes.after(toolUseId).catch(() => undefined);
    return {};
  };
  return {
    PreToolUse: [{ matcher: 'Bash', hooks: [open] }],
    PostToolUse: [{ matcher: 'Bash', hooks: [close] }],
    PostToolUseFailure: [{ matcher: 'Bash', hooks: [close] }],
  };
};

export interface ClaudeQueryOptionsInput {
  sessionId: string;
  sessionUuid: string;
  directory: string;
  executable: string;
  instructions: string | null;
  config: ClaudeLiveConfig;
  connection: PreparedClaudeConnection;
  tools: ClaudeToolConfiguration | null | undefined;
  resume: boolean;
  rewind: ClaudeLiveRewind | null;
  abortController: AbortController;
  canUseTool: CanUseTool;
  stderr: (data: string) => void;
  commandChanges: NativeCommandChanges | null | undefined;
}

export const claudeQueryOptions = ({
  sessionId,
  sessionUuid,
  directory,
  executable,
  instructions,
  config,
  connection,
  tools,
  resume,
  rewind,
  abortController,
  canUseTool,
  stderr,
  commandChanges,
}: ClaudeQueryOptionsInput): Options => {
  const env = tools && !tools.child
    ? { ...connection.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', MCP_TOOL_TIMEOUT: '3600000' }
    : { ...connection.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' };
  const options: Options = {
    cwd: directory,
    pathToClaudeCodeExecutable: executable,
    env,
    systemPrompt: instructions === null
      ? { type: 'preset', preset: 'claude_code' }
      : { type: 'preset', preset: 'claude_code', append: instructions },
    permissionMode: config.permissionMode,
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    forwardSubagentText: true,
    abortController,
    canUseTool,
    stderr,
    settings: connection.settings ?? { env: { ENABLE_TOOL_SEARCH: 'false' } },
  };
  if (commandChanges) options.hooks = claudeCommandHooks(commandChanges, sessionId);
  if (tools) {
    options.disallowedTools = ['Agent', 'Task'];
    if (tools.child) options.disallowedTools.push('ExitPlanMode');
    else {
      options.mcpServers = { openchamber_subagents: { command: tools.command, args: tools.args, env: tools.env } };
    }
  }
  if (config.model !== null) options.model = config.model;
  const parsedEffort = config.effort !== null ? claudeEffortSchema.safeParse(config.effort) : null;
  if (parsedEffort?.success) options.effort = parsedEffort.data;
  if (resume) options.resume = sessionUuid;
  else options.sessionId = sessionUuid;
  if (rewind !== null) options.resumeSessionAt = rewind.resumeAt;
  return options;
};
