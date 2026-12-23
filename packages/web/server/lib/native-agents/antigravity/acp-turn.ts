import { z } from 'zod';

import { decodeAgyToolArguments, isAgyFailedPlanner } from './protocol.js';
import { agyInteractionTruncated } from './interaction-signals.js';
import { agyTaskReceipt } from './tasks.js';
import type { AgyResult, AgyStepUpdate, AgyStreamFrame, AgyTranscriptStep, AgyTranscriptToolCall } from './protocol.js';

export interface AgyAcpTrace {
  lastIndex: () => number;
  firstIndex: (type: 'user' | 'planner' | 'error', after: number) => number | null;
  savedAfter: (after: number) => AgyTranscriptStep[];
  finalResponse: (userStepIndex: number) => AgyTranscriptStep | null;
  close: () => void;
}

const argumentsSchema = z.record(z.string(), z.json());
export const sessionUpdateSchema = z.discriminatedUnion('sessionUpdate', [
  z.object({ sessionUpdate: z.enum(['agent_message_chunk', 'agent_thought_chunk']), content: z.object({ type: z.literal('text'), text: z.string().min(1) }), messageId: z.string().optional() }),
  z.object({ sessionUpdate: z.enum(['tool_call', 'tool_call_update']), toolCallId: z.string().min(1), name: z.string().optional() }),
  z.object({ sessionUpdate: z.literal('usage_update') }),
]);
export type AgyAcpSessionUpdate = z.infer<typeof sessionUpdateSchema>;

type PendingUpdate =
  | { kind: 'text' | 'thought'; text: string }
  | { kind: 'tool'; id: string; name?: string | undefined }
  | { kind: 'usage' };

const executorFailure = /^\s*⚠\uFE0F?\s+agent executor error:\s*([\s\S]+?)\s*$/;

const settled = (entry: AgyTranscriptStep): boolean => (
  entry.status === 'DONE' || entry.status === 'ERROR' || entry.status === 'INVALID'
);

const matchesSavedPassages = (text: string, final: string, readEarlier: () => readonly AgyTranscriptStep[]): boolean => {
  const received = text.trim();
  const beforePassage = (end: number, passage: string): number | null => {
    if (!passage || !received.endsWith(passage, end)) return null;
    const preceding = received.slice(0, end - passage.length);
    return !preceding || /\r?\n[ \t]*\r?\n[ \t]*$/.test(preceding) ? preceding.trimEnd().length : null;
  };
  const beforeFinal = beforePassage(received.length, final);
  if (beforeFinal === null || beforeFinal === 0) return beforeFinal === 0;

  const possibleEnds = new Set([beforeFinal]);
  const earlier = readEarlier();
  for (let offset = earlier.length - 1; offset >= 0; offset -= 1) {
    const entry = earlier[offset];
    if (entry?.type !== 'PLANNER_RESPONSE' || entry.status !== 'DONE'
      || entry.error?.trim() || entry.truncated_fields.includes('content')) continue;
    const passage = entry.content?.trim();
    if (!passage) continue;
    for (const end of [...possibleEnds]) {
      const preceding = beforePassage(end, passage);
      if (preceding === 0) return true;
      if (preceding !== null) possibleEnds.add(preceding);
    }
  }
  return false;
};

