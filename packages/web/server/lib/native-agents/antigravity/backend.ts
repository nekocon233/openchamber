import { backendError, createAntigravityCommandRuntime } from './command-runtime.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { prepareAgyDelegation } from './mcp-setup.js';

import {
  decodeNativeSessionId,
  newNativeClientUserMessageId,
  NATIVE_PROVIDER_ANTIGRAVITY,
} from '../ids.js';
import {
  invalidRequestError,
  NativeAgentError,
  sessionBusyError,
  sessionNotFoundError,
} from '../errors.js';
import {
  antigravityPromptFingerprint,
  antigravityPromptText,
  withInstructions,
} from '../prompt-parts.js';
import { unknownError } from '../records.js';
import type { NativeSessionRecord, NativeTextPart } from '../records.js';
import type { RegistrySendRecordInput } from '../registry.js';
import { agyCommandOf } from './commands.js';
import { createAgySessionOpener } from './session-opening.js';
import type { AgyProcessHandle } from './process.js';
import { buildAgyExpectedPrompt } from './acp-turn.js';
import { resolveAgyCommand } from './command.js';
import { agyInstructions, canReuseAntigravitySend, planAntigravityPrompt } from './prompt.js';
import { literalChangeRequestHeaders } from './change-request-context.js';
import { createAntigravityLiveProjection } from './projector.js';
import type { AgyLiveProjection } from './projector.js';
import { createAntigravityStore } from './store.js';
import type { AgyHistoryResult } from './store.js';
import { createAntigravitySubagents } from './subagents.js';
import { agyPermissionError } from './protocol.js';
import type { AgyResult, AgyStreamFrame, AgyTranscriptStep } from './protocol.js';
import { agyMissingFileDetails } from './tools.js';
import { captureAntigravityMeasurements } from './measurements.js';
import { antigravityChecklistSnapshot } from './checklist.js';
import { createAntigravityBackground } from './background.js';
import { agyTaskReceipt } from './tasks.js';
import { prepareAgyContextSettings } from './context-settings.js';
import type {
  AgyTurnFinishedSummary,
  CreateAntigravityBackendOptions,
  AntigravityBackend,
  AgySessionState,
  AgyTurnState,
} from './backend-contract.js';

const IDLE_CLOSE_MS = 5 * 60_000;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const sameDirectory = (left: string, right: string): boolean => path.resolve(left) === path.resolve(right);

