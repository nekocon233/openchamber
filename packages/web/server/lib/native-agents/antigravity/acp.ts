import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import type { JsonObject, JsonValue } from '../../shared/json-values.js';
import type { AgyInitFrame, AgyStreamFrame } from './protocol.js';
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
}

interface AgyAcpTransport extends AgyAcpOptions {
  writeLine: (line: string) => Promise<void>;
  emit: (frame: AgyStreamFrame) => void;
  fail: (error: Error) => void;
}

export const createAgyAcp = ({
  cwd, conversationId, model, agent, effort, trace, writeLine, emit, fail,
}: AgyAcpTransport) => {
  const pending = new Map<number, { resolve: (value: JsonValue | undefined) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let closed = false;
  let sessionId: string | null = null;
  let timeline: AgyAcpTrace | null = null;
  let turn: ReturnType<typeof createAgyAcpTurn> | null = null;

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

  const acknowledge = (id: string | number, method: string): void => {
    if (method === 'session/request_permission') {
      void send({ id, result: { outcome: { outcome: 'cancelled' } } }).catch(fail);
    } else if (method === 'elicitation/create') {
      void send({ id, result: { action: 'decline' } }).catch(fail);
    } else {
      void send({ id, error: { code: -32601, message: 'Unsupported ACP client method' } }).catch(fail);
    }
  };

  return {
    async initialize(): Promise<AgyInitFrame> {
      setup.parse(await call('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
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
          acknowledge(message.id, message.method);
          return;
        }
        if (message.method !== 'session/update' || !turn) return;
        const { sessionId: owner, update } = capabilities.parse(message.params);
        if (owner !== sessionId) return;
        const supported = sessionUpdateSchema.safeParse(update);
        if (supported.success) turn.update(supported.data);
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
      turn = createAgyAcpTurn({ sessionId, trace: timeline, emit });
    },
    prompt(text: string): Promise<void> {
      if (closed || !sessionId || !turn) return Promise.reject(new Error('Antigravity is not ready to accept a prompt'));
      const active = turn;
      const { written, result } = request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      const settle = async (reason: string, message?: string): Promise<void> => {
        for (let attempt = 0; attempt < 5 && !closed && turn === active && active.waitingForTextIndex(); attempt += 1) {
          await delay(40, undefined, { ref: false });
        }
        if (closed || turn !== active) return;
        turn = null;
        active.finish(reason, message);
      };
      void result.then((value) => settle(turnResult.parse(value).stopReason), (error: Error) => (
        settle('error', error.message)
      )).catch(fail);
      return written;
    },
    cancel(): void {
      if (closed || !sessionId || !turn) return;
      void send({ method: 'session/cancel', params: { sessionId } }).catch(() => undefined);
    },
    close(error: Error): void {
      closed = true;
      turn = null;
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
      timeline?.close();
      timeline = null;
    },
  };
};
