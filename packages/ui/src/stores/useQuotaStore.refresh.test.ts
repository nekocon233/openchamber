import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { ProviderResult, QuotaProviderId } from '@/types';
import { fetchConfiguredQuotaProviders, fetchQuota } from '@/lib/quota/fetchQuota';
import { quotaScopeKey, quotaScopeOf, useQuotaStore } from './useQuotaStore';

const scope = () => quotaScopeOf(useQuotaStore.getState());
const seedResults = (results: ProviderResult[]) => {
  const key = quotaScopeKey(null);
  useQuotaStore.setState((state) => ({
    results,
    scopes: { ...state.scopes, [key]: { ...quotaScopeOf(state), results } },
  }));
};

const result = (providerId: QuotaProviderId = 'claude'): ProviderResult => ({
  providerId, providerName: providerId, ok: true, configured: true, fetchedAt: 123,
  usage: { windows: { session: {
    usedPercent: 42, remainingPercent: 58, windowSeconds: 18000,
    resetAfterSeconds: 100, resetAt: 1000, resetAtFormatted: null, resetAfterFormatted: null,
  } } },
});
const json = (body: ProviderResult) => Response.json(body);
const pause = () => new Promise(resolve => setTimeout(resolve, 5));
const deferredResponse = () => {
  let complete: ((response: Response) => void) | undefined;
  const promise = new Promise<Response>(resolve => { complete = resolve; });
  return { promise, complete: (response: Response) => complete?.(response) };
};

let handleRequest: (url: string, signal?: AbortSignal | null) => Promise<Response>;
const network = spyOn(globalThis, 'fetch');

beforeEach(() => {
  useQuotaStore.getState().resetForRuntimeSwitch();
  handleRequest = async url => url.endsWith('/cached') ? Response.json(null) : json(result());
  network.mockImplementation((input, init) => handleRequest(input.toString(), init?.signal));
});
afterEach(() => {
  useQuotaStore.getState().resetForRuntimeSwitch();
  network.mockReset();
});
afterAll(() => network.mockRestore());

