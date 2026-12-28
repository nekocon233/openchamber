import { setTimeout as delay } from 'node:timers/promises';
import { acpSetup, initializationRequest, isAgyAcp126OrLater, type AgyAcpImage, type AgyAcpSetup } from './acp-capabilities.js';
import type { AgySkillCommand } from './commands.js';
import { z } from 'zod';

import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import { isRecord } from '../../shared/guards.js';
import { isEnterpriseMode } from '../../enterprise-mode.js';
import { invalidRequestError, NativeAgentError } from '../errors.js';
import type { QuestionAskInput, QuestionOutcome } from '../questions.js';
import type { AgyInitFrame, AgyStreamFrame } from './protocol.js';
import { parseAgyAcpQuestions } from './acp-questions.js';
import { acpElicitationRequest, parseAgyAcpElicitation } from './acp-elicitation.js';
import { configuredAgyAcpMcpServers } from './acp-mcp.js';
import { startAgyMcpFormBridge, type AgyMcpFormProxy, type AgyMcpFormResult } from './mcp-form-bridge.js';
import { createAgyAcpTurn, sessionUpdateSchema } from './acp-turn.js';
import type { AgyAcpSessionUpdate, AgyAcpTrace, AgyExpectedPrompt } from './acp-turn.js';

const object = z.record(z.string(), z.json());
const requestId = z.number();
const rpcId = z.union([z.string(), requestId]);
const rpcMessage = z.object({
  jsonrpc: z.literal('2.0'),
  id: rpcId.nullable().optional(),
  method: z.string().optional(),
  params: object.optional(),
  result: z.json().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const opening = z.object({ sessionId: z.string().uuid().optional() });
const capabilities = z.object({
  sessionId: z.string(),
  update: z.unknown(),
});
const turnResult = z.object({ stopReason: z.string() });
const titleUpdate = z.object({ sessionUpdate: z.literal('session_info_update'), title: z.string().trim().min(1) });
const commandsUpdate = z.object({
  sessionUpdate: z.literal('available_commands_update'),
  availableCommands: z.array(z.object({
    name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_:-]*$/),
    description: z.string(),
    input: z.object({ hint: z.string() }).nullish(),
  })).max(512),
});
const selection = z.object({
  models: z.object({ availableModels: z.array(z.object({ modelId: z.string() })) }).optional(),
});

export interface AgyAcpOptions {
  cwd: string;
  conversationId?: string | null | undefined;
  model?: string | null | undefined;
  agent?: 'build' | 'plan' | null | undefined;
  effort?: string | null | undefined;
  fork?: boolean | undefined;
  trace: (nativeId: string) => AgyAcpTrace;
  askQuestion?: ((input: Pick<QuestionAskInput, 'questions' | 'form' | 'onReply' | 'signal'>) => Promise<QuestionOutcome>) | undefined;
  resolveMcpFormProxy?: (() => Promise<AgyMcpFormProxy | null>) | undefined;
  onTitle?: ((title: string) => void) | undefined;
  onCommands?: ((nativeId: string, commands: readonly AgySkillCommand[]) => void) | undefined;
  onIdleUpdate?: ((update: Exclude<AgyAcpSessionUpdate, { sessionUpdate: 'usage_update' }>) => void) | undefined;
}

interface AgyAcpTransport extends AgyAcpOptions {
  writeLine: (line: string) => Promise<void>;
  emit: (frame: AgyStreamFrame) => void;
  fail: (error: Error) => void;
}

interface ActiveTurn {
  projection: ReturnType<typeof createAgyAcpTurn>;
  questionCalls: Set<string>;
  forms: Map<string | number | symbol, AbortController>;
  stopping?: true;
}

