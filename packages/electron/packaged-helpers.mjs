import path from 'node:path';

const HELPER_FILES = {
  OPENCHAMBER_NATIVE_MEMORY_HOOK_PATH: 'native-memory-hook.mjs',
  OPENCHAMBER_NATIVE_MEMORY_CLI_PATH: 'native-memory-cli.mjs',
  OPENCHAMBER_DSH_WORKER_PATH: 'deepseek-maintenance-worker.mjs',
  OPENCHAMBER_DSH_PLUGIN_PATH: 'deepseek-maintenance-plugin.mjs',
  OPENCHAMBER_DELEGATION_MCP_PATH: 'native-delegation-mcp.mjs',
  OPENCHAMBER_COMMAND_HOOK_PATH: 'native-command-hook.mjs',
  OPENCHAMBER_AGY_CHECKLIST_MCP_PATH: 'native-agy-checklist-mcp.mjs',
  OPENCHAMBER_AGY_MCP_FORM_PROXY_PATH: 'native-agy-mcp-form-proxy.mjs',
};

export const packagedHelperEnv = (resourcesPath) => Object.fromEntries(
  Object.entries(HELPER_FILES).map(([name, file]) => [name, resourcesPath ? path.join(resourcesPath, file) : undefined]),
);