describe('quota refresh failure is not empty success', () => {
  test('automatic batches never query Claude, including before any sample exists', async () => {
    useQuotaStore.getState().setDropdownProviderIds(['claude']);
    await useQuotaStore.getState().fetchQuotas(['claude']);
    await useQuotaStore.getState().refreshSelectedQuotas();
    expect(network.mock.calls.map(call => call[0].toString())).toEqual(['/api/quota/claude/cached']);
    expect(scope().results).toEqual([]);
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const before = scope().results;
    const queriesBefore = network.mock.calls.length;
    await useQuotaStore.getState().refreshSelectedQuotas();
    expect(network.mock.calls).toHaveLength(queriesBefore);
    expect(scope().results).toBe(before);
  });

  test('automatic credential invalidation clears Claude without querying or preserving an old account', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const codex = result('codex');
    seedResults([...scope().results, codex]);
    const queriesBefore = network.mock.calls.length;
    await useQuotaStore.getState().fetchQuotas(['claude'], { invalidate: true });
    expect(network.mock.calls).toHaveLength(queriesBefore);
    expect(scope().results).toEqual([codex]);
  });

  test('bulk loading skips Claude unless a refresh explicitly requests it', async () => {
    handleRequest = async url => {
      if (url.endsWith('/extensions')) return Response.json({ extensions: [] });
      if (url.endsWith('/providers')) return Response.json({ providers: ['claude', 'codex'] });
      if (url.endsWith('/cached')) return Response.json(null);
      const providerMatch = /\/api\/quota\/([^/?]+)$/.exec(url);
      const providerId = (providerMatch ? decodeURIComponent(providerMatch[1]) : 'codex') as QuotaProviderId;
      return json(result(providerId));
    };
    await useQuotaStore.getState().fetchAllQuotas();
    expect(network.mock.calls.some(call => call[0].toString().endsWith('/claude'))).toBe(false);
    await useQuotaStore.getState().fetchAllQuotas({ manual: true });
    expect(network.mock.calls.filter(call => call[0].toString().endsWith('/claude'))).toHaveLength(1);
  });

  test('keeps the exact previous snapshot, configuration and timestamp on network failure', async () => {
    await useQuotaStore.getState().fetchQuotas(['claude'], { manual: true });
    const before = scope();
    handleRequest = async () => { throw new Error('network down'); };
    expect(await useQuotaStore.getState().fetchQuotas(['claude'], { manual: true })).toBe(false);
    const after = scope();
    expect(after.results).toBe(before.results);
    expect(after.results[0].configured).toBe(true);
    expect(after.results[0].usage?.windows.session.usedPercent).toBe(42);
    expect(after.lastUpdated).toBe(before.lastUpdated);
    expect(after.refreshErrors.claude).toBe('network down');
    expect(after.isLoading).toBe(false);
  });

  test('a first-load failure leaves provider configuration unknown', async () => {
    handleRequest = async () => { throw new Error('offline'); };
    await useQuotaStore.getState().fetchProviderQuota('claude');
    expect(scope().results).toEqual([]);
    expect(scope().refreshErrors.claude).toBe('offline');
    expect(scope().lastUpdated).toBeNull();
  });

  test('another provider succeeding does not clear a failed provider or its error', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    handleRequest = async url => {
      if (url.endsWith('/providers')) return Response.json({ providers: ['claude', 'codex'] });
      if (url.endsWith('/claude')) throw new Error('claude unreachable');
      await pause();
      return json(result('codex'));
    };
    expect(await useQuotaStore.getState().fetchQuotas(['claude', 'codex'], { manual: true })).toBe(true);
    expect(scope().results).toHaveLength(2);
    expect(scope().refreshErrors).toEqual({ claude: 'claude unreachable' });
    expect(scope().error).toBe('claude unreachable');
    handleRequest = async () => json(result());
    await useQuotaStore.getState().fetchProviderQuota('claude');
    expect(scope().refreshErrors).toEqual({});
    expect(scope().error).toBeNull();
  });

  test('concurrent refreshes share one provider request', async () => {
    const reply = deferredResponse();
    handleRequest = () => reply.promise;
    const first = useQuotaStore.getState().fetchProviderQuota('claude');
    const second = useQuotaStore.getState().fetchProviderQuota('claude');
    await pause();
    expect(network.mock.calls).toHaveLength(1);
    expect(scope().isLoading).toBe(true);
    reply.complete(json(result()));
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(scope().isLoading).toBe(false);
  });

  test('a runtime reset aborts old work without clearing the new request or its loading state', async () => {
    const oldReply = deferredResponse();
    let oldSignal: AbortSignal | null | undefined;
    handleRequest = (_url, signal) => { oldSignal = signal; return oldReply.promise; };
    const old = useQuotaStore.getState().fetchProviderQuota('claude');
    await pause();
    useQuotaStore.getState().resetForRuntimeSwitch();
    const newReply = deferredResponse();
    handleRequest = () => newReply.promise;
    const current = useQuotaStore.getState().fetchProviderQuota('claude');
    expect(await old).toBe(false);
    expect(oldSignal?.aborted).toBe(true);
    expect(scope().isLoading).toBe(true);
    oldReply.complete(json(result()));
    await pause();
    expect(scope().results).toEqual([]);
    newReply.complete(json({ ...result(), fetchedAt: 456 }));
    expect(await current).toBe(true);
    expect(scope().results[0].fetchedAt).toBe(456);
    expect(scope().refreshErrors).toEqual({});
  });

  test('malformed success payloads preserve previous data', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const previous = scope().results;
    for (const payload of [null, {}, result('codex')]) {
      handleRequest = async () => Response.json(payload);
      expect(await useQuotaStore.getState().fetchProviderQuota('claude')).toBe(false);
      expect(scope().results).toBe(previous);
    }
  });

  test('authoritative unconfigured success replaces old configuration', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    handleRequest = async () => json({ ...result(), configured: false, usage: null });
    expect(await useQuotaStore.getState().fetchProviderQuota('claude')).toBe(true);
    expect(scope().results[0].configured).toBe(false);
    expect(scope().results[0].usage).toBeNull();
  });

  test('a provider failure reported inside HTTP 200 also preserves the last usage sample', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const before = scope();
    handleRequest = async () => json({ ...result(), ok: false, usage: null, error: 'Provider API unavailable', fetchedAt: 456 });
    // The instance answered, even though its provider did not.
    expect(await useQuotaStore.getState().fetchProviderQuota('claude')).toBe(true);
    expect(scope().results).toBe(before.results);
    expect(scope().lastUpdated).toBe(before.lastUpdated);
    expect(scope().refreshErrors.claude).toBe('Provider API unavailable');
  });

  test('accepts the runtime-owned retained sample and cooldown metadata on a failed refresh', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const refresh: NonNullable<ProviderResult['refresh']> = { state: 'rate-limited', sampledAt: 123, nextAttemptAt: 300_123 };
    handleRequest = async () => json({ ...result(), ok: false, error: 'limited', fetchedAt: 456, refresh });
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const current = useQuotaStore.getState().results[0];
    expect(current.usage?.windows.session.usedPercent).toBe(42);
    expect(current.refresh).toEqual(refresh);
    expect(current.ok).toBe(false);
  });

  test('a runtime-owned empty sample cannot retain usage from another Claude account', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    handleRequest = async () => json({ ...result(), ok: false, usage: null, error: 'limited',
      refresh: { state: 'rate-limited', sampledAt: null, nextAttemptAt: 300_123 } });
    await useQuotaStore.getState().fetchProviderQuota('claude');
    expect(useQuotaStore.getState().results[0].usage).toBeNull();
    expect(useQuotaStore.getState().results[0].refresh?.sampledAt).toBeNull();
  });

  test('rejects invalid refresh metadata instead of replacing a valid sample', async () => {
    await useQuotaStore.getState().fetchProviderQuota('claude');
    const previous = useQuotaStore.getState().results;
    handleRequest = async () => json({ ...result(), refresh: { state: 'fresh', sampledAt: 123, nextAttemptAt: -1 } });
    expect(await useQuotaStore.getState().fetchProviderQuota('claude')).toBe(false);
    expect(useQuotaStore.getState().results).toBe(previous);
  });

  test('periodic refresh skips Claude while manual refresh includes it', async () => {
    useQuotaStore.getState().setDropdownProviderIds(['claude', 'codex']);
    seedResults([
      { ...result(), refresh: { state: 'cached', sampledAt: 123, nextAttemptAt: 300_123 } },
    ]);
    handleRequest = async url => {
      if (url.endsWith('/providers')) return Response.json({ providers: ['claude', 'codex'] });
      if (url.endsWith('/cached')) return Response.json(null);
      return json(result(url.endsWith('/codex') ? 'codex' : 'claude'));
    };
    await useQuotaStore.getState().refreshSelectedQuotas();
    expect(network.mock.calls.map(call => call[0].toString()).some(url => url.endsWith('/claude'))).toBe(false);
    expect(network.mock.calls.map(call => call[0].toString()).some(url => url.endsWith('/codex'))).toBe(true);
    await useQuotaStore.getState().refreshSelectedQuotas({ manual: true });
    expect(network.mock.calls.map(call => call[0].toString()).some(url => url.endsWith('/claude'))).toBe(true);
  });
});

