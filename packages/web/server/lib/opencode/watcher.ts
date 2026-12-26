import { createUpstreamSseReader } from '../event-stream/upstream-reader.js';
import { translateWireEvent } from '../event-stream/translate-v2.js';
import { GLOBAL_EVENT_SOURCE_NATIVE } from '../event-stream/global-hub.js';
import type { JsonObject, JsonValue, TimeoutMs } from '../event-stream/contracts.js';
import type { GlobalEventSource, createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import type { UpstreamFetch } from '../event-stream/upstream-reader.js';
import type { TranslatedEvent } from '../event-stream/translate-v2.js';

export interface OpenCodeWatcherConnectContext {
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface OpenCodeWatcherPayloadContext {
  directory?: string | undefined;
  spaceId: string | null;
  nodeId?: string | null | undefined;
}

export interface OpenCodeWatcherDependencies {
  waitForOpenCodePort: () => Promise<number | null | void>;
  buildOpenCodeUrl: (route: string, prefix: string) => string | URL;
  getOpenCodeAuthHeaders: () => Record<string, string>;
  onPayload: (payload: TranslatedEvent, options: OpenCodeWatcherPayloadContext) => void;
  onConnect?: ((context: OpenCodeWatcherConnectContext) => void | Promise<void>) | null;
  onDisconnect?: (() => void) | null;
  onWirePayload?: ((payload: JsonValue, options: { spaceId: string | null; nodeId: string | null }) => void) | null;
  fetchImpl?: UpstreamFetch;
  upstreamStallTimeoutMs?: TimeoutMs;
  upstreamReconnectDelayMs?: TimeoutMs;
  globalEventHub?: Pick<ReturnType<typeof createGlobalMessageStreamHub>, 'subscribeEvent' | 'subscribeStatus' | 'start' | 'isConnected'> | null;
  eventSources?: readonly GlobalEventSource[] | undefined;
}

const isEventObject = (value: JsonValue | undefined): value is JsonObject => Boolean(value && typeof value === 'object');
const isString = (value: unknown): value is string => typeof value === 'string';
const isNativeTranslatedEvent = (value: unknown): value is TranslatedEvent => (
  value !== null && typeof value === 'object' && !Array.isArray(value) && 'type' in value && typeof value.type === 'string'
);
const hasErrorFields = (value: unknown): value is { error?: unknown; message?: unknown } => value != null;
const errorFields = <Value>(value: Value) => hasErrorFields(value) ? value : undefined;

export const createOpenCodeWatcherRuntime = (deps: OpenCodeWatcherDependencies) => {
  const {
    waitForOpenCodePort,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    onPayload,
    onConnect = null,
    onDisconnect = null,
    onWirePayload = null,
    fetchImpl = fetch,
    upstreamStallTimeoutMs,
    upstreamReconnectDelayMs = 1000,
    globalEventHub = null,
    eventSources,
  } = deps;

  let abortController: AbortController | null = null;
  let reader: ReturnType<typeof createUpstreamSseReader> | null = null;
  let unsubscribeEvent: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let startPromise: Promise<void> | null = null;
  let connectController: AbortController | null = null;

  const retireConnectionRead = () => {
    connectController?.abort();
    connectController = null;
  };

  const emitTranslated = (payload: JsonValue, directory: string | undefined, isActive: () => boolean, spaceId: string | null = null, nodeId: string | null = null) => {
    onWirePayload?.(payload, { spaceId, nodeId });
    const context: OpenCodeWatcherPayloadContext = nodeId !== null
      ? { directory, spaceId, nodeId }
      : { directory, spaceId };
    for (const translated of translateWireEvent(payload)) {
      if (!isActive()) return;
      onPayload(translated, context);
    }
  };

  const notifyConnected = (isActive: () => boolean) => {
    if (!onConnect || !isActive() || !abortController || abortController.signal.aborted) return;
    retireConnectionRead();
    const controller = new AbortController();
    connectController = controller;
    const isCurrent = () => isActive() && connectController === controller && !controller.signal.aborted && !abortController?.signal.aborted;
    void Promise.resolve().then(() => (isCurrent() ? onConnect({ signal: controller.signal, isCurrent }) : undefined)).catch((error) => {
      if (!isCurrent()) return;
      console.warn('[PushWatcher] could not recover running sessions:', errorFields(error)?.message ?? error);
    });
  };

  const unwrapGlobalEventPayload = (eventData: JsonValue) => {
    if (!isEventObject(eventData)) {
      return null;
    }

    if (isEventObject(eventData.payload)) {
      return eventData.payload;
    }

    return eventData;
  };

  const normalizeEventDirectory = (directory: string | null | undefined): string | undefined => (
    isString(directory) && directory.length > 0 && directory !== 'global'
      ? directory
      : undefined
  );

  const waitForReadiness = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = () => settle(resolve);
    signal.addEventListener('abort', onAbort, { once: true });

    let readiness: Promise<number | null | void>;
    try {
      readiness = Promise.resolve(waitForOpenCodePort());
    } catch (error) {
      settle(() => reject(error));
      return;
    }

    readiness.then(
      () => settle(resolve),
      (error) => settle(() => reject(error)),
    );
  });

  const start = (): Promise<void> => {
    if (startPromise) {
      return startPromise;
    }
    if (abortController) {
      return Promise.resolve();
    }

    const controller = new AbortController();
    const signal = controller.signal;
    abortController = controller;
    const isActive = () => abortController === controller && !signal.aborted;

    const run = (async () => {
      try {
        const listenBeforeReady = globalEventHub && eventSources?.includes(GLOBAL_EVENT_SOURCE_NATIVE);
        if (!listenBeforeReady) await waitForReadiness(signal);
        if (!isActive()) {
          return;
        }

        if (globalEventHub) {
          unsubscribeEvent = globalEventHub.subscribeEvent((event) => {
            if (!isActive()) {
              return;
            }
            const payload = unwrapGlobalEventPayload(event.payload);
            if (!payload) {
              return;
            }
            const spaceId = event.spaceId ?? null;
            const nodeId = event.nodeId ?? null;
            onWirePayload?.(payload, { spaceId, nodeId });
            if (!isActive()) return;
            const translated = event.translated?.() ?? (
              event.source === GLOBAL_EVENT_SOURCE_NATIVE
                ? (isNativeTranslatedEvent(payload) ? [payload] : [])
                : translateWireEvent(payload)
            );
            const directory = normalizeEventDirectory(event.directory);
            const context = nodeId !== null ? { directory, spaceId, nodeId } : { directory, spaceId };
            for (const item of translated) {
              if (!isActive()) return;
              onPayload(item, context);
            }
          }, { ...(eventSources && { sources: eventSources }), remotes: true, spaces: true });
          unsubscribeStatus = globalEventHub.subscribeStatus((status) => {
            if (!isActive()) {
              return;
            }
            if (status.type === 'connect') {
              console.log('[PushWatcher] connected');
              notifyConnected(isActive);
              return;
            }
            if (status.type === 'error' || status.type === 'initial-error') {
              console.warn('[PushWatcher] disconnected', errorFields(errorFields(status.error)?.error)?.message ?? errorFields(status.error)?.message ?? status.error);
            }
            if (status.type === 'disconnect' || status.type === 'error' || status.type === 'initial-error') {
              retireConnectionRead();
              onDisconnect?.();
            }
          });
          if (listenBeforeReady) await waitForReadiness(signal);
          if (!isActive()) return;
          globalEventHub.start();
          if (isActive() && globalEventHub.isConnected()) notifyConnected(isActive);
          return;
        }

        reader = createUpstreamSseReader({
          signal,
          buildUrl: () => buildOpenCodeUrl('/api/event', ''),
          getHeaders: getOpenCodeAuthHeaders,
          fetchImpl,
          stallTimeoutMs: upstreamStallTimeoutMs,
          reconnectDelayMs: upstreamReconnectDelayMs,
          onConnect() {
            if (!isActive()) {
              return;
            }
            console.log('[PushWatcher] connected');
            notifyConnected(isActive);
          },
          onEvent(event) {
            if (!isActive()) {
              return;
            }
            const payload = unwrapGlobalEventPayload(event.payload);
            if (!payload) {
              return;
            }
            emitTranslated(payload, normalizeEventDirectory(event.directory), isActive);
          },
          onDisconnect() {
            if (!isActive()) {
              return;
            }
            retireConnectionRead();
            onDisconnect?.();
          },
          onError(error) {
            if (!isActive()) {
              return;
            }
            console.warn('[PushWatcher] disconnected', errorFields(errorFields(error)?.error)?.message ?? errorFields(error)?.message ?? error);
            retireConnectionRead();
            onDisconnect?.();
          },
        });

        void reader.start();
      } catch (error) {
        if (isActive()) {
          stop();
        }
        throw error;
      } finally {
        if (abortController === controller) {
          startPromise = null;
        }
      }
    })();

    if (isActive()) {
      startPromise = run;
    }
    return run;
  };

  const stop = () => {
    if (!abortController) {
      return;
    }
    retireConnectionRead();
    const currentController = abortController;
    const currentReader = reader;
    const currentUnsubscribeEvent = unsubscribeEvent;
    const currentUnsubscribeStatus = unsubscribeStatus;

    abortController = null;
    startPromise = null;
    reader = null;
    unsubscribeEvent = null;
    unsubscribeStatus = null;

    for (const cleanup of [
      () => currentController.abort(),
      () => currentReader?.stop(),
      () => currentUnsubscribeEvent?.(),
      () => currentUnsubscribeStatus?.(),
    ]) {
      try {
        cleanup();
      } catch {
        continue;
      }
    }
  };

  return {
    start,
    stop,
  };
};