export const createAntigravityBackend = ({
  toolConfiguration = () => null,
  resolveExecutable,
  acpExecutable = process.env.OPENCHAMBER_AGY_ACP_EXECUTABLE?.trim(),
  resolveNodeExecutable = async () => null,
  resolveCommand = resolveAgyCommand,
  buildEnv,
  registry,
  publisher,
  readGlobalInstructions,
  decorateSession,
  questions,
  onAcpTitle = () => false,
  onInteraction = async () => undefined,
  onTurnFinished = () => undefined,
  now = Date.now,
  home = null,
  startupTimeoutMs = 30_000,
  prepareContextSettings = prepareAgyContextSettings,
  commandHooks = null,
}: CreateAntigravityBackendOptions): AntigravityBackend => {
  const store = createAntigravityStore({ registry, home, now, commandChanges: commandHooks?.changes });
  const sessions = new Map<string, AgySessionState>();
  const admissions = new Map<string, Promise<void>>();
  const admit = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const run = (admissions.get(id) ?? Promise.resolve()).then(work);
    const gate = run.then(() => undefined, () => undefined);
    admissions.set(id, gate);
    void gate.then(() => { if (admissions.get(id) === gate) admissions.delete(id); });
    return run;
  };
  const subagents = createAntigravitySubagents({
    publisher, now,
    commandChanges: commandHooks?.changes,
    loadHistory: store.loadHistory,
    readReasoning: store.completedGenerations,
  readActivity: store.readChildActivity,
  });

  const refreshReasoning = (session: AgySessionState, projection: AgyLiveProjection): void => {
    try { projection.restoreGenerations(store.completedGenerations(session.nativeId)); }
    catch { return; }
  };

  let modelAliases: Map<string, string> | null = null;

  const { checklistLaunch, launch, commands, quota, readCatalog, acpFeatures } = createAntigravityCommandRuntime({
    acpExecutable, buildEnv, resolveExecutable, resolveNodeExecutable, resolveCommand, now, commandHooks,
    trace: store.acpTrace,
    setModelAliases: (aliases) => { modelAliases = aliases; },
  });

  const eventFailure = (cause: unknown): void => console.warn(
    '[native-agents] Antigravity event handling failed:',
    cause instanceof Error ? cause.message : String(cause),
  );

  const enqueue = (session: AgySessionState, process: AgyProcessHandle, work: () => Promise<void>): Promise<void> => {
    const invoke = async (): Promise<void> => {
      const turn = session.turn?.process === process ? session.turn : null;
      try {
        await work();
      } catch (error) {
        if (!turn || session.turn !== turn) {
          eventFailure(error);
          return;
        }
        void process.stop('interrupt');
        try {
          await finishTurn(session, {
            outcome: session.abortRequested ? 'aborted' : 'error',
            error: error instanceof Error ? error.message : String(error),
          });
        } catch (failure) {
          eventFailure(failure);
        }
      }
    };
    const run = session.queue.then(invoke, invoke);
    session.queue = run;
    return run;
  };

  const publishTurnSession = async (session: AgySessionState): Promise<void> => {
    if (store.hasTranscript(session.nativeId)) await registry.confirmSession(session.id);
    const fresh = await store.getSession(session.id, session.nativeId, session.directory).catch(() => null);
    const record: NativeSessionRecord = fresh ?? {
      ...session.record,
      time: { ...session.record.time, updated: now() },
    };
    session.record = record;
    publisher.session(session.directory, await decorateSession(record), { created: false });
  };

  const background = createAntigravityBackground({
    store, publisher, enqueue, onTurnFinished, onSessionUpdated: publishTurnSession, now, idleCloseMs: IDLE_CLOSE_MS,
  });
  const { clearIdleTimer, scheduleIdleClose, settleIdle } = background;

  const activateTurn = (session: AgySessionState, turn: AgyTurnState): void => {
    session.turn = turn;
    subagents.beginTurn(session.id, turn.process, turn.send.sentAt);
    publisher.records(session.directory, session.id, turn.projection.records());
  };

  const finishTurn = async (
    session: AgySessionState,
    {
      outcome,
      response = '',
      error = '',
      responseStep = null,
    }: {
      outcome: 'success' | 'error' | 'aborted';
      response?: string | undefined;
      error?: string | undefined;
      responseStep?: AgyTranscriptStep | null | undefined;
    },
  ): Promise<void> => {
    const turn = session.turn;
    if (!turn) return;
    if (turn.completion) return turn.completion;
    turn.stopWatchingResponses?.();
    if (turn.send.antigravity?.manualCompaction) void turn.process?.stop('close');
    turn.completion = (async () => {
      turn.projection.finish({ outcome, response, error, responseStep, time: now() });
      let completionSaved = false;
      try {
        await registry.recordSend(session.id, {
          ...turn.send,
          antigravity: {
            ...turn.send.antigravity,
            completion: { outcome, time: now() },
            measurements: captureAntigravityMeasurements(turn.projection.records(), turn.send.messageId),
          },
        });
        completionSaved = true;
      } catch (failure) {
        eventFailure(failure);
      }
      let history: AgyHistoryResult | null = null;
      try {
        history = await store.loadHistory(session.id, session.nativeId, session.directory);
        if (history) turn.projection.restoreMissingHistory(history.records);
        background.publishChecklist(session, history, now());
      } catch {
        history = null;
      }
      const reply = turn.projection.finalReply();
      try {
        const summaryPart = reply?.parts.findLast((part): part is NativeTextPart => (
          part.type === 'text' && !part.synthetic && !part.metadata?.nativeSubagentMessage
        ));
        const summary: AgyTurnFinishedSummary = {
          summary: summaryPart?.text ?? '',
          status: outcome === 'success' ? 'completed' : 'interrupted',
        };
        if (reply?.info.id !== undefined) summary.id = reply.info.id;
        await onTurnFinished(session.id, session.directory, summary);
      } catch (failure) {
        eventFailure(failure);
      }
      if (turn.process) subagents.release(session.id, turn.process);
      session.lastProjection = turn.projection;
      const next = session.queuedTurns?.shift();
      if (next) activateTurn(session, next);
      else {
        session.turn = null;
        session.abortRequested = false;
      }
      const backgroundState = turn.process && session.process === turn.process && !turn.send.antigravity?.manualCompaction
        ? background.afterTurn(session, turn.process, { send: turn.send, history, nextTurnQueued: Boolean(next) })
        : null;
      if (backgroundState === null) {
        const tasks = await store.taskSnapshot(session.id, session.nativeId, session.directory).catch(() => null);
        if (tasks) publisher.tasks(session.directory, session.id, tasks);
      }
      try {
        if (!next && backgroundState !== 'waking' && outcome === 'success' && completionSaved && history?.interactionProposal) {
          try {
            await onInteraction(history.interactionProposal);
          } catch (failure) {
            publisher.error(session.directory, session.id, unknownError(failure instanceof Error ? failure.message : String(failure)));
          }
        }
        if (!session.turn && backgroundState !== 'waking') {
          publisher.status(session.directory, session.id, 'idle', reply ? { messageID: reply.info.id, turnOutcome: outcome } : undefined);
        }
        if (outcome === 'error') publisher.error(session.directory, session.id, unknownError(error));
        await publishTurnSession(session);
      } finally {
        settleIdle(session);
        scheduleIdleClose(session);
      }
    })();
    return turn.completion;
  };

  const handleResult = async (session: AgySessionState, process: AgyProcessHandle, result: AgyResult): Promise<void> => {
    const turn = session.turn;
    if (!turn || turn.process !== process || result.conversation_id !== session.nativeId) return;
    const interrupted = result.status === 'CANCELED'
      || result.status === 'INTERRUPTED'
      || result.error === 'interrupted'
      || session.abortRequested;
    let outcome: 'success' | 'aborted' | 'error' = interrupted ? 'aborted' : result.status === 'SUCCESS' ? 'success' : 'error';
    let responseStep: AgyTranscriptStep | null = null;
    try {
      responseStep = store.finalResponse(session.nativeId, turn.projection.userStepIndex(), {
        allowTruncatedContent: result.status === 'SUCCESS',
      });
    } catch {
      responseStep = null;
    }
    const recoverableError = /stream was interrupted/i.test(result.error ?? '')
      || /^Your previous response was cut off because it exceeded the output token limit\r?\nPlease continue from where you left off, keeping your response shorter(?:\r?\nRetries remaining: \d+)?$/.test(result.error ?? '');
    if (outcome === 'error' && result.status === 'ERROR' && recoverableError && responseStep) outcome = 'success';
    let error = result.error || (outcome === 'aborted' ? 'aborted' : 'Antigravity turn failed');
    if (outcome === 'success' && !responseStep && result.response.trim() === '' && result.denied_actions.length > 0) {
      const denial = {
        actions: [...new Set(result.denied_actions.map((action) => action.action.slice(0, 256)))].slice(0, 32),
        time: now(),
      };
      outcome = 'error';
      error = agyPermissionError(denial.actions);
      try {
        await registry.recordSend(session.id, { ...turn.send, antigravity: { ...turn.send.antigravity, denial } });
      } catch (failure) {
        eventFailure(failure);
        error += ' Permission-denial details could not be saved.';
      }
    }
    if (session.turn !== turn) return;
    if (result.status !== 'SUCCESS' && session.process) void session.process.stop('close');
    await finishTurn(session, {
      outcome,
      response: responseStep && !responseStep.truncated_fields.includes('content')
        ? (responseStep.content ?? '')
        : result.response,
      responseStep,
      error,
    });
  };

  const handleExit = async (session: AgySessionState, process: AgyProcessHandle, error: Error | null): Promise<void> => {
    const abortRequested = session.abortRequested;
    subagents.release(session.id, process);
    subagents.forget(session.id, process);
    if (session.process === process) clearIdleTimer(session);
    while (session.turn?.process === process) {
      await finishTurn(session, {
        outcome: abortRequested ? 'aborted' : 'error',
        error: abortRequested ? 'aborted' : error?.message ?? 'Antigravity process exited',
      });
    }
    await background.onProcessExit(session, process, error, abortRequested);
    if (session.process === process) {
      session.process = null;
      session.firstPrompt = true;
    }
    if (!session.turn && !background.isWaking(session.id)) session.abortRequested = false;
  };

  const handleFrame = async (session: AgySessionState, process: AgyProcessHandle, frame: AgyStreamFrame): Promise<void> => {
    if (frame.event === 'init') return;
    if (session.process !== process) return;
    if (await subagents.handle(session, process, frame)) return;
    if (frame.event === 'result') {
      await handleResult(session, process, frame.result);
      return;
    }
    const turn = session.turn;
    const step = frame.step_update;
    if (!turn || turn.process !== process || step.conversation_id !== session.nativeId) return;
    const tool = await turn.projection.applyStep(step, now(), async (stepIndex) => {
      await registry.bindAntigravityMessage(session.id, turn.send.messageId, stepIndex, turn.send);
      if (session.turn !== turn || turn.completion || session.abortRequested) return;
      turn.stopWatchingResponses ??= store.watchTurnResponses(session.nativeId, stepIndex, (entries) => {
        if (session.turn === turn && !session.abortRequested) turn.projection.restoreSavedResponses(entries, now());
      });
    });
    const settledTool = tool && (step.state === 'DONE' || step.state === 'ERROR' || step.state === 'INVALID');
    if (step.step_type === 'tool' && agyTaskReceipt(session.nativeId, step.step_index, step.tool_info?.output ?? '')) {
      background.onToolReceipt(session, process);
    }
    if (step.step_type === 'agent_response' && step.state === 'DONE') {
      refreshReasoning(session, turn.projection);
      turn.reasoningAfterTool = true;
    } else if (settledTool && agyMissingFileDetails(tool)) {
      refreshReasoning(session, turn.projection);
      turn.reasoningAfterTool = agyMissingFileDetails(turn.projection.toolPart(tool.id));
    } else if (settledTool && turn.reasoningAfterTool) {
      turn.reasoningAfterTool = false;
      refreshReasoning(session, turn.projection);
    }
  };

  const ensureSession = async (
    sessionId: string,
    directory: string,
    model: string,
    agent: 'build' | 'plan',
    effort: string | null,
    manualCompaction: boolean,
  ): Promise<AgySessionState> => {
    let session = sessions.get(sessionId);
    if (!session) {
      const decoded = decodeNativeSessionId(sessionId);
      if (!decoded || decoded.backend !== 'antigravity') throw sessionNotFoundError(sessionId);
      const record = await store.getSession(sessionId, decoded.conversationId, directory);
      if (!record) throw sessionNotFoundError(sessionId);
      if (record.parentID) throw invalidRequestError('Antigravity subagent sessions are read-only');
      session = {
        id: sessionId,
        nativeId: decoded.conversationId,
        directory: record.directory,
        record,
        model: null,
        agent: null,
        effort: null,
        process: null,
        firstPrompt: true,
        turn: null,
        lastProjection: null,
        abortRequested: false,
        idleWaiters: new Set(),
        idleTimer: null,
        queue: Promise.resolve(),
      };
      sessions.set(sessionId, session);
    }
    const activeSession = session;
    if (!sameDirectory(activeSession.directory, directory)) {
      throw invalidRequestError('Antigravity session directory does not match the request');
    }
    if (activeSession.turn || background.isWaking(activeSession.id)) throw sessionBusyError();
    if (activeSession.process && !activeSession.process.acceptsInput()) {
      const previous = activeSession.process;
      await previous.exited;
      if (activeSession.process === previous) activeSession.process = null;
      activeSession.firstPrompt = true;
    }
    const tools = toolConfiguration(sessionId);
    const toolKey = tools?.key ?? '';
    const context = acpExecutable ? null : await prepareContextSettings({ home, modelId: model });
    let adopted = false;
    try {
      if (activeSession.process && (manualCompaction || activeSession.manualCompactionProcess || activeSession.model !== model || activeSession.agent !== agent || activeSession.effort !== effort
        || (activeSession.toolKey ?? '') !== toolKey
        || !isDeepStrictEqual(activeSession.contextSettings ?? null, context?.data ?? null))) {
        background.assertSettingsMutable(activeSession.id, 'Wait for active Antigravity background tasks before changing session settings');
        const previous = activeSession.process;
        await previous.stop('close');
        if (activeSession.process === previous) activeSession.process = null;
        activeSession.firstPrompt = true;
      }
      if (!activeSession.process) {
        const checklist = await checklistLaunch(activeSession.directory);
        if (tools) await prepareAgyDelegation(tools, buildEnv());
        const globalInstructions = agyInstructions(await readGlobalInstructions(), Boolean(questions && acpExecutable && !tools?.child && !manualCompaction), checklist.instructions, tools?.child);
        const agyProcess = await launch({
          cwd: activeSession.directory,
          env: { ...checklist.env, ...tools?.env, OPENCHAMBER_DELEGATION_CHILD: tools?.child ? '1' : '0' },
          startupTimeoutMs,
          acp: {
            askQuestion: questions && !tools?.child && !manualCompaction
              ? (input) => questions.ask({ ...input, directory: activeSession.directory, sessionID: activeSession.id })
              : undefined,
            onTitle: (title) => {
              const storeTitle = async () => {
                if (activeSession.process !== agyProcess || await onAcpTitle(activeSession.id, title)) return;
                if ((await registry.getSession(activeSession.id))?.title || activeSession.record.title === title) return;
                activeSession.record = { ...activeSession.record, title };
                publisher.session(activeSession.directory, await decorateSession(activeSession.record), { created: false });
              };
              void enqueue(activeSession, agyProcess, () => storeTitle().catch(eventFailure));
            },
            onIdleUpdate: (update) => {
              background.onIdleUpdate(activeSession, agyProcess, update);
            },
          },
          onFrame: (frame) => {
            void enqueue(activeSession, agyProcess, () => handleFrame(activeSession, agyProcess, frame));
          },
          onExit: (error) => {
            background.markExiting(activeSession, agyProcess);
            void enqueue(activeSession, agyProcess, async () => {
              if (context) await context.cleanup().catch(eventFailure);
              await handleExit(activeSession, agyProcess, error);
            });
          },
        }, {
          cwd: activeSession.directory, model, conversationId: activeSession.nativeId, agent, effort,
          settingsFile: context?.file ?? null, allowSlashCommands: manualCompaction,
        });
        adopted = true;
        activeSession.process = agyProcess;
        activeSession.manualCompactionProcess = manualCompaction;
        activeSession.toolKey = toolKey;
        activeSession.contextSettings = context?.data ?? null;
        activeSession.globalInstructions = globalInstructions;
        background.attach(activeSession, agyProcess);
        try {
          const init = await agyProcess.ready;
          if (init.conversation_id !== activeSession.nativeId) {
            throw backendError('Antigravity restored a different conversation', 'NATIVE_ANTIGRAVITY_INVALID_RESUME');
          }
          activeSession.model = model;
          activeSession.agent = agent;
          activeSession.effort = effort;
          activeSession.firstPrompt = true;
        } catch (error) {
          if (activeSession.process === agyProcess) activeSession.process = null;
          await agyProcess.stop('interrupt');
          throw error;
        }
      }
      clearIdleTimer(activeSession);
      return activeSession;
    } finally {
      if (context && !adopted) await context.cleanup().catch(eventFailure);
    }
  };

  const openSession = createAgySessionOpener({
    registry, launch, checklistLaunch, readGlobalInstructions, startupTimeoutMs, now,
    observe: (session) => {
      sessions.set(session.id, session);
      if (session.process) background.attach(session, session.process);
      scheduleIdleClose(session);
    },
    frame: (session, process, value) => { void enqueue(session, process, () => handleFrame(session, process, value)); },
    exit: (session, process, error) => {
      background.markExiting(session, process);
      void enqueue(session, process, () => handleExit(session, process, error));
    },
  });
  const supportsFork = async (): Promise<boolean> => Boolean((await acpFeatures())?.agentCapabilities?.sessionCapabilities?.fork);
  const getSession = (sessionId: string, directory?: string): Promise<NativeSessionRecord | null> | null => {
    const decoded = decodeNativeSessionId(sessionId);
    return decoded?.backend === 'antigravity' ? store.getSession(sessionId, decoded.conversationId, directory) : null;
  };

  return {
    store,
    commands: commands.list,
    commandParts: (parts, directory) => acpExecutable ? Promise.resolve(parts) : commands.prepareHeadless(parts, directory),
    quota,
    catalog: readCatalog,

    listRootSessions(directory) {
      return store.listRootSessions(directory);
    },

    getSession,

    readAcpTitle: (sessionId) => acpExecutable ? store.readTitle(sessionId) : null,

    sessionExists(sessionId, directory) {
      const decoded = decodeNativeSessionId(sessionId);
      if (!decoded || decoded.backend !== 'antigravity') return false;
      return store.sessionExists(sessionId, decoded.conversationId, directory);
    },

    async sessionTasks(sessionId, directory) {
      const decoded = decodeNativeSessionId(sessionId);
      if (decoded?.backend !== 'antigravity') throw sessionNotFoundError(sessionId);
      const live = background.sessionTasks(sessionId, directory);
      if (live) return live;
      const snapshot = await store.taskSnapshot(sessionId, decoded.conversationId, directory);
      if (!snapshot) throw sessionNotFoundError(sessionId);
      return snapshot;
    },

    async checklist(sessionId, directory) {
      const decoded = decodeNativeSessionId(sessionId);
      if (decoded?.backend !== 'antigravity') throw sessionNotFoundError(sessionId);
      const history = await store.loadHistory(sessionId, decoded.conversationId, directory);
      if (!history) throw sessionNotFoundError(sessionId);
      const session = sessions.get(sessionId);
      const live = session?.turn?.projection ?? session?.lastProjection;
      return antigravityChecklistSnapshot({
        sessionId,
        records: [...history.records, ...(live?.records() ?? [])],
        complete: history.metadataComplete !== false,
        observedAt: now(),
      });
    },

    taskOutput(sessionId, directory, taskId, generation) {
      const decoded = decodeNativeSessionId(sessionId);
      if (decoded?.backend !== 'antigravity') throw sessionNotFoundError(sessionId);
      const resolved = background.outputGeneration(sessionId, decoded.conversationId, generation);
      return store.taskOutput(sessionId, decoded.conversationId, directory, taskId, resolved);
    },

    async loadHistory(sessionId, directory) {
      const decoded = decodeNativeSessionId(sessionId);
      if (!decoded || decoded.backend !== 'antigravity') return null;
      const history = await store.loadHistory(sessionId, decoded.conversationId, directory);
      const session = sessions.get(sessionId);
      if (history) {
        if (session?.turn) refreshReasoning(session, session.turn.projection);
        else subagents.refreshReasoning(sessionId);
      }
      if (history && !session?.turn) {
        session?.lastProjection?.restoreMissingHistory(history.records);
        if (history.interactionProposal) await onInteraction(history.interactionProposal);
      }
      const children = new Map((history?.childSessions ?? []).map((child) => [child.id, child]));
      for (const child of subagents.childrenOf(sessionId)) children.set(child.id, child);
      return history
        ? { ...history, childSessions: [...children.values()] }
        : subagents.session(sessionId)
          ? { records: [], childSessions: [...children.values()] }
          : null;
    },

    createSession: openSession,
    supportsFork,
    async fork(sessionId, directory) {
      return admit(sessionId, async () => {
        const source = decodeNativeSessionId(sessionId);
        if (source?.backend !== 'antigravity') throw sessionNotFoundError(sessionId);
        const record = await store.getSession(sessionId, source.conversationId, directory);
        if (!record || record.parentID) throw sessionNotFoundError(sessionId);
        if (sessions.get(sessionId)?.turn || background.isWaking(sessionId)) throw sessionBusyError();
        background.assertSettingsMutable(sessionId, 'Wait for active Antigravity background tasks before forking the session');
        if (!await supportsFork()) throw new NativeAgentError('Antigravity native fork is unavailable', { status: 409, code: 'NATIVE_ANTIGRAVITY_UNSUPPORTED' });
        await sessions.get(sessionId)?.process?.stop('close');
        const forkFrom = await store.forkSource(sessionId, source.conversationId, record.directory);
        const fork = await openSession({ directory: record.directory, forkFrom });
        return await getSession(fork.id, record.directory) ?? fork;
      });
    },

    async prompt(sessionId, request, signal = null) {
      if (subagents.session(sessionId)) throw invalidRequestError('Antigravity subagent sessions are read-only');
      let cleanupImages: (() => Promise<void>) | undefined;
      let attempted = false;
      await admit(sessionId, async () => {
        signal?.throwIfAborted();
        if (request.agent !== 'build' && request.agent !== 'plan') {
          throw invalidRequestError('Antigravity supports build and plan agents only');
        }
        const effort = request.variant ?? null;
        if (effort !== null && !EFFORTS.has(effort)) throw invalidRequestError('Unsupported Antigravity reasoning effort');
        const prompt = planAntigravityPrompt(request.parts);
        const fingerprintOf = (text: string): string => createHash('sha256').update(JSON.stringify([
          request.model.providerID, request.model.modelID, request.agent, effort, text,
        ])).digest('hex');
        const requestFingerprint = fingerprintOf(prompt.fingerprintText);
        const typedCommand = acpExecutable && !request.manualCompaction ? agyCommandOf(request.parts) : undefined;
        const previousSend = (await registry.sendRecords(sessionId)).get(request.messageID);
        if (previousSend) {
          const decoded = decodeNativeSessionId(sessionId);
          const owner = sessions.get(sessionId)?.directory ?? (await registry.getSession(sessionId))?.directory
            ?? (decoded?.backend === 'antigravity' ? (await store.getSession(sessionId, decoded.conversationId, request.directory))?.directory : undefined);
          if (!owner || !sameDirectory(owner, request.directory)) throw sessionNotFoundError(sessionId);
          const receipt = previousSend.antigravity;
          const legacy = typedCommand && receipt?.requestFingerprint && receipt.requestFingerprint !== requestFingerprint
            ? await commands.prepareHeadless(request.parts, request.directory, []) : request.parts;
          if (canReuseAntigravitySend(receipt, legacy === request.parts ? requestFingerprint : fingerprintOf(planAntigravityPrompt(legacy).fingerprintText))) return;
        }
        let launchModel = request.model.modelID;
        if (effort && /-(low|medium|high|xhigh|max)$/.test(launchModel)) {
          if (!modelAliases) await readCatalog();
          launchModel = modelAliases?.get(launchModel) ?? launchModel;
          signal?.throwIfAborted();
        }
        let session: AgySessionState;
        try {
          const active = sessions.get(sessionId);
          if (active?.turn && request.steer && !request.manualCompaction) {
            if (!sameDirectory(active.directory, request.directory)) throw invalidRequestError('Antigravity session directory does not match the request');
            if (active.model !== launchModel || active.agent !== request.agent || active.effort !== effort
              || active.manualCompactionProcess || active.abortRequested || !active.process?.supportsSteering()) throw sessionBusyError();
            session = active;
          } else session = await ensureSession(sessionId, request.directory, launchModel, request.agent, effort, request.manualCompaction === true);
        } catch (error) {
          if (error instanceof NativeAgentError) throw error;
          throw backendError(error instanceof Error ? error.message : String(error));
        }
        signal?.throwIfAborted();
        const resolved = typedCommand ? await commands.resolveAcp(request.parts, request.directory, await session.process?.commands() ?? []) : null;
        const parts = resolved?.parts ?? request.parts;
        const prepared = await (parts === request.parts ? prompt : planAntigravityPrompt(parts)).materialize(session.process?.supportsImages());
        cleanupImages = prepared.cleanup;
        const userText = acpExecutable && request.agent === 'build' && !request.manualCompaction && !resolved?.command && /^\s*\//.test(prepared.text)
          ? `${antigravityPromptText(withInstructions([], 'Read the following slash-prefixed message as text.'))}\n\n${prepared.text}`
          : prepared.text;
        const nativeText = !request.manualCompaction && session.firstPrompt && session.globalInstructions
          ? `${userText}\n\n${antigravityPromptText(withInstructions([], session.globalInstructions))}`
          : userText;
        const send: RegistrySendRecordInput = {
          messageId: request.messageID,
          providerID: NATIVE_PROVIDER_ANTIGRAVITY,
          modelID: request.model.modelID,
          agent: request.agent,
          sentAt: now(),
          antigravity: { fingerprint: antigravityPromptFingerprint(nativeText), requestFingerprint, inputDelivery: 'reserved' },
        };
        if (acpExecutable && send.antigravity) send.antigravity.acp = true;
        if (request.manualCompaction && send.antigravity) send.antigravity.manualCompaction = true;
        const literalHeaders = literalChangeRequestHeaders(request.parts);
        if (literalHeaders !== undefined && send.antigravity) send.antigravity.literalChangeRequestHeaders = literalHeaders;
        if (request.variant !== undefined) send.variant = request.variant;
        const projection = createAntigravityLiveProjection({
          sessionId,
          nativeId: session.nativeId,
          directory: session.directory,
          publisher,
          commandChanges: commandHooks?.changes,
          request: { ...request, parts, sentAt: send.sentAt },
        });
        const currentProcess = session.process;
        const turn = { projection, send, process: currentProcess, completion: null };
        try {
          if (!currentProcess?.acceptsInput()) throw backendError('Antigravity exited before accepting the prompt');
          await registry.recordSend(sessionId, send);
          signal?.throwIfAborted();
          if (session.process !== currentProcess || !currentProcess.acceptsInput()) throw sessionBusyError();
          let written: Promise<void>;
          const allowTextMismatch = Boolean(request.manualCompaction || resolved?.command || prepared.images?.length);
          const expectedPrompt = buildAgyExpectedPrompt({ nativeText, agent: request.agent, sentAt: send.sentAt, allowTextMismatch });
          if (session.turn) {
            if (!request.steer || session.abortRequested || !currentProcess.steer || !currentProcess.supportsSteering()) throw sessionBusyError();
            written = currentProcess.steer(nativeText, prepared.images, expectedPrompt);
            (session.queuedTurns ??= []).push(turn);
          } else {
            currentProcess.preparePrompt?.(expectedPrompt);
            activateTurn(session, turn);
            publisher.status(session.directory, sessionId, 'busy');
            written = currentProcess.write(nativeText, prepared.images);
          }
          attempted = true;
          await written;
          session.firstPrompt = false;
        } catch (error) {
          if (!attempted && send.antigravity) send.antigravity.inputDelivery = 'not-written';
          if (session.turn === turn) await finishTurn(session, { outcome: 'error', error: error instanceof Error ? error.message : String(error) });
          else if (attempted) void currentProcess?.stop('interrupt');
          else await registry.recordSend(sessionId, send).catch(eventFailure);
          if (attempted) {
            throw new NativeAgentError(
              'Antigravity prompt delivery could not be confirmed. Check this conversation before sending again.',
              { code: 'NATIVE_PROMPT_OUTCOME_UNKNOWN', status: 502 },
            );
          }
          throw error;
        }
        try {
          if (send.antigravity) send.antigravity.inputDelivery = 'written';
          await registry.recordSend(sessionId, send);
        } catch {
          throw new NativeAgentError('Antigravity accepted the prompt but its receipt could not be saved.', {
            code: 'NATIVE_PROMPT_OUTCOME_UNKNOWN', status: 502,
          });
        }
      }).finally(async () => {
        if (!attempted) await cleanupImages?.().catch(eventFailure);
        const session = sessions.get(sessionId);
        if (session && !session.turn) scheduleIdleClose(session);
      });
    },

    async compact(sessionId, request) {
      if (request.instructions !== undefined) throw invalidRequestError('Antigravity compacts without instructions');
      return this.prompt(sessionId, {
        ...request, messageID: newNativeClientUserMessageId(sessionId), manualCompaction: true,
        parts: [{ type: 'text', text: '/compact' }],
      });
    },

    async abort(sessionId) {
      if (subagents.session(sessionId)) throw invalidRequestError('Antigravity subagents cannot be stopped independently');
      const session = sessions.get(sessionId);
      if (!session) return false;
      const turn = session.turn;
      const held = !turn && background.holdsProcess(sessionId);
      if (!turn && !held) return false;
      session.abortRequested = true;
      const activeProcess = session.process;
      if (activeProcess) await activeProcess.stop('interrupt');
      await session.queue;
      if (turn && session.turn === turn) await finishTurn(session, { outcome: 'aborted', error: 'aborted' });
      return true;
    },
    async whenIdle(sessionId) {
      const session = sessions.get(sessionId);
      if (!session || (!session.turn && !background.isWaking(sessionId))) return;
      await new Promise<void>((resolve) => session.idleWaiters.add(resolve));
    },
    isBusy: (sessionId) => Boolean(sessions.get(sessionId)?.turn || background.isWaking(sessionId)),
    async closeSession(sessionId) {
      const session = sessions.get(sessionId);
      if (!session) return;
      if (session.turn || background.isWaking(sessionId) || admissions.has(sessionId)) throw sessionBusyError();
      clearIdleTimer(session);
      const activeProcess = session.process;
      if (activeProcess) await activeProcess.stop('close');
      await session.queue;
      if (session.process === activeProcess) session.process = null;
    },
    liveRecords(sessionId) {
      const session = sessions.get(sessionId);
      return session?.turn?.projection.records() ?? background.liveRecords(sessionId) ?? session?.lastProjection?.records() ?? subagents.records(sessionId);
    },
    childSession: (sessionId) => subagents.session(sessionId),
    busySessionIds: (directory) => [...sessions.values()]
      .filter((session) => (session.turn || background.isWaking(session.id)) && sameDirectory(session.directory, directory))
      .map((session) => session.id)
      .concat(subagents.busyIds(directory)),
    backgroundTaskSnapshot: () => background.snapshot(),

    async shutdown() {
      const running = [...sessions.values()];
      await Promise.all(running.map(async (session) => {
        if (session.turn || background.isWaking(session.id)) session.abortRequested = true;
        if (session.process) await session.process.stop(session.turn || background.isWaking(session.id) ? 'interrupt' : 'close');
        await session.queue;
        if (session.turn) await finishTurn(session, { outcome: 'aborted', error: 'aborted' });
      }));
      background.clear();
      sessions.clear();
      subagents.clear();
    },
  };
};

export type {
  AgyToolConfiguration,
  AgyBackendRegistry,
  AgyBackendPublisher,
  AgyTurnFinishedSummary,
  AgyBackendPromptRequest,
  CreateAntigravityBackendOptions,
  AntigravityBackend,
} from './backend-contract.js';