describe('quota request deadline', () => {
  test('a provider list that never answers reads as unknown, so quota loads go on', async () => {
    handleRequest = () => deferredResponse().promise;
    expect(await fetchConfiguredQuotaProviders(null, 15)).toBeNull();
  });

  test('bounds a transport that never returns headers, even if it ignores abort', async () => {
    let signal: AbortSignal | null | undefined;
    const pending = deferredResponse();
    handleRequest = (_url, nextSignal) => { signal = nextSignal; return pending.promise; };
    await expect(fetchQuota('claude', { timeoutMs: 15 })).rejects.toThrow('Quota request timed out');
    expect(signal?.aborted).toBe(true);
    pending.complete(json(result()));
  });

  test('the deadline includes an unfinished JSON response body', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    handleRequest = async () => new Response(new ReadableStream<Uint8Array>({ start(next) { controller = next; } }));
    await expect(fetchQuota('claude', { timeoutMs: 15 })).rejects.toThrow('Quota request timed out');
    controller?.error(new Error('fixture cleanup'));
  });

  test('a pre-aborted request never reaches the network', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetchQuota('claude', { signal: controller.signal })).rejects.toThrow('aborted');
    expect(network.mock.calls).toHaveLength(0);
  });
});

describe('Claude saved usage hydration', () => {
  test('restores the previous sample once without a live request or a refresh spinner', async () => {
    const saved: ProviderResult = { ...result(), refresh: { state: 'cached', sampledAt: 123, nextAttemptAt: 300_123 } };
    handleRequest = async url => {
      expect(url).toBe('/api/quota/claude/cached');
      return json(saved);
    };
    expect(await useQuotaStore.getState().loadCachedClaudeQuota()).toBe(true);
    expect(useQuotaStore.getState().results[0].usage).toEqual(saved.usage);
    expect(useQuotaStore.getState().isLoading).toBe(false);
    expect(useQuotaStore.getState().lastUpdated).toBe(123);
    await useQuotaStore.getState().loadCachedClaudeQuota();
    expect(network.mock.calls).toHaveLength(1);
  });

  test('cache misses and unsupported older endpoints never trigger a live request', async () => {
    handleRequest = async () => Response.json(null);
    await useQuotaStore.getState().loadCachedClaudeQuota();
    expect(useQuotaStore.getState().results).toEqual([]);
    expect(network.mock.calls.map(call => call[0].toString())).toEqual(['/api/quota/claude/cached']);
    useQuotaStore.getState().resetForRuntimeSwitch();
    handleRequest = async () => Response.json({ error: 'not found' }, { status: 404 });
    expect(await useQuotaStore.getState().loadCachedClaudeQuota()).toBe(false);
    expect(network.mock.calls.every(call => call[0].toString().endsWith('/claude/cached'))).toBe(true);
  });

  test('a slower saved read cannot replace a newer manual result', async () => {
    const old = deferredResponse();
    handleRequest = async url => url.endsWith('/cached') ? old.promise : json({ ...result(), fetchedAt: 999 });
    const restoring = useQuotaStore.getState().loadCachedClaudeQuota();
    await pause();
    const manual = useQuotaStore.getState().fetchProviderQuota('claude');
    expect(await manual).toBe(true);
    old.complete(json({ ...result(), fetchedAt: 123 }));
    expect(await restoring).toBe(false);
    expect(useQuotaStore.getState().results[0].fetchedAt).toBe(999);
  });

  test('a saved read for a previous runtime cannot reach the new runtime', async () => {
    const old = deferredResponse();
    handleRequest = async () => old.promise;
    const restoring = useQuotaStore.getState().loadCachedClaudeQuota();
    await pause();
    useQuotaStore.getState().resetForRuntimeSwitch();
    old.complete(json(result()));
    expect(await restoring).toBe(false);
    expect(useQuotaStore.getState().results).toEqual([]);
  });

  test('a failed local read preserves an existing complete sample', async () => {
    const saved = result();
    seedResults([saved]);
    handleRequest = async () => { throw new Error('cache unavailable'); };
    expect(await useQuotaStore.getState().loadCachedClaudeQuota()).toBe(false);
    expect(scope().results).toEqual([saved]);
    expect(scope().refreshErrors.claude).toBe('cache unavailable');
  });
});
