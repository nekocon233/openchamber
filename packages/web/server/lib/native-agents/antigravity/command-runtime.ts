import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { cliMissingError, NativeAgentError } from '../errors.js';
import { decodeNativeSessionId } from '../ids.js';
import { spawnCliProcess, signalCliProcess } from '../process.js';
import { parseAntigravityModels, type AgyCatalogModel } from './catalog.js';
import type { AgyCommand } from './command.js';
import { agyCommandOf, createAntigravityCommands, unsupportedAgyCommand, type AgySkillCommand } from './commands.js';
import { prepareAgyChecklist, prepareAgyCommandChanges } from './mcp-setup.js';
import { agyDiagnostic, agyProcessArgs, startAgyProcess } from './process.js';
import type { AgyProcessArgsOptions, StartAgyProcessOptions } from './process.js';
import type { AgyAcpOptions } from './acp.js';
import { acpSetup, initializationRequest, type AgyAcpSetup } from './acp-capabilities.js';
import { z } from 'zod';
import { createAntigravityQuota } from './quota.js';
import type { CreateAntigravityBackendOptions } from './backend-contract.js';

const MINIMUM_VERSION = [1, 1, 15] as const;

export const backendError = (message: string, code = 'NATIVE_ANTIGRAVITY_ERROR') => new NativeAgentError(message, { code, status: 502 });

const versionSupported = (version: string): boolean => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const actual = match.slice(1).map(Number);
  for (let index = 0; index < 3; index += 1) {
    const current = actual[index];
    const minimum = MINIMUM_VERSION[index];
    if (current === undefined || minimum === undefined) return false;
    if (current > minimum) return true;
    if (current < minimum) return false;
  }
  return true;
};

interface AntigravityCommandOptions extends Pick<CreateAntigravityBackendOptions, 'acpExecutable' | 'buildEnv' | 'resolveExecutable' | 'commandHooks'> {
  resolveCommand: NonNullable<CreateAntigravityBackendOptions['resolveCommand']>;
  resolveNodeExecutable: NonNullable<CreateAntigravityBackendOptions['resolveNodeExecutable']>;
  trace: AgyAcpOptions['trace'];
  now: () => number;
  setModelAliases: (aliases: Map<string, string>) => void;
}

