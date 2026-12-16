import type { CanUseTool, Options } from '@anthropic-ai/claude-agent-sdk';

import { claudeCommandHooks } from './command-changes.js';
import type { ClaudeCommandChanges } from './command-changes.js';
import { claudeEffortSchema } from './connections.js';
import type { ClaudeLiveConfig, PreparedClaudeConnection } from './connections.js';
import type { ClaudeLiveRewind, ClaudeToolConfiguration } from './live.js';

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
  commandChanges: ClaudeCommandChanges | null | undefined;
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
