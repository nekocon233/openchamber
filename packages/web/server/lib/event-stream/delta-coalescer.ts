import type { JsonObject, StreamEvent } from './contracts.js';
import { isJsonObject, isString } from './guards.js';

export const DELTA_COALESCE_WINDOW_MS = 50;
const MAX_DELTA_COALESCE_WINDOW_MS = 1000;
const DEFAULT_MAX_PENDING_CHARS = 64 * 1024;
const DEFAULT_MAX_PENDING_KEYS = 64;
const KEY_SEPARATOR = '\0';

export function resolveDeltaCoalesceWindowMs(env: NodeJS.ProcessEnv = process.env, warn: (message: string) => void = console.warn) {
  const raw = (env.OPENCHAMBER_EVENT_DELTA_COALESCE_MS ?? '').trim();
  if (raw === '') return DELTA_COALESCE_WINDOW_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_DELTA_COALESCE_WINDOW_MS) {
    warn(`[event-stream] Ignoring OPENCHAMBER_EVENT_DELTA_COALESCE_MS=${JSON.stringify(raw)}: expected 0-${MAX_DELTA_COALESCE_WINDOW_MS}`);
    return DELTA_COALESCE_WINDOW_MS;
  }
  return value;
}

type OpenCodeDeltaEventType = 'session.text.delta' | 'session.reasoning.delta' | 'session.tool.input.delta';
const DELTA_EVENT_TYPES = new Set<string>(['session.text.delta', 'session.reasoning.delta', 'session.tool.input.delta']);

type OpenCodeDeltaEvent = Omit<StreamEvent, 'payload'> & {
  payload: JsonObject & {
    type: OpenCodeDeltaEventType;
    data: JsonObject & { sessionID?: string; assistantMessageID: string; ordinal?: number | null; id?: string | null; delta: string };
  };
};

type NativeDeltaEvent = Omit<StreamEvent, 'payload'> & {
  payload: JsonObject & {
    type: 'message.part.delta';
    properties: JsonObject & {
      sessionID: string;
      messageID: string;
      partID: string;
      field: 'text' | 'raw';
      delta: string;
    };
  };
};

type CoalescedDeltaEvent = OpenCodeDeltaEvent | NativeDeltaEvent;

const isOpenCodeDeltaEvent = (event: StreamEvent): event is OpenCodeDeltaEvent => {
  if (!isJsonObject(event.payload) || !isString(event.payload.type) || !DELTA_EVENT_TYPES.has(event.payload.type)) return false;
  const data = event.payload.data;
  return isJsonObject(data) && isString(data.assistantMessageID) && isString(data.delta)
    && (data.sessionID === undefined || isString(data.sessionID))
    && (data.ordinal == null || Number.isSafeInteger(data.ordinal))
    && (data.id == null || isString(data.id))
    && (event.envelope?.directory == null || isString(event.envelope.directory));
};

const isNativeDeltaEvent = (event: StreamEvent): event is NativeDeltaEvent => {
  if (event.envelope?.source !== 'native') return false;
  if (event.envelope.directory != null && !isString(event.envelope.directory)) return false;
  if (!isJsonObject(event.payload) || event.payload.type !== 'message.part.delta') return false;
  const props = event.payload.properties;
  return isJsonObject(props)
    && isString(props.sessionID)
    && isString(props.messageID)
    && isString(props.partID)
    && (props.field === 'text' || props.field === 'raw')
    && isString(props.delta);
};

interface PendingDelta {
  text: string;
  fragments: number;
  latest: CoalescedDeltaEvent;
  hasEnvelope: boolean;
}

type TimerHandle = ReturnType<typeof setTimeout> | number;
const isObjectTimer = (timer: TimerHandle): timer is ReturnType<typeof setTimeout> => typeof timer !== 'number';

interface CoalescerOptions {
  emit: (event: StreamEvent) => void;
  windowMs?: number;
  maxPendingChars?: number;
  maxPendingKeys?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => TimerHandle;
  clearTimer?: (timer: TimerHandle) => void;
}