export function createAntigravityCommandRuntime({
  acpExecutable, buildEnv: baseEnv, resolveExecutable: defaultExecutable, resolveCommand, resolveNodeExecutable,
  trace, now, setModelAliases, commandHooks,
}: AntigravityCommandOptions) {
  const resolveAcp = acpExecutable ? async (): Promise<string> => {
    if (!path.isAbsolute(acpExecutable)) throw backendError('OPENCHAMBER_AGY_ACP_EXECUTABLE requires an absolute path');
    return acpExecutable;
  } : null;
  const resolveExecutable = resolveAcp ?? defaultExecutable;
  const buildEnv = resolveAcp ? () => ({ ...baseEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }) : baseEnv;
  const checklistLaunch = async (directory: string): Promise<{ env: Record<string, string>; instructions: string }> => {
    const env = buildEnv();
    const command = await resolveNodeExecutable();
    if (!command) return { env, instructions: '' };
    const helper = process.env.OPENCHAMBER_AGY_CHECKLIST_MCP_PATH ?? fileURLToPath(new URL('./checklist-mcp.mjs', import.meta.url));
    await prepareAgyChecklist({ command, args: [helper] }, env, directory);
    return {
      env: { ...env, OPENCHAMBER_AGY_CHECKLIST: '1' },
      instructions: 'For multi-step work, maintain this conversation\'s checklist with the openchamber_checklist update_checklist tool. Send the complete list each time and keep stable ids. Update it as work progresses and verify a step before marking it completed. This checklist is separate from manage_task background commands.',
    };
  };

  let commandPromise: Promise<AgyCommand> | null = null;
  const advertisedCommands = new Map<string, { directory: string; commands: readonly AgySkillCommand[] }>();
  const rememberCommands = (nativeId: string, directory: string, commands: readonly AgySkillCommand[]): void => {
    advertisedCommands.delete(nativeId);
    advertisedCommands.set(nativeId, { directory, commands });
    const oldest = advertisedCommands.keys().next().value;
    if (advertisedCommands.size > 64 && oldest !== undefined) advertisedCommands.delete(oldest);
  };
  const requireCommand = (): Promise<AgyCommand> => {
    const resolve = resolveAcp ? async () => ({ executable: await resolveAcp(), argsPrefix: [] })
      : () => resolveCommand({ resolveExecutable, env: buildEnv() });
    commandPromise ??= resolve().catch((error) => {
      commandPromise = null;
      throw error;
    });
    return commandPromise;
  };

  const commandHookEnv = async (): Promise<Record<string, string>> => {
    const hooks = await commandHooks?.launch();
    if (!hooks) return {};
    try {
      await prepareAgyCommandChanges(hooks, baseEnv());
      return hooks.env;
    } catch {
      console.warn('[native-agents] Antigravity command hooks could not be registered');
      return {};
    }
  };

  const launch = async (
    { acp, env, ...options }: Omit<StartAgyProcessOptions, 'executable' | 'args' | 'acp'> & {
      acp?: Pick<AgyAcpOptions, 'askQuestion' | 'onTitle' | 'onIdleUpdate'>;
    },
    selection: AgyProcessArgsOptions,
  ) => {
    const command = await requireCommand();
    const args = resolveAcp
      ? ['acp', ...(selection.agent ? ['--dangerously-skip-permissions'] : [])]
      : agyProcessArgs(selection);
    return startAgyProcess({
      ...options,
      env: { ...env, ...await commandHookEnv() },
      executable: command.executable,
      args: [...command.argsPrefix, ...args],
      acp: resolveAcp ? {
        ...selection, ...acp, trace,
        async resolveMcpFormProxy() {
          const command = await resolveNodeExecutable();
          const helper = process.env.OPENCHAMBER_AGY_MCP_FORM_PROXY_PATH ?? fileURLToPath(new URL('./mcp-form-proxy.mjs', import.meta.url));
          return command ? { command, helper } : null;
        },
        onCommands: (nativeId, commands) => rememberCommands(nativeId, selection.cwd, commands),
      } : undefined,
    });
  };

  const probe = async (
    args: string[],
    { native = false, cwd = process.cwd(), timeoutMs = 10_000, input }: { native?: boolean; cwd?: string; timeoutMs?: number; input?: string } = {},
  ): Promise<string> => {
    const command = native
      ? { executable: await resolveExecutable(), argsPrefix: [] }
      : await requireCommand();
    const executable = command.executable;
    if (!executable) throw cliMissingError('agy');
    return new Promise<string>((resolve, reject) => {
      const child = spawnCliProcess(executable, [...command.argsPrefix, ...args], { cwd, env: buildEnv() });
      const { stdout: stdoutStream, stderr: stderrStream } = child;
      if (!stdoutStream || !stderrStream) {
        reject(backendError('Antigravity probe stdio pipes are unavailable'));
        return;
      }
      let stdout = '';
      let stderr = '';
      let outputExceeded = false;
      const deadline = setTimeout(() => {
        signalCliProcess(child, 'SIGKILL');
        reject(backendError(`Antigravity discovery timed out: ${args.join(' ')}`, 'NATIVE_ANTIGRAVITY_PROBE_TIMEOUT'));
      }, timeoutMs);
      deadline.unref?.();
      stdoutStream.on('data', (chunk: Buffer | string) => {
        if (outputExceeded) return;
        stdout += chunk.toString();
        if (stdout.length > 1024 * 1024) {
          outputExceeded = true;
          signalCliProcess(child, 'SIGKILL');
          reject(backendError('Antigravity discovery output exceeded its limit', 'NATIVE_ANTIGRAVITY_PROBE_OUTPUT'));
        }
      });
      stderrStream.on('data', (chunk: Buffer | string) => {
        stderr = (stderr + chunk.toString()).slice(-8192);
      });
      child.on('error', (error: Error) => {
        clearTimeout(deadline);
        reject(backendError(error.message));
      });
      child.on('close', (code) => {
        clearTimeout(deadline);
        if (code === 0) resolve(stdout);
        else {
          const diagnostic = stderr.trim() || `agy exited with code ${code}`;
          const unauthenticated = /auth|sign[ -]?in|log[ -]?in/i.test(diagnostic);
          reject(backendError(agyDiagnostic(diagnostic), unauthenticated ? 'NATIVE_ANTIGRAVITY_UNAUTHENTICATED' : 'NATIVE_ANTIGRAVITY_ERROR'));
        }
      });
      if (input !== undefined && child.stdin) {
        child.stdin.on('error', reject);
        child.stdin.end(input);
      }
    });
  };

  const skills = createAntigravityCommands({
    now,
    readSkills: (directory) => probe([
      '--settings', JSON.stringify({ model: '' }),
      '--disable-slash-commands=false', '--print', '/skills', '--print-timeout', '10s',
      '--add-dir', directory,
    ], { native: true, cwd: directory, timeoutMs: 25_000 }),
  });
  const commands = {
    list: async (directory: string, options?: { fresh?: boolean | undefined; sessionId?: string | undefined }) => {
      const decoded = options?.sessionId ? decodeNativeSessionId(options.sessionId) : null;
      const known = decoded?.backend === 'antigravity' ? advertisedCommands.get(decoded.conversationId) : undefined;
      const native = known && path.resolve(known.directory) === path.resolve(directory) ? known.commands : [];
      if (!native.length) return skills.list(directory, options);
      const discovered = await Promise.race([skills.list(directory, options).catch(() => null), delay(1000, null, { ref: false })]);
      const unique = new Map(discovered?.commands.map((command) => [command.name, command]));
      for (const command of native) unique.set(command.name, command);
      return discovered ? { commands: [...unique.values()] } : { commands: [...unique.values()], warnings: ['NATIVE_ANTIGRAVITY_SKILL_LIST_UNAVAILABLE'] };
    },
    prepareHeadless: skills.promptParts,
    resolveAcp: async (parts: Parameters<typeof skills.promptParts>[0], directory: string, native: readonly AgySkillCommand[]) => {
      const command = agyCommandOf(parts);
      if (!command || native.some(({ name }) => name === command)) return { parts, command };
      const resolved = await skills.promptParts(parts, directory, []);
      if (resolved === parts) throw unsupportedAgyCommand(command);
      return { parts: resolved, command: undefined };
    },
  };

  const quota = createAntigravityQuota({
    resolveExecutable,
    readUsage: () => probe([
      '--settings', JSON.stringify({ modelProvider: '', model: '' }),
      '--disable-slash-commands=false', '--print', '/usage', '--print-timeout', '10s',
    ], { native: true }),
  });

  let capabilitiesProbe: Promise<AgyAcpSetup> | undefined;
  const acpFeatures = (): Promise<AgyAcpSetup | null> => {
    if (!resolveAcp) return Promise.resolve(null);
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { ...initializationRequest, clientCapabilities: {} } }) + '\n';
    capabilitiesProbe ??= probe(['acp'], { input }).then((output) => {
      const envelope = z.object({ id: z.literal(1), result: acpSetup });
      for (const line of output.trim().split('\n')) {
        const response = envelope.safeParse(JSON.parse(line));
        if (response.success) return response.data.result;
      }
      throw backendError('Antigravity ACP handshake returned no capabilities');
    }).catch((error) => {
      capabilitiesProbe = undefined;
      throw error;
    });
    return capabilitiesProbe;
  };

  const readCatalog = async (): Promise<AgyCatalogModel[]> => {
    const version = (await probe(['--version'])).trim();
    if (!versionSupported(version)) {
      throw backendError(`Antigravity ${version || 'version'} is unsupported. Update agy to 1.1.15 or later.`, 'NATIVE_ANTIGRAVITY_VERSION');
    }
    const settings = JSON.stringify({ customModelsConfig: { customModels: {} } });
    const models = parseAntigravityModels(await probe(['--settings', settings, 'models'], { timeoutMs: 25_000 }));
    const features = await acpFeatures();
    if (features?.agentCapabilities?.promptCapabilities?.image) {
      for (const model of models) model.input.image = true;
    }
    setModelAliases(new Map(models.flatMap((model) => model.aliases.map((alias) => [alias.id, model.id]))));
    return models;
  };

  return { checklistLaunch, launch, commands, quota, readCatalog, acpFeatures };
}
