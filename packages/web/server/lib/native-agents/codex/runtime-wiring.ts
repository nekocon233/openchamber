import { createCodexAppServer } from './app-server.js';
import { createCodexCatalog } from './catalog.js';
import { createCodexCommands } from './commands.js';
import { createCodexConnections } from './connections.js';
import { createCodexLiveThreads } from './live.js';
import { createCodexUtility } from './utility.js';
import { newNativeClientUserMessageId, NATIVE_PROVIDER_CODEX } from '../ids.js';
import type { NativeCommandHooks } from '../command-hooks.js';
import type { NativeRegistry } from '../registry.js';
import type { NativeReverts } from '../revert.js';
import type { createCodexPlanDecisions } from './plan-decisions.js';
import type { CodexTurnDetails } from './history-details.js';
import type { CodexLiveThreadsOptions } from './live-contracts.js';

type CreateCodexRuntimeWiringOptions = {
  dataDir: string;
  resolveExecutable: (name: 'codex') => Promise<string | null>;
  buildChildEnv: () => Record<string, string>;
  clientVersion: string;
  readGlobalInstructions: () => Promise<string | null>;
  readSettings: () => Promise<{ codexBackgroundWakeupEnabled?: boolean | undefined }>;
  commandHooks: NativeCommandHooks;
  planDecisions: ReturnType<typeof createCodexPlanDecisions>;
  registry: Pick<NativeRegistry, 'getSession' | 'recordSend' | 'isDelegatedSession'>;
  reverts: Pick<NativeReverts, 'pending'>;
  publisher: CodexLiveThreadsOptions['publisher'];
  questions: CodexLiveThreadsOptions['questions'];
  toolConfiguration: NonNullable<CodexLiveThreadsOptions['toolConfiguration']>;
  readTurnDetails: (sessionId: string, turnId: string) => Promise<CodexTurnDetails | null>;
  onTurnFinished: NonNullable<CodexLiveThreadsOptions['onTurnFinished']>;
  onIdle: NonNullable<CodexLiveThreadsOptions['onIdle']>;
  onSessionClosed: NonNullable<CodexLiveThreadsOptions['onSessionClosed']>;
  runConversationWake: (sessionId: string, work: () => Promise<void>) => Promise<void>;
  errorMessage: (cause: unknown) => string;
  now: () => number;
};

export const createCodexRuntimeWiring = ({
  dataDir,
  resolveExecutable,
  buildChildEnv,
  clientVersion,
  readGlobalInstructions,
  readSettings,
  commandHooks,
  planDecisions,
  registry,
  reverts,
  publisher,
  questions,
  toolConfiguration,
  readTurnDetails,
  onTurnFinished,
  onIdle,
  onSessionClosed,
  runConversationWake,
  errorMessage,
  now,
}: CreateCodexRuntimeWiringOptions) => {
  let codexLive: ReturnType<typeof createCodexLiveThreads> | null = null;
  const codexConnections = createCodexConnections({ dataDir });
  const codexCatalog = createCodexCatalog({ request: (method, params) => appServer.request(method, params), buildEnv: buildChildEnv });
  const codexCommands = createCodexCommands({ request: (method, params) => appServer.request(method, params) });
  const codexUtility = createCodexUtility({ request: (method, params) => appServer.request(method, params), catalog: codexCatalog, connections: codexConnections });
  const appServer = createCodexAppServer({
    resolveExecutable: () => resolveExecutable('codex'),
    buildEnv: buildChildEnv,
    buildConnectionOverrides: () => codexConnections.launch(),
    commandHooks: () => commandHooks.launch(),
    onNotification: (method, params) => {
      if (!codexUtility.handleNotification(method, params)) codexLive?.handleNotification(method, params);
    },
    onServerRequest: (method, params) => {
      if (codexUtility.ownsRequest(params)) return Promise.reject(new Error('Tools are unavailable for utility generation'));
      if (!codexLive) return Promise.reject(new Error('Codex live runtime is not ready'));
      return codexLive.handleServerRequest(method, params);
    },
    onExit: (error) => {
      planDecisions.clear();
      codexUtility.handleExit(error);
      codexLive?.handleExit(errorMessage(error));
    },
    clientVersion,
  });
  const codexLiveInstance = createCodexLiveThreads({
    toolConfiguration,
    request: (method, params) => appServer.request(method, params),
    readGlobalInstructions,
    readTurnDetails,
    publisher,
    questions,
    onTurnFinished,
    onIdle,
    onPlanReady: (plan) => (registry.isDelegatedSession(plan.sessionId) ? undefined : planDecisions.propose(plan)),
    onSessionClosed,
    readBackgroundWakeupEnabled: async () => (await readSettings()).codexBackgroundWakeupEnabled === true,
    onBackgroundWake: async ({ sessionId, directory, prompt: text, config, send, generationCurrent }) => {
      await runConversationWake(sessionId, async () => {
        if (!generationCurrent() || await reverts.pending(sessionId) || (await registry.getSession(sessionId))?.archivedAt !== undefined) return;
        if (!generationCurrent()) return;
        const messageId = newNativeClientUserMessageId(sessionId);
        if (!await codexLiveInstance.promptWakeup({ sessionId, directory, messageId, input: [{ type: 'text', text }], config, send })) return;
        await registry.recordSend(sessionId, { ...send, messageId, providerID: NATIVE_PROVIDER_CODEX, sentAt: now() });
      });
    },
    commandChanges: commandHooks.changes,
    now,
  });
  codexLive = codexLiveInstance;
  return { codexConnections, codexCatalog, codexCommands, codexUtility, appServer, codexLiveInstance };
};
