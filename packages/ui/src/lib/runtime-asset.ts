import { isCapacitorApp } from './platform';
import { getRuntimeExtraHeadersSync } from './runtime-auth';
import { getRuntimeApiBaseUrl } from './runtime-switch';
import { isRelayModeActive } from './relay/runtime-tunnel';
import { afterDelay } from './timing/afterDelay';

const androidShellBlocksPlainHttpMedia = (): boolean =>
  window.location.protocol === 'https:' && getRuntimeApiBaseUrl().startsWith('http:');

export const runtimeAssetsNeedFetch = (): boolean =>
  isRelayModeActive()
  || (isCapacitorApp() && (Object.keys(getRuntimeExtraHeadersSync()).length > 0 || androidShellBlocksPlainHttpMedia()));

export const ASSET_READ_TIMEOUT_MS = 30_000;

export class AssetTooLargeError extends Error {
  constructor() {
    super('Asset exceeds preview limit');
    this.name = 'AssetTooLargeError';
  }
}

export class AssetTimeoutError extends Error {
  constructor(message = 'Image request timed out') {
    super(message);
    this.name = 'AssetTimeoutError';
  }
}

const toAbortError = (cause: unknown): Error => (
  cause instanceof Error ? cause : new DOMException('Aborted', 'AbortError')
);

export const withAssetReadTimeout = async <T>(
  signal: AbortSignal | undefined,
  run: (requestSignal: AbortSignal) => Promise<T>,
  timeoutMs = ASSET_READ_TIMEOUT_MS,
): Promise<T> => {
  if (signal?.aborted) {
    throw toAbortError(signal.reason);
  }
  const controller = new AbortController();
  let timedOut = false;
  let rejectStop: ((error: Error) => void) | null = null;
  const stopPromise = new Promise<never>((_resolve, reject) => {
    rejectStop = reject;
  });
  const onParentAbort = () => {
    const error = toAbortError(signal?.reason);
    controller.abort(error);
    rejectStop?.(error);
  };
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const cancelDeadline = afterDelay(timeoutMs, () => {
    if (signal?.aborted || controller.signal.aborted) return;
    timedOut = true;
    const error = new AssetTimeoutError();
    controller.abort(error);
    rejectStop?.(error);
  });
  try {
    const work = run(controller.signal);
    void work.catch(() => {});
    return await Promise.race([work, stopPromise]);
  } catch (error) {
    if (timedOut && !signal?.aborted) {
      throw error instanceof AssetTimeoutError ? error : new AssetTimeoutError();
    }
    throw error;
  } finally {
    cancelDeadline();
    signal?.removeEventListener('abort', onParentAbort);
  }
};

export const readAssetBlob = async (response: Response, maxBytes: number, signal: AbortSignal): Promise<Blob> => {
  const reader = response.body?.getReader();
  if (!reader) return new Blob([], { type: response.headers.get('content-type') || '' });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw new AssetTooLargeError();
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new AssetTooLargeError();
      chunks.push(new Uint8Array(value));
    }
    return new Blob(chunks, { type: response.headers.get('content-type') || '' });
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
};