export function createDeltaCoalescer({
  emit,
  windowMs = DELTA_COALESCE_WINDOW_MS,
  maxPendingChars = DEFAULT_MAX_PENDING_CHARS,
  maxPendingKeys = DEFAULT_MAX_PENDING_KEYS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}: CoalescerOptions) {
  const pending = new Map<string, PendingDelta>();
  let pendingChars = 0;
  let lastDeltaEmitAt = Number.NEGATIVE_INFINITY;
  let timer: TimerHandle | null = null;

  const stopTimer = () => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };

  const flush = () => {
    stopTimer();
    if (pending.size === 0) return;
    const entries = Array.from(pending.values());
    pending.clear();
    pendingChars = 0;
    lastDeltaEmitAt = now();
    for (const entry of entries) {
      if (entry.fragments === 1) {
        emit(entry.latest);
        continue;
      }
      const payload = entry.latest.payload;
      const mergedPayload = payload.type === 'message.part.delta'
        ? { ...payload, properties: { ...payload.properties, delta: entry.text } }
        : { ...payload, data: { ...payload.data, delta: entry.text } };
      const envelope = entry.hasEnvelope ? { ...entry.latest.envelope, payload: mergedPayload } : entry.latest.envelope;
      emit({ ...entry.latest, envelope, payload: mergedPayload });
    }
  };

  const armTimer = () => {
    if (timer !== null) return;
    const delay = Math.max(0, lastDeltaEmitAt + windowMs - now());
    timer = setTimer(() => {
      timer = null;
      flush();
    }, Number.isFinite(delay) ? delay : 0);
    if (isObjectTimer(timer)) timer?.unref?.();
  };

  const push = (event: StreamEvent) => {
    const payloadType = isJsonObject(event?.payload) && isString(event.payload.type) ? event.payload.type : '';
    let coalescedEvent: CoalescedDeltaEvent | null = null;
    let deltaText = '';
    let key = '';

    if (windowMs > 0) {
      if (payloadType === 'message.part.delta' && isNativeDeltaEvent(event)) {
        coalescedEvent = event;
        const props = event.payload.properties;
        deltaText = props.delta;
        key = [
          event.envelope?.nodeId ?? '',
          event.envelope?.spaceId ?? '',
          event.envelope?.directory ?? '',
          payloadType,
          props.sessionID,
          props.messageID,
          '',
          `${props.partID}:${props.field}`,
        ].join(KEY_SEPARATOR);
      } else if (DELTA_EVENT_TYPES.has(payloadType) && isOpenCodeDeltaEvent(event)) {
        coalescedEvent = event;
        const delta = event.payload.data;
        deltaText = delta.delta;
        key = [
          event.envelope?.nodeId ?? '',
          event.envelope?.spaceId ?? '',
          event.envelope?.directory ?? '',
          payloadType,
          delta.sessionID ?? '',
          delta.assistantMessageID,
          delta.ordinal ?? '',
          delta.id ?? '',
        ].join(KEY_SEPARATOR);
      }
    }

    if (!coalescedEvent) {
      flush();
      emit(event);
      return;
    }

    const hasEnvelope = coalescedEvent.envelope != null;
    const existing = pending.get(key);

    if (!existing && pending.size === 0 && now() - lastDeltaEmitAt >= windowMs) {
      lastDeltaEmitAt = now();
      emit(coalescedEvent);
      return;
    }

    if (existing) {
      pending.delete(key);
      existing.text += deltaText;
      existing.fragments += 1;
      existing.latest = coalescedEvent;
      existing.hasEnvelope = hasEnvelope;
      pending.set(key, existing);
    } else {
      pending.set(key, { text: deltaText, fragments: 1, latest: coalescedEvent, hasEnvelope });
    }
    pendingChars += deltaText.length;

    if (pendingChars >= maxPendingChars || pending.size >= maxPendingKeys) {
      flush();
      return;
    }
    armTimer();
  };

  return {
    push,
    flush,
    pendingSize() {
      return { keys: pending.size, chars: pendingChars };
    },
  };
}