type PromptResult = { reason: string; error?: string };
interface QueuedPrompt {
  afterIndex: number;
  expectedPrompt?: AgyExpectedPrompt | undefined;
  turn?: ActiveTurn;
  result?: PromptResult;
}
interface PendingReply {
  resolve: (value: JsonValue | undefined) => void;
  reject: (error: Error) => void;
  onPromptResult?: ((result: PromptResult) => Promise<void>) | undefined;
}

const withdrawForms = (active: ActiveTurn): void => {
  const forms = [...active.forms.values()];
  active.forms.clear();
  for (const controller of forms) controller.abort();
};

export const createAgyAcp = ({
  cwd, conversationId, model, agent, effort, fork, trace, askQuestion, resolveMcpFormProxy, onTitle, onCommands, onIdleUpdate, writeLine, emit, fail,
}: AgyAcpTransport) => {
  const pending = new Map<number, PendingReply>();
  let nextId = 0;
  let closed = false;
  let sessionId: string | null = null;
  let setup: AgyAcpSetup | null = null;
  let commands: readonly AgySkillCommand[] | null = null;
  let earlyCommands: { owner: string; commands: readonly AgySkillCommand[] } | null = null;
  let commandsReady: () => void = () => {};
  const firstCommands = new Promise<void>((resolve) => { commandsReady = resolve; });
  let timeline: AgyAcpTrace | null = null;
  let turn: ActiveTurn | null = null;
  let configuredMcp = false;
  let formBridge: Awaited<ReturnType<typeof startAgyMcpFormBridge>> = null;
  const queued: QueuedPrompt[] = [];
  const canSteer = (): boolean => !closed && sessionId !== null && timeline !== null
    && (!turn || !turn.stopping && turn.forms.size === 0)
    && isAgyAcp126OrLater(setup?.agentInfo?.version);
  const assertMcpPolicy = (): void => {
    if (!configuredMcp || !isEnterpriseMode()) return;
    const error = new NativeAgentError('Enterprise mode has disabled OpenChamber-managed Antigravity MCP servers', { status: 403, code: 'enterprise_mode' });
    fail(error);
    throw error;
  };

  const saveCommands = (nativeId: string, next: readonly AgySkillCommand[]): void => {
    commands = next;
    onCommands?.(nativeId, next);
    commandsReady();
  };

  const send = (message: JsonObject): Promise<void> => writeLine(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method: string, params: JsonObject, onPromptResult?: PendingReply['onPromptResult']) => {
    const id = ++nextId;
    const result = new Promise<JsonValue | undefined>((resolve, reject) => pending.set(id, { resolve, reject, onPromptResult }));
    void result.catch(() => undefined);
    const written = send({ id, method, params }).catch((error: Error) => {
      const entry = pending.get(id);
      pending.delete(id);
      entry?.reject(error);
      throw error;
    });
    return { written, result };
  };
  const call = async (method: string, params: JsonObject): Promise<JsonValue | undefined> => {
    const { written, result } = request(method, params);
    await written;
    return result;
  };

  const presentForm = async ({ active, key, form, builtIn, server, signal, respond }: {
    active: ActiveTurn;
    key: string | number | symbol;
    form: NonNullable<ReturnType<typeof parseAgyAcpQuestions> | ReturnType<typeof parseAgyAcpElicitation>>;
    builtIn: boolean;
    server?: string;
    signal?: AbortSignal;
    respond: (result: AgyMcpFormResult) => Promise<void> | void;
  }): Promise<void> => {
    if (!askQuestion || signal?.aborted) return;
    const controller = new AbortController();
    const formSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    active.forms.set(key, controller);
    const fields = 'form' in form ? form.form : undefined;
    try {
      await askQuestion({
        questions: 'questions' in form ? form.questions : [],
        form: fields && server ? { ...fields, title: [server, fields.title].filter(Boolean).join('\n\n') } : fields,
        signal: formSignal,
        onReply: async (outcome) => {
          if (!builtIn && outcome.status === 'replied' && isEnterpriseMode()) {
            throw new NativeAgentError('Enterprise mode has disabled Antigravity MCP forms', { status: 403, code: 'enterprise_mode' });
          }
          const content = outcome.status === 'replied' ? form.answer(outcome.answers) : null;
          if (outcome.status !== 'rejected' && !content) throw invalidRequestError('The Antigravity form answer does not match the requested fields');
          if (closed || turn !== active || active.forms.get(key) !== controller || formSignal.aborted) {
            throw new NativeAgentError('Antigravity is no longer waiting for this answer', { status: 409, code: 'NATIVE_QUESTION_NOT_FOUND' });
          }
          await respond(content ? { action: 'accept', content } : { action: 'decline' });
          active.forms.delete(key);
        },
      });
    } finally {
      if (active.forms.get(key) === controller) active.forms.delete(key);
    }
  };

  const showForm = (id: string | number, params: JsonObject | undefined): void => {
    const active = turn;
    if (active?.forms.has(id)) return;
    const request = acpElicitationRequest.safeParse(params);
    if (!askQuestion || !active || active.stopping || !request.success || request.data.sessionId !== sessionId) {
      void send({ id, error: { code: -32602, message: 'Unsupported Antigravity form' } }).catch(fail);
      return;
    }
    const { toolCallId, requestedSchema } = request.data;
    const builtIn = Boolean(toolCallId && active.questionCalls.has(toolCallId));
    const form = builtIn ? parseAgyAcpQuestions(requestedSchema.properties) : parseAgyAcpElicitation(request.data);
    if (!form || 'markedPlan' in form && form.markedPlan || (!builtIn && isEnterpriseMode())) {
      void send({ id, result: { action: 'decline' } }).catch(fail);
      return;
    }
    void presentForm({ active, key: id, form, builtIn, respond: (result) => send({ id, result }).catch(() => {
      const error = new Error('Antigravity could not receive the question answer');
      fail(error);
      throw error;
    }) }).catch(fail);
  };

  const receiveMcpForm = async (params: JsonObject, server: string, signal: AbortSignal): Promise<AgyMcpFormResult> => {
    const active = turn;
    if (closed || !sessionId || !active || active.stopping || isEnterpriseMode()) return { action: 'cancel' };
    const request = acpElicitationRequest.safeParse({ ...params, sessionId, mode: params.mode ?? 'form' });
    if (!request.success) return { action: 'decline' };
    const form = parseAgyAcpElicitation(request.data);
    if (!form) return { action: 'decline' };
    let result: AgyMcpFormResult = { action: 'cancel' };
    await presentForm({ active, key: Symbol(), form, builtIn: false, server, signal, respond: (answer) => { result = answer; } });
    return result;
  };

  const acknowledge = (id: string | number, method: string, params: JsonObject | undefined): void => {
    if (method === 'session/request_permission') {
      void send({ id, result: { outcome: { outcome: 'cancelled' } } }).catch(fail);
    } else if (method === 'elicitation/create') {
      showForm(id, params);
    } else {
      void send({ id, error: { code: -32601, message: 'Unsupported ACP client method' } }).catch(fail);
    }
  };

  const openTurn = (id: string, cursor: AgyAcpTrace, afterIndex?: number, expectedPrompt?: AgyExpectedPrompt): ActiveTurn => {
    const options: Parameters<typeof createAgyAcpTurn>[0] = { sessionId: id, trace: cursor, emit };
    if (afterIndex !== undefined) options.afterIndex = afterIndex;
    if (expectedPrompt !== undefined) options.expectedPrompt = expectedPrompt;
    return { projection: createAgyAcpTurn(options), questionCalls: new Set(), forms: new Map() };
  };

  const settle = async (active: ActiveTurn, { reason, error }: PromptResult): Promise<void> => {
    for (let attempt = 0; attempt < 5 && !closed && turn === active && active.projection.waitingForTextIndex(); attempt += 1) {
      await delay(40, undefined, { ref: false });
    }
    if (closed || turn !== active) return;
    const unanswered = active.forms.size > 0;
    turn = null;
    withdrawForms(active);
    if (unanswered && reason !== 'cancelled') active.projection.finish('error', error ?? 'Antigravity ended the turn while waiting for a question answer');
    else active.projection.finish(reason, error);
    const next = queued.shift();
    if (!next || !sessionId || !timeline) return;
    turn = openTurn(sessionId, timeline, Math.max(next.afterIndex, active.projection.nextTurnBoundary()), next.expectedPrompt);
    next.turn = turn;
    if (next.result) await settle(turn, next.result);
  };

  const sendPrompt = (id: string, text: string, images: readonly AgyAcpImage[], onPromptResult: NonNullable<PendingReply['onPromptResult']>) => {
    const prompt = images.length === 0 || text ? [{ type: 'text', text }, ...images] : [...images];
    return request('session/prompt', { sessionId: id, prompt }, onPromptResult).written;
  };

  return {
    async initialize(): Promise<AgyInitFrame> {
      setup = acpSetup.parse(await call('initialize', {
        ...initializationRequest,
        clientCapabilities: askQuestion ? { elicitation: { form: {} } } : {},
      }));
      const mcpServers = await configuredAgyAcpMcpServers({ cwd, conversationId: fork ? null : conversationId, setup });
      configuredMcp = mcpServers.length > 0;
      if (askQuestion && resolveMcpFormProxy && mcpServers.some((server) => 'command' in server)) {
        const proxy = await resolveMcpFormProxy();
        if (proxy) {
          const bridge = await startAgyMcpFormBridge({ servers: mcpServers, proxy, onForm: receiveMcpForm });
          if (closed) {
            bridge?.close();
            throw new Error('Antigravity closed while preparing MCP forms');
          }
          formBridge = bridge;
        }
      }
      assertMcpPolicy();
      const params: JsonObject = { cwd, mcpServers: formBridge?.servers ?? mcpServers };
      if (conversationId) params.sessionId = conversationId;
      if (fork && (!conversationId || !setup.agentCapabilities?.sessionCapabilities?.fork)) throw new Error('Antigravity ACP fork is unsupported');
      let opened: JsonValue | undefined;
      try {
        opened = await call(fork ? 'session/fork' : conversationId ? 'session/resume' : 'session/new', params);
      } catch (failure) {
        if (!configuredMcp) throw failure;
        throw new Error('Antigravity could not open the session with its configured MCP servers');
      }
      const id = opening.parse(opened).sessionId ?? (fork ? null : conversationId);
      if (!id || (fork ? id === conversationId : conversationId && id !== conversationId)) throw new Error('Antigravity returned an unexpected conversation');
      sessionId = id;
      if (earlyCommands?.owner === id) saveCommands(id, earlyCommands.commands);
      earlyCommands = null;
      timeline = trace(id);
      if (model) {
        const config = selection.parse(opened);
        const desired = effort ? `${model}-${effort}` : model;
        if (config.models?.availableModels.some(({ modelId }) => modelId === desired)) {
          await call('session/set_model', { sessionId: id, modelId: desired });
        } else {
          await call('session/set_config_option', { sessionId: id, configId: 'model', value: model });
          if (effort) await call('session/set_config_option', { sessionId: id, configId: 'thought_level', value: effort });
        }
      }
      if (agent) await call('session/set_mode', { sessionId: id, modeId: agent === 'plan' ? 'plan' : 'accept-edits' });
      return { event: 'init', conversation_id: id, init: { cwd, model: model ?? null } };
    },
    receive(line: string): void | Promise<void> {
      if (closed) return;
      const message = rpcMessage.parse(JSON.parse(line));
      if (message.method !== undefined) {
        if (message.id !== undefined && message.id !== null) {
          acknowledge(message.id, message.method, message.params);
          return;
        }
        if (message.method !== 'session/update') return;
        const { sessionId: owner, update } = capabilities.parse(message.params);
        if (isRecord(update) && update.sessionUpdate === 'available_commands_update') {
          const parsed = commandsUpdate.safeParse(update);
          if (!parsed.success) return;
          const next = parsed.data.availableCommands.map(({ name, description, input }) => ({ name, description, argumentHint: input?.hint ?? '' }));
          if (owner === sessionId) saveCommands(owner, next);
          else if (sessionId === null) earlyCommands = { owner, commands: next };
          return;
        }
        if (owner !== sessionId) return;
        if (onTitle && isRecord(update) && update.sessionUpdate === 'session_info_update') {
          const title = titleUpdate.safeParse(update);
          if (title.success) {
            onTitle(title.data.title);
            return;
          }
        }
        const supported = sessionUpdateSchema.safeParse(update);
        if (!supported.success) return;
        if (!turn) {
          if (supported.data.sessionUpdate !== 'usage_update') onIdleUpdate?.(supported.data);
          return;
        }
        if (supported.data.sessionUpdate === 'tool_call' && supported.data.name === 'ask_question') {
          turn.questionCalls.add(supported.data.toolCallId);
        }
        turn.projection.update(supported.data);
        return;
      }
      const id = requestId.safeParse(message.id);
      if (!id.success) return;
      const entry = pending.get(id.data);
      if (!entry) return;
      pending.delete(id.data);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
      if (entry.onPromptResult) {
        return entry.onPromptResult(message.error
          ? { reason: 'error', error: message.error.message }
          : { reason: turnResult.parse(message.result).stopReason });
      }
    },
    preparePrompt(expectedPrompt?: AgyExpectedPrompt): void {
      assertMcpPolicy();
      if (closed || !sessionId || !timeline || turn) throw new Error('Antigravity is not ready to accept a prompt');
      turn = openTurn(sessionId, timeline, undefined, expectedPrompt);
    },
    supportsImages: () => setup?.agentCapabilities?.promptCapabilities?.image === true,
    supportsSteering: canSteer,
    async commands(): Promise<readonly AgySkillCommand[]> {
      if (commands === null) await Promise.race([firstCommands, delay(500, undefined, { ref: false })]);
      return commands ?? [];
    },
    prompt(text: string, images: readonly AgyAcpImage[] = []): Promise<void> {
      if (closed || !sessionId || !turn) return Promise.reject(new Error('Antigravity is not ready to accept a prompt'));
      const active = turn;
      return sendPrompt(sessionId, text, images, (result) => settle(active, result));
    },
    steer(text: string, images: readonly AgyAcpImage[] = [], expectedPrompt?: AgyExpectedPrompt): Promise<void> {
      assertMcpPolicy();
      if (!sessionId || !timeline || !canSteer()) return Promise.reject(new Error('Antigravity is not ready to accept steering'));
      if (!turn) {
        const active = openTurn(sessionId, timeline, undefined, expectedPrompt);
        turn = active;
        return sendPrompt(sessionId, text, images, (result) => settle(active, result));
      }
      const next: QueuedPrompt = { afterIndex: timeline.lastIndex(), expectedPrompt };
      queued.push(next);
      return sendPrompt(sessionId, text, images, async (result) => {
        next.result = result;
        if (next.turn) await settle(next.turn, result);
      });
    },
    cancel(): void {
      if (closed || !sessionId || !turn) return;
      turn.stopping = true;
      withdrawForms(turn);
      void send({ method: 'session/cancel', params: { sessionId } }).catch(() => undefined);
    },
    close(error: Error): void {
      closed = true;
      formBridge?.close();
      formBridge = null;
      queued.length = 0;
      commandsReady();
      if (turn) withdrawForms(turn);
      turn = null;
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
      timeline?.close();
      timeline = null;
    },
  };
};
