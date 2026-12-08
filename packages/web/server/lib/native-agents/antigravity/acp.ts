import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import { isRecord } from '../../shared/guards.js';
import { invalidRequestError, NativeAgentError } from '../errors.js';
import type { QuestionAskInput, QuestionOutcome } from '../questions.js';
import type { AgyInitFrame, AgyStreamFrame } from './protocol.js';
import { acpQuestionRequest, parseAgyAcpQuestions } from './acp-questions.js';
import { createAgyAcpTurn, sessionUpdateSchema } from './acp-turn.js';
import type { AgyAcpTrace } from './acp-turn.js';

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
const setup = z.object({ protocolVersion: z.literal(1) });
const capabilities = z.object({
  sessionId: z.string(),
  update: z.unknown(),
});
const turnResult = z.object({ stopReason: z.string() });
const titleUpdate = z.object({ sessionUpdate: z.literal('session_info_update'), title: z.string().trim().min(1) });
const selection = z.object({
  models: z.object({ availableModels: z.array(z.object({ modelId: z.string() })) }).optional(),
});

export interface AgyAcpOptions {
  cwd: string;
  conversationId?: string | null | undefined;
  model?: string | null | undefined;
  agent?: 'build' | 'plan' | null | undefined;
  effort?: string | null | undefined;
  trace: (nativeId: string) => AgyAcpTrace;
  askQuestion?: ((input: Pick<QuestionAskInput, 'questions' | 'onReply' | 'signal'>) => Promise<QuestionOutcome>) | undefined;
  onTitle?: ((title: string) => void) | undefined;
}

interface AgyAcpTransport extends AgyAcpOptions {
  writeLine: (line: string) => Promise<void>;
  emit: (frame: AgyStreamFrame) => void;
  fail: (error: Error) => void;
}

interface ActiveTurn {
  projection: ReturnType<typeof createAgyAcpTurn>;
  questionCalls: Set<string>;
  forms: Map<string | number, AbortController>;
  stopping?: true;
}

const withdrawForms = (active: ActiveTurn): void => {
  const forms = [...active.forms.values()];
  active.forms.clear();
  for (const controller of forms) controller.abort();
};

export const createAgyAcp = ({
  cwd, conversationId, model, agent, effort, trace, askQuestion, onTitle, writeLine, emit, fail,
}: AgyAcpTransport) => {
  const pending = new Map<number, { resolve: (value: JsonValue | undefined) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let closed = false;
  let sessionId: string | null = null;
  let timeline: AgyAcpTrace | null = null;
  let turn: ActiveTurn | null = null;

  const send = (message: JsonObject): Promise<void> => writeLine(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method: string, params: JsonObject) => {
    const id = ++nextId;
    const result = new Promise<JsonValue | undefined>((resolve, reject) => pending.set(id, { resolve, reject }));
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

  const showForm = (id: string | number, params: JsonObject | undefined): void => {
    const active = turn;
    if (active?.forms.has(id)) return;
    const request = acpQuestionRequest.safeParse(params);
    if (!askQuestion || !active || active.stopping || !request.success || request.data.sessionId !== sessionId
      || !active.questionCalls.delete(request.data.toolCallId)) {
      void send({ id, error: { code: -32602, message: 'Unsupported Antigravity form' } }).catch(fail);
      return;
    }
    const form = parseAgyAcpQuestions(request.data.requestedSchema.properties);
    if (!form || form.markedPlan) {
      void send({ id, result: { action: 'decline' } }).catch(fail);
      return;
    }
    const controller = new AbortController();
    active.forms.set(id, controller);
    void askQuestion({
      questions: form.questions,
      signal: controller.signal,
      onReply: async (outcome) => {
        const content = outcome.status === 'replied' ? form.answer(outcome.answers) : null;
        if (outcome.status !== 'rejected' && !content) throw invalidRequestError('Answer each Antigravity question with a valid selection');
        if (closed || turn !== active || active.forms.get(id) !== controller) {
          throw new NativeAgentError('Antigravity is no longer waiting for this answer', { status: 409, code: 'NATIVE_QUESTION_NOT_FOUND' });
        }
        active.forms.delete(id);
        try {
          await send({ id, result: content ? { action: 'accept', content } : { action: 'decline' } });
        } catch (error) {
          controller.abort();
          fail(new Error('Antigravity could not receive the question answer'));
          throw error;
        }
      },
    }).catch(fail);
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

  return {
    async initialize(): Promise<AgyInitFrame> {
      setup.parse(await call('initialize', {
        protocolVersion: 1,
        clientCapabilities: askQuestion ? { elicitation: { form: {} } } : {},
        clientInfo: { name: 'OpenChamber', version: '1' },
      }));
      const params: JsonObject = { cwd, mcpServers: [] };
      if (conversationId) params.sessionId = conversationId;
      const opened = await call(conversationId ? 'session/resume' : 'session/new', params);
      const id = opening.parse(opened).sessionId ?? conversationId;
      if (!id || (conversationId && id !== conversationId)) throw new Error('Antigravity restored a different conversation');
      sessionId = id;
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
    receive(line: string): void {
      if (closed) return;
      const message = rpcMessage.parse(JSON.parse(line));
      if (message.method !== undefined) {
        if (message.id !== undefined && message.id !== null) {
          acknowledge(message.id, message.method, message.params);
          return;
        }
        if (message.method !== 'session/update') return;
        const { sessionId: owner, update } = capabilities.parse(message.params);
        if (owner !== sessionId) return;
        if (onTitle && isRecord(update) && update.sessionUpdate === 'session_info_update') {
          const title = titleUpdate.safeParse(update);
          if (title.success) {
            onTitle(title.data.title);
            return;
          }
        }
        if (!turn) return;
        const supported = sessionUpdateSchema.safeParse(update);
        if (!supported.success) return;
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
    },
    preparePrompt(): void {
      if (closed || !sessionId || !timeline || turn) throw new Error('Antigravity is not ready to accept a prompt');
      turn = { projection: createAgyAcpTurn({ sessionId, trace: timeline, emit }), questionCalls: new Set(), forms: new Map() };
    },
    prompt(text: string): Promise<void> {
      if (closed || !sessionId || !turn) return Promise.reject(new Error('Antigravity is not ready to accept a prompt'));
      const active = turn;
      const { written, result } = request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      const settle = async (reason: string, message?: string): Promise<void> => {
        for (let attempt = 0; attempt < 5 && !closed && turn === active && active.projection.waitingForTextIndex(); attempt += 1) {
          await delay(40, undefined, { ref: false });
        }
        if (closed || turn !== active) return;
        const unanswered = active.forms.size > 0;
        turn = null;
        withdrawForms(active);
        if (unanswered && reason !== 'cancelled') {
          active.projection.finish('error', message ?? 'Antigravity ended the turn while waiting for a question answer');
        } else {
          active.projection.finish(reason, message);
        }
      };
      void result.then((value) => settle(turnResult.parse(value).stopReason), (error: Error) => (
        settle('error', error.message)
      )).catch(fail);
      return written;
    },
    cancel(): void {
      if (closed || !sessionId || !turn) return;
      turn.stopping = true;
      withdrawForms(turn);
      void send({ method: 'session/cancel', params: { sessionId } }).catch(() => undefined);
    },
    close(error: Error): void {
      closed = true;
      if (turn) withdrawForms(turn);
      turn = null;
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
      timeline?.close();
      timeline = null;
    },
  };
};