export const createAgyAcpTurn = ({ sessionId, trace, emit, afterIndex = trace.lastIndex() }: {
  sessionId: string;
  trace: AgyAcpTrace;
  emit: (frame: AgyStreamFrame) => void;
  afterIndex?: number;
}) => {
  const previousIndex = afterIndex;
  let savedThrough = previousIndex;
  let lastPlanner = previousIndex;
  let userIndex: number | null = null;
  let streaming: { index: number; text: string } | null = null;
  let response = '';
  let nativeError: { index: number; message: string } | null = null;
  const tools = new Map<number, AgyTranscriptToolCall>();
  const failedPlannerTools = new Map<number, AgyTranscriptToolCall>();
  const toolIndices = new Map<string, number>();
  const pending: PendingUpdate[] = [];

  const step = (index: number, type: string, state: string, patch?: Partial<AgyStepUpdate>): void => {
    emit({ event: 'step_update', step_update: {
      conversation_id: sessionId, step_index: index, step_type: type, state,
      text_delta: '', tool_name: '', tool_info: null, subagent_info: null, usage: null,
      ...patch,
    } });
  };

  const bindUser = (): boolean => {
    if (userIndex !== null) return true;
    userIndex = trace.firstIndex('user', previousIndex);
    if (userIndex === null) return false;
    savedThrough = userIndex;
    lastPlanner = userIndex;
    step(userIndex, 'user_input', 'DONE');
    return true;
  };

  const firstReplyIndex = (type: 'planner' | 'error'): number | null => {
    const index = trace.firstIndex(type, lastPlanner);
    if (index === null || userIndex === null) return null;
    const nextUser = trace.firstIndex('user', userIndex);
    return nextUser !== null && nextUser > userIndex && index >= nextUser ? null : index;
  };

  const streamText = (text: string, thought: boolean): boolean => {
    if (!bindUser()) return false;
    const failure = thought ? undefined : executorFailure.exec(text)?.[1];
    if (failure) {
      const index = firstReplyIndex('error');
      if (index !== null) {
        nativeError = { index, message: failure };
        return true;
      }
    }
    if (!streaming) {
      const index = firstReplyIndex('planner');
      if (index === null) return false;
      streaming = { index, text: '' };
    }
    if (!thought) streaming.text += text;
    step(streaming.index, thought ? 'agent_thought' : 'agent_response', 'RUNNING', { text_delta: text });
    return true;
  };

  const toolStep = (index: number, call: AgyTranscriptToolCall, entry?: AgyTranscriptStep): void => {
    const { parameters, title } = decodeAgyToolArguments(call.args, call.argumentsEncoded);
    if (title) parameters.toolSummary = title;
    const output = entry?.content ?? '';
    step(index, 'tool', entry?.status ?? 'ACTIVE', {
      tool_name: call.name,
      tool_info: {
        name: call.name, parameters: argumentsSchema.parse(parameters), output,
        input_truncated: agyInteractionTruncated(call) || undefined,
        error: entry?.error ? { type: 'tool', message: entry.error } : null,
      },
      subagent_info: entry?.subagent_info ?? null,
    });
  };

  const reconcile = (through: number): void => {
    if (!bindUser()) return;
    for (const entry of trace.savedAfter(savedThrough)) {
      const proposed = entry.type === 'GENERIC' ? failedPlannerTools.get(entry.step_index) : undefined;
      const call = entry.type === 'GENERIC' ? proposed ?? tools.get(entry.step_index) : undefined;
      const backgroundDispatched = entry.status === 'RUNNING' && (call?.name === 'run_command' || call?.name === 'schedule')
        && agyTaskReceipt(sessionId, entry.step_index, entry.content ?? '');
      if (entry.step_index > through || entry.type === 'USER_INPUT') break;
      if (!settled(entry) && !backgroundDispatched) {
        if (proposed && (entry.status === 'ACTIVE' || entry.status === 'RUNNING')) {
          failedPlannerTools.delete(entry.step_index);
          tools.set(entry.step_index, proposed);
          toolStep(entry.step_index, proposed, entry);
        }
        break;
      }
      if (entry.type !== 'GENERIC') failedPlannerTools.clear();
      if (entry.type === 'PLANNER_RESPONSE') {
        const emitted = streaming?.index === entry.step_index ? streaming.text : '';
        if (streaming?.index === entry.step_index) streaming = null;
        const text = entry.content ?? '';
        const delta = text.startsWith(emitted) ? text.slice(emitted.length) : '';
        response = entry.truncated_fields.includes('content') && emitted ? emitted : text;
        step(entry.step_index, 'agent_response', entry.status ?? 'DONE', { text_delta: delta, usage: entry.usage ?? null });
        lastPlanner = entry.step_index;
        if (entry.status === 'DONE' && nativeError && entry.step_index > nativeError.index) nativeError = null;
        const failed = isAgyFailedPlanner(entry);
        entry.tool_calls.forEach((call, offset) => {
          const index = entry.step_index + offset + 1;
          if (failed) failedPlannerTools.set(index, call);
          else {
            tools.set(index, call);
            toolStep(index, call);
          }
        });
      } else if (call) {
        toolStep(entry.step_index, call, entry);
        tools.delete(entry.step_index);
        failedPlannerTools.delete(entry.step_index);
      } else if (entry.type === 'CHECKPOINT') {
        step(entry.step_index, 'checkpoint', entry.status ?? 'DONE');
      } else if (entry.type === 'ERROR_MESSAGE') {
        const message = entry.error || entry.content;
        if (message && (!nativeError || entry.step_index >= nativeError.index)) nativeError = { index: entry.step_index, message };
      }
      savedThrough = entry.step_index;
    }
  };

  const toolIndex = (id: string, name: string | undefined): number | undefined => {
    const bound = toolIndices.get(id);
    if (bound !== undefined || name === undefined || !bindUser() || userIndex === null) return bound;
    const claimed = new Set(toolIndices.values());
    const saved = trace.savedAfter(userIndex);
    for (const entry of saved) {
      if (entry.type === 'USER_INPUT') return undefined;
      if (entry.type !== 'PLANNER_RESPONSE' || !settled(entry)) continue;
      const offset = entry.tool_calls.findIndex((call, offset) => {
        const index = entry.step_index + offset + 1;
        if (call.name !== name || claimed.has(index)) return false;
        if (!isAgyFailedPlanner(entry)) return true;
        const result = saved.find((step) => step.step_index > entry.step_index
          && (step.step_index >= index || step.type !== 'GENERIC'));
        return result?.type === 'GENERIC' && result.step_index === index;
      });
      if (offset === -1) continue;
      const index = entry.step_index + offset + 1;
      toolIndices.set(id, index);
      return index;
    }
    return undefined;
  };

  const drain = (): void => {
    let consumed = 0;
    for (const update of pending) {
      if (update.kind === 'text' || update.kind === 'thought') {
        if (!streamText(update.text, update.kind === 'thought')) break;
      } else if (update.kind === 'tool') {
        const index = toolIndex(update.id, update.name);
        if (index === undefined) break;
        reconcile(index);
      } else if (streaming) {
        const current = streaming;
        const generation = trace.savedAfter(savedThrough).find((entry) => entry.step_index === current.index);
        if (generation && settled(generation) && generation.content === current.text) reconcile(current.index);
      }
      consumed += 1;
    }
    pending.splice(0, consumed);
  };

  return {
    nextTurnBoundary: () => userIndex ?? previousIndex,
    update(update: z.infer<typeof sessionUpdateSchema>): void {
      if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
        const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text';
        const previous = pending.at(-1);
        if (previous?.kind === kind) previous.text += update.content.text;
        else pending.push({ kind, text: update.content.text });
      } else if (update.sessionUpdate === 'usage_update') {
        if (!streaming && pending.length === 0) return;
        if (pending.at(-1)?.kind !== 'usage') pending.push({ kind: 'usage' });
      } else if ('toolCallId' in update && (update.sessionUpdate === 'tool_call' || toolIndices.has(update.toolCallId) || update.name !== undefined)) {
        pending.push({ kind: 'tool', id: update.toolCallId, name: update.name });
      }
      drain();
    },
    waitingForTextIndex(): boolean {
      drain();
      return pending.some((update) => update.kind === 'text');
    },
    finish(reason: string, error?: string): void {
      drain();
      const partial = streaming;
      reconcile(Number.POSITIVE_INFINITY);
      const lastText = pending.findLastIndex((update) => update.kind === 'text');
      const unsynchronized = lastText !== -1;
      const completed = reason === 'end_turn' || reason === 'stop' || reason === 'max_tokens';
      const userStepIndex = userIndex;
      let recovered: AgyTranscriptStep | null = null;
      if (completed && !error && unsynchronized && userStepIndex !== null) {
        const savedReply = trace.finalResponse(userStepIndex);
        if (savedReply?.content && (!nativeError || savedReply.step_index > nativeError.index)) {
          const lastTool = pending.findLastIndex((update, index) => update.kind === 'tool' && index < lastText);
          const textAfter = (offset: number) => pending.slice(offset, lastText + 1)
            .flatMap((update) => update.kind === 'text' ? [update.text] : []).join('');
          const prefix = partial?.index === savedReply.step_index ? partial.text : '';
          const final = savedReply.content.trim();
          if (final === (prefix + textAfter(lastTool + 1)).trim()
            || matchesSavedPassages(prefix + textAfter(0), final,
              () => trace.savedAfter(userStepIndex)
                .filter((entry) => entry.step_index < savedReply.step_index))) recovered = savedReply;
        }
      }
      const success = completed && (recovered !== null || !nativeError && !unsynchronized);
      const status = reason === 'cancelled' ? 'CANCELED' : success ? 'SUCCESS' : 'ERROR';
      const failure = nativeError?.message || error || (unsynchronized
        ? 'Antigravity has not saved the reply yet. Reload this conversation to check for the reply.'
        : `Antigravity stopped with ACP reason ${reason}`);
      const result: AgyResult = {
        conversation_id: sessionId, status, response: recovered?.content ?? (unsynchronized ? '' : streaming?.text || response), denied_actions: [],
      };
      if (status === 'ERROR') result.error = failure;
      emit({ event: 'result', result });
    },
  };
};
