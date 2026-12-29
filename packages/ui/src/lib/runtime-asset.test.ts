import { describe, expect, test } from 'bun:test';

import { ASSET_READ_TIMEOUT_MS, AssetTimeoutError, withAssetReadTimeout } from './runtime-asset';

describe('withAssetReadTimeout', () => {
  test('defaults to a 30 second deadline and resolves values arriving before it', async () => {
    expect(ASSET_READ_TIMEOUT_MS).toBe(30_000);
    const result = await withAssetReadTimeout(new AbortController().signal, async (signal) => {
      expect(signal.aborted).toBe(false);
      return 'ok';
    }, 50);
    expect(result).toBe('ok');
  });

  test('aborts the request signal and rejects with AssetTimeoutError when the deadline expires', async () => {
    let requestSignal: AbortSignal | undefined;
    await expect(withAssetReadTimeout(new AbortController().signal, (signal) => {
      requestSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }, 15)).rejects.toBeInstanceOf(AssetTimeoutError);
    expect(requestSignal?.aborted).toBe(true);
    expect(requestSignal?.reason).toBeInstanceOf(AssetTimeoutError);
  });

  test('rejects with AssetTimeoutError even if the inner promise ignores abort', async () => {
    await expect(
      withAssetReadTimeout(new AbortController().signal, () => new Promise(() => {}), 15),
    ).rejects.toBeInstanceOf(AssetTimeoutError);
  });

  test('preserves caller cancellation instead of reporting a timeout', async () => {
    const caller = new AbortController();
    const pending = withAssetReadTimeout(caller.signal, (signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Caller aborted', 'AbortError')), { once: true });
    }), 5_000);
    caller.abort(new DOMException('Caller aborted', 'AbortError'));
    let caught: unknown;
    try {
      await pending;
    } catch (error) {
      caught = error;
    }
    expect(caught instanceof DOMException).toBe(true);
    expect(caught instanceof AssetTimeoutError).toBe(false);
  });

  test('settles immediately on caller abort even if the inner promise ignores abort', async () => {
    const caller = new AbortController();
    const pending = withAssetReadTimeout(caller.signal, () => new Promise(() => {}), 5_000);
    caller.abort(new DOMException('Caller closed viewer', 'AbortError'));
    let caught: unknown;
    try {
      await pending;
    } catch (error) {
      caught = error;
    }
    expect(caught instanceof DOMException).toBe(true);
    expect(caught instanceof AssetTimeoutError).toBe(false);
  });

  test('rejects immediately without starting work when caller signal is already aborted', async () => {
    const caller = new AbortController();
    caller.abort(new DOMException('Already aborted', 'AbortError'));
    let started = false;
    await expect(withAssetReadTimeout(caller.signal, async () => {
      started = true;
      return 'never';
    }, 50)).rejects.toThrow('Already aborted');
    expect(started).toBe(false);
  });
});
