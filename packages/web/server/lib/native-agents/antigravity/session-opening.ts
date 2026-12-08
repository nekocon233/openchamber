import { encodeAntigravitySessionId } from '../ids.js';
import { NativeAgentError } from '../errors.js';
import { unconfirmedSessionRecord, type NativeSessionRecord } from '../records.js';
import type { RegistrySessionInput } from '../registry.js';
import { agyInstructions } from './prompt.js';
import type { AgyBackendRegistry, AgySessionState, CreateAntigravityBackendOptions } from './backend-contract.js';
import type { createAntigravityCommandRuntime } from './command-runtime.js';
import type { AgyProcessHandle } from './process.js';
import type { AgyStreamFrame } from './protocol.js';
import type { AgyForkSource } from './fork-history.js';

type CommandRuntime = ReturnType<typeof createAntigravityCommandRuntime>;

interface AgySessionOpeningOptions {
  registry: AgyBackendRegistry;
  launch: CommandRuntime['launch'];
  checklistLaunch: CommandRuntime['checklistLaunch'];
  readGlobalInstructions: CreateAntigravityBackendOptions['readGlobalInstructions'];
  startupTimeoutMs: number;
  now: () => number;
  observe: (session: AgySessionState) => void;
  frame: (session: AgySessionState, process: AgyProcessHandle, value: AgyStreamFrame) => void;
  exit: (session: AgySessionState, process: AgyProcessHandle, error: Error | null) => void;
}

export const createAgySessionOpener = ({
  registry, launch, checklistLaunch, readGlobalInstructions, startupTimeoutMs, now, observe, frame, exit,
}: AgySessionOpeningOptions) => async ({
  directory, title, forkFrom,
}: { directory: string; title?: string | undefined; forkFrom?: AgyForkSource | undefined }): Promise<NativeSessionRecord> => {
  const checklist = await checklistLaunch(directory);
  const globalInstructions = agyInstructions(await readGlobalInstructions(), false, checklist.instructions);
  let active: AgySessionState | null = null;
  const process = await launch({
    cwd: directory, env: checklist.env, startupTimeoutMs,
    onFrame: (value) => { if (active) frame(active, process, value); },
    onExit: (error) => { if (active) exit(active, process, error); },
  }, { cwd: directory, agent: null, conversationId: forkFrom?.nativeId ?? null, fork: Boolean(forkFrom) });
  try {
    const init = await process.ready;
    const nativeId = init.conversation_id;
    const sessionId = encodeAntigravitySessionId(nativeId);
    const entry: RegistrySessionInput = { backend: 'antigravity', nativeId, directory, origin: 'openchamber', createdAt: now() };
    if (title !== undefined) entry.title = title;
    if (forkFrom) entry.antigravityFork = forkFrom;
    await registry.registerSession(sessionId, entry);
    const record = unconfirmedSessionRecord({ sessionId, ...entry });
    active = {
      id: sessionId, nativeId, directory, record, model: null, agent: null, effort: null, process,
      firstPrompt: true, globalInstructions, turn: null, lastProjection: null, abortRequested: false,
      idleWaiters: new Set(), idleTimer: null, queue: Promise.resolve(),
    };
    observe(active);
    return record;
  } catch (error) {
    await process.stop('interrupt');
    if (forkFrom && !(error instanceof NativeAgentError)) {
      throw new NativeAgentError(error instanceof Error ? error.message : 'Antigravity could not fork the session', {
        status: 502, code: 'NATIVE_ANTIGRAVITY_FORK_FAILED',
      });
    }
    throw error;
  }
};
