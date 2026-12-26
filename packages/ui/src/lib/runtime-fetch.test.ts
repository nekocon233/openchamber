import { describe, expect, test } from 'bun:test';
import { changeConversationRevert } from '@/lib/opencode/conversation-revert';
import { createRuntimeOpencodeClient } from '@/lib/opencode/client';
import { addRuntimeProxyHeaders, buildRuntimeFetchUrl, installRuntimeFetchBridge, isLatin1Safe, runtimeFetch, sanitizeHeadersForBrowser } from './runtime-fetch';
import { clearRuntimeAuthCredentialProvider, setRuntimeAuthCredentialProvider, setRuntimeBearerToken, setRuntimeExtraHeaders } from './runtime-auth';
import { captureRuntimeInstance, getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from './runtime-switch';
import { adoptRelayTunnel, deactivateRelayTunnel } from './relay/runtime-tunnel';
import type { RelayTunnelClient } from './relay/tunnel-client';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from './runtime-url';
import { serveTestHttp } from './test-http-server';

const originalFetch = globalThis.fetch;

for (const change of ['another server', 'away and back', 'same server address'] as const) {
  test(`a Git request preparing credentials across a change to ${change} keeps its visit`, async () => {
    const original = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };
    const resolver = getRuntimeUrlResolver();
    const sent: string[] = [];
    let release = () => {};
    const credentials = new Promise<null>((resolve) => { release = () => resolve(null); });
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return Response.json({});
    }, originalFetch);
    const first = { apiBaseUrl: 'https://git-a.example', runtimeKey: 'git-a' };
    try {
      switchRuntimeEndpoint(first);
      setRuntimeAuthCredentialProvider(() => credentials);
      const route = '/api/git/network-operations/test/execute';
      const execution = runtimeFetch(route, { method: 'POST', isCurrentVisit: captureRuntimeInstance() });
      if (change === 'same server address') {
        switchRuntimeEndpoint({ ...first, apiBaseUrl: 'https://git-a-new.example' });
        release();
        expect((await execution).ok).toBe(true);
        expect(sent.filter((url) => url.endsWith(route))).toEqual([`https://git-a-new.example${route}`]);
      } else {
        switchRuntimeEndpoint({ apiBaseUrl: 'https://git-b.example', runtimeKey: 'git-b' });
        if (change === 'away and back') switchRuntimeEndpoint(first);
        release();
        await expect(execution).rejects.toThrow('The server changed before the request was sent.');
        expect(sent.filter((url) => url.endsWith(route))).toEqual([]);
      }
    } finally {
      release();
      switchRuntimeEndpoint(original);
      clearRuntimeAuthCredentialProvider();
      setRuntimeUrlResolver(resolver);
      globalThis.fetch = originalFetch;
    }
  });
}

test('absolute runtime asset reads carry auth while external asset reads stay anonymous', async () => {
  const previous = getRuntimeUrlResolver();
  const runtime = await serveTestHttp((request, response) => {
    response.end(JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null }));
  });
  const external = await serveTestHttp((request, response) => {
    response.end(JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null }));
  });
  try {
    configureRuntimeUrlResolver({ apiBaseUrl: new URL('/instance', runtime.url).toString() });
    setRuntimeBearerToken('synthetic-runtime-token');
    const path = '/instance/api/fs/raw?path=diagram.mmd';
    const owned = await runtimeFetch(new URL(path, runtime.url));
    expect(await owned.json()).toEqual({ path, authorization: 'Bearer synthetic-runtime-token' });
    const unowned = await runtimeFetch(new URL(path, external.url));
    expect(await unowned.json()).toEqual({ path, authorization: null });
  } finally {
    clearRuntimeAuthCredentialProvider();
    setRuntimeUrlResolver(previous);
    runtime.close();
    external.close();
  }
});

for (const [status, body, message] of [
  [404, null, 'This OpenCode server cannot guarantee a conversation-only rewind'],
  [409, { code: 'openchamber:staged-file-revert' }, 'A file rewind is already staged'],
  [409, { code: 'other-conflict' }, 'Conversation rewind failed (409)'],
  [500, { code: 'openchamber:staged-file-revert' }, 'Conversation rewind failed (500)'],
] as const) test(`conversation-only rewind handles ${status}: ${message}`, async () => {
  const previous = getRuntimeUrlResolver();
  const calls: { path: string; directory: string | undefined; body: string }[] = [];
  const server = await serveTestHttp(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ path: request.url ?? '', directory: request.headers['x-opencode-directory']?.toString(), body: Buffer.concat(chunks).toString() });
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  try {
    configureRuntimeUrlResolver({ apiBaseUrl: server.url.toString() });
    await expect(changeConversationRevert('ses_1', { messageID: 'msg_1' }, '/project')).rejects.toThrow(message);
    expect(calls).toEqual([{ path: '/api/session/ses_1/revert/conversation-only', directory: '%2Fproject', body: '{"messageID":"msg_1"}' }]);
  } finally {
    setRuntimeUrlResolver(previous);
    server.close();
  }
});

test('mobile and desktop runtime credentials cannot follow HTTP redirects through fetch or the bridge', async () => {
  const previous = getRuntimeUrlResolver();
  const originalWindow = globalThis.window;
  let targetRequests = 0;
  const target = await serveTestHttp((_request, response) => {
    targetRequests += 1;
    response.end('ok');
  });
  const source = await serveTestHttp((_request, response) => {
    response.writeHead(302, { Location: target.url.toString() });
    response.end();
  });
  try {
    const testWindow = { location: {}, fetch: originalFetch };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: testWindow });
    configureRuntimeUrlResolver({ apiBaseUrl: source.url.toString() });
    setRuntimeExtraHeaders({ 'X-Proxy-Secret': 'synthetic-only' });
    const url = new URL('/health', source.url);
    for (const location of [
      { protocol: 'capacitor:', origin: 'capacitor://localhost', href: 'capacitor://localhost' },
      { protocol: 'http:', origin: 'http://127.0.0.1:1', href: 'http://127.0.0.1:1/' },
    ]) {
      testWindow.location = location;
      for (const input of [url.toString(), url, new Request(url)]) {
        await expect(runtimeFetch(input, { redirect: 'follow' })).rejects.toThrow();
      }
      installRuntimeFetchBridge();
      for (const input of [url.toString(), url, new Request(url)]) {
        await expect(window.fetch(input, { redirect: 'follow' })).rejects.toThrow();
      }
    }
    expect(targetRequests).toBe(0);
    // Requests without proxy credentials retain normal redirect behavior.
    setRuntimeExtraHeaders({});
    expect((await runtimeFetch(url)).ok).toBe(true);
    expect(targetRequests).toBe(1);
  } finally {
    setRuntimeExtraHeaders({});
    setRuntimeUrlResolver(previous);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    source.close();
    target.close();
  }
});

describe('buildRuntimeFetchUrl', () => {
  test('preserves same-origin paths by default', () => {
    expect(buildRuntimeFetchUrl('/api/config/settings')).toBe('/api/config/settings');
    expect(buildRuntimeFetchUrl('/auth/session')).toBe('/auth/session');
    expect(buildRuntimeFetchUrl('/health')).toBe('/health');
  });

  test('resolves API/auth/health through configured runtime URL resolver', () => {
    const previous = getRuntimeUrlResolver();
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });

      expect(buildRuntimeFetchUrl('/api/config/settings')).toBe('https://api.example/api/config/settings');
      expect(buildRuntimeFetchUrl('/auth/session')).toBe('https://api.example/auth/session');
      expect(buildRuntimeFetchUrl('/health')).toBe('https://api.example/health');
      expect(buildRuntimeFetchUrl('/api/find/file', { query: 'x' })).toBe('https://api.example/api/find/file?query=x');
    } finally {
      setRuntimeUrlResolver(previous);
    }
  });

  test('rewrites current-origin absolute API URLs only', () => {
    const previous = getRuntimeUrlResolver();
    const originalWindow = globalThis.window;
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { origin: 'openchamber-ui://app', href: 'openchamber-ui://app/index.html' } },
      });

      expect(buildRuntimeFetchUrl('openchamber-ui://app/api/config/settings')).toBe('https://api.example/api/config/settings');
      expect(buildRuntimeFetchUrl('https://external.example/api/config/settings')).toBe('https://external.example/api/config/settings');
    } finally {
      setRuntimeUrlResolver(previous);
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });
});

describe('addRuntimeProxyHeaders', () => {
  test('bypasses the ngrok browser interstitial for official ngrok hosts', () => {
    const headers = addRuntimeProxyHeaders('https://demo.ngrok-free.app/health', new Headers());

    expect(headers.get('ngrok-skip-browser-warning')).toBe('openchamber');
  });

  test('does not add proxy headers to non-ngrok or lookalike hosts', () => {
    expect(addRuntimeProxyHeaders('https://runtime.example/health', new Headers()).has('ngrok-skip-browser-warning')).toBe(false);
    expect(addRuntimeProxyHeaders('https://ngrok-free.app.evil.example/health', new Headers()).has('ngrok-skip-browser-warning')).toBe(false);
  });
});

describe('runtimeFetch transport contract', () => {
  test('rejects before dispatch when the expected runtime is no longer active', async () => {
    const previousApiBaseUrl = getRuntimeApiBaseUrl();
    const previousRuntimeKey = getRuntimeKey();
    let dispatched = false;
    try {
      switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-b.example', runtimeKey: 'runtime-b' });
      globalThis.fetch = (async () => {
        dispatched = true;
        return new Response(null, { status: 200 });
      }) as typeof fetch;

      await expect(runtimeFetch('/api/config/settings', {
        method: 'POST',
        body: JSON.stringify({ themeId: 'openchamber' }),
        expectedRuntimeKey: 'runtime-a',
      })).rejects.toThrow('Runtime changed before request dispatch');
      expect(dispatched).toBe(false);
    } finally {
      switchRuntimeEndpoint({ apiBaseUrl: previousApiBaseUrl, runtimeKey: previousRuntimeKey });
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('adds the ngrok bypass header to runtime requests', async () => {
    const previous = getRuntimeUrlResolver();
    let capturedHeaders = new Headers();
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://demo.ngrok-free.app' });
      globalThis.fetch = async (_input, init) => {
        capturedHeaders = new Headers(init?.headers);
        return new Response(null, { status: 204 });
      };

      await runtimeFetch('/health');

      expect(capturedHeaders.get('ngrok-skip-browser-warning')).toBe('openchamber');
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
    }
  });

  test('preserves bodies from actual SDK mutation requests on same-origin runtimes', async () => {
    const previous = getRuntimeUrlResolver();
    const originalWindow = globalThis.window;
    const calls: Array<{ url: string; method: string; body: string; headers: Headers }> = [];

    try {
      configureRuntimeUrlResolver({});
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { origin: 'https://app.example', href: 'https://app.example/' } },
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        calls.push({
          url: request.url,
          method: request.method,
          body: await request.clone().text(),
          headers: request.headers,
        });
        // The generated client checks each route's declared success status:
        // staging a revert answers 200 with a body, the other mutations 204.
        if (request.url.endsWith('/revert/stage')) {
          return new Response(JSON.stringify({ ok: true, id: 'ses_1', time: { created: 1 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(null, { status: 204 });
      }) as typeof fetch;

      const client = createRuntimeOpencodeClient({ baseUrl: 'https://app.example/api', directory: '/repo' });

      await client.session.revert.stage({ sessionID: 'ses_1', messageID: 'msg_1' });
      await client.session.shell({ sessionID: 'ses_1', command: 'ls' });
      await client.session.update({ sessionID: 'ses_1', title: 'Renamed' });
      await client.permission.reply({ sessionID: 'ses_1', requestID: 'perm_1', decision: 'once' });
      await client.session.form.reply({ sessionID: 'ses_1', formID: 'form_1', answer: { confirm: true } });

      expect(calls.map((call) => call.url)).toEqual([
        'https://app.example/api/session/ses_1/revert/stage',
        'https://app.example/api/session/ses_1/shell',
        'https://app.example/api/session/ses_1',
        'https://app.example/api/session/ses_1/permission/perm_1/reply',
        'https://app.example/api/session/ses_1/form/form_1/reply',
      ]);
      expect(calls.map((call) => call.method)).toEqual(['POST', 'POST', 'PATCH', 'POST', 'POST']);
      expect(calls.map((call) => call.headers.get('content-type'))).toEqual([
        'application/json',
        'application/json',
        'application/json',
        'application/json',
        'application/json',
      ]);
      // Every request carries the directory as a header, not a query parameter.
      expect(new Set(calls.map((call) => call.headers.get('x-opencode-directory')))).toEqual(new Set(['%2Frepo']));
      expect(calls.map((call) => JSON.parse(call.body))).toEqual([
        { messageID: 'msg_1' },
        { command: 'ls' },
        { title: 'Renamed' },
        { decision: 'once' },
        { answer: { confirm: true } },
      ]);
    } finally {
      setRuntimeUrlResolver(previous);
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('preserves SDK-style Request method, JSON body, signal, path, query, and merges auth headers', async () => {
    const previous = getRuntimeUrlResolver();
    const originalWindow = globalThis.window;
    const controller = new AbortController();
    const calls: Array<{ input: Request; body: string }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example/base' });
      setRuntimeBearerToken('runtime-token');
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { origin: 'https://app.example', href: 'https://app.example/app' } },
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const request = input instanceof Request ? input : new Request(input);
        calls.push({ input: request, body: await request.clone().text() });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const request = new Request('https://app.example/api/session/abc/prompt_async?directory=%2Frepo&workspace=main', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sdk-header': 'kept',
        },
        body: JSON.stringify({ parts: [{ type: 'text', text: 'hello' }] }),
        signal: controller.signal,
      });

      await runtimeFetch(request, { headers: { 'x-init-header': 'merged' } });

      expect(calls).toHaveLength(1);
      const captured = calls[0].input;
      expect(captured.url).toBe('https://runtime.example/base/api/session/abc/prompt_async?directory=%2Frepo&workspace=main');
      expect(captured.method).toBe('POST');
      expect(captured.signal).toBe(controller.signal);
      expect(captured.headers.get('content-type')).toBe('application/json');
      expect(captured.headers.get('x-sdk-header')).toBe('kept');
      expect(captured.headers.get('x-init-header')).toBe('merged');
      expect(captured.headers.get('authorization')).toBe('Bearer runtime-token');
      expect(calls[0].body).toBe(JSON.stringify({ parts: [{ type: 'text', text: 'hello' }] }));
    } finally {
      setRuntimeUrlResolver(previous);
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    }
  });

  test('attaches runtime auth to a request already addressed under a sub-path host', async () => {
    const previous = getRuntimeUrlResolver();
    const originalWindow = globalThis.window;
    const calls: Request[] = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example/base' });
      setRuntimeBearerToken('runtime-token');
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { origin: 'https://app.example', href: 'https://app.example/app' } },
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        calls.push(input instanceof Request ? input : new Request(input));
        return new Response('{}', { status: 200 });
      }) as typeof fetch;

      await runtimeFetch(new Request('https://runtime.example/base/api/config/settings'));
      await runtimeFetch(new Request('https://runtime.example/other/api/config/settings'));

      expect(calls[0].url).toBe('https://runtime.example/base/api/config/settings');
      expect(calls[0].headers.get('authorization')).toBe('Bearer runtime-token');
      expect(calls[1].headers.get('authorization')).toBeNull();
    } finally {
      setRuntimeUrlResolver(previous);
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    }
  });

  test('does not replace an existing Authorization header', async () => {
    const previous = getRuntimeUrlResolver();
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example' });
      setRuntimeBearerToken('runtime-token');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ input, init });
        return new Response(null, { status: 204 });
      }) as typeof fetch;

      await runtimeFetch('/api/path', {
        headers: { Authorization: 'Bearer sdk-token' },
      });

      expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer sdk-token');
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('resolves URLSearchParams query and auth for runtime asset fetches', async () => {
    const previous = getRuntimeUrlResolver();
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example' });
      setRuntimeBearerToken('runtime-token');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ input, init });
        return new Response(new Blob(['icon']), { status: 200 });
      }) as typeof fetch;

      await runtimeFetch('/api/projects/project-1/icon', {
        method: 'GET',
        headers: { Accept: 'image/*' },
        query: new URLSearchParams({ v: '123', theme: 'dark', iconColor: '#fff' }),
      });

      expect(String(calls[0].input)).toBe('https://runtime.example/api/projects/project-1/icon?v=123&theme=dark&iconColor=%23fff');
      const headers = new Headers(calls[0].init?.headers);
      expect(headers.get('accept')).toBe('image/*');
      expect(headers.get('authorization')).toBe('Bearer runtime-token');
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('does not attach runtime auth to non-runtime absolute URLs', async () => {
    const previous = getRuntimeUrlResolver();
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example' });
      setRuntimeBearerToken('runtime-token');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ input, init });
        return new Response(null, { status: 204 });
      }) as typeof fetch;

      await runtimeFetch('https://old-runtime.example/api/config/settings');

      expect(String(calls[0].input)).toBe('https://old-runtime.example/api/config/settings');
      expect(new Headers(calls[0].init?.headers).has('authorization')).toBe(false);
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('attaches runtime auth to active runtime auth URLs', async () => {
    const previous = getRuntimeUrlResolver();
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example' });
      setRuntimeBearerToken('runtime-token');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ input, init });
        return new Response(JSON.stringify({ authenticated: true }), { status: 200 });
      }) as typeof fetch;

      await runtimeFetch('https://runtime.example/auth/session');

      expect(String(calls[0].input)).toBe('https://runtime.example/auth/session');
      expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer runtime-token');
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('carries notification SSE bearer auth and streaming through the active private relay', async () => {
    const controller = new AbortController();
    const calls: Array<{ input: string | URL | Request; init?: RequestInit }> = [];
    const relay = {
      async fetch(input: string | URL | Request, init?: RequestInit) {
        calls.push({ input, init });
        return new Response('data: {"type":"openchamber:notification-stream-ready"}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
      openWebSocket() {
        throw new Error('Unexpected WebSocket request');
      },
      getStatus: () => ({ state: 'connected' as const }),
      subscribeStatus: () => () => {},
      retry: () => {},
      close: () => {},
    } satisfies RelayTunnelClient;

    try {
      setRuntimeBearerToken('relay-client-token');
      adoptRelayTunnel({
        relayUrl: 'wss://relay.example/ws',
        serverId: 'server-1',
        hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
      }, relay);

      const response = await runtimeFetch('/api/notifications/stream', {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]?.input).toBe('/api/notifications/stream');
      const headers = new Headers(calls[0]?.init?.headers);
      expect(headers.get('accept')).toBe('text/event-stream');
      expect(headers.get('authorization')).toBe('Bearer relay-client-token');
      expect(calls[0]?.init?.signal).toBe(controller.signal);
      expect(response.headers.get('content-type')).toBe('text/event-stream');
      expect(await response.text()).toContain('openchamber:notification-stream-ready');
    } finally {
      deactivateRelayTunnel();
      clearRuntimeAuthCredentialProvider();
    }
  });
});

describe('runtimeFetch read coalescing', () => {
  test('coalesces concurrent identical GET reads into one fetch', async () => {
    const previous = getRuntimeUrlResolver();
    let calls = 0;
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });
      globalThis.fetch = (async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const [a, b] = await Promise.all([
        runtimeFetch('/api/config/providers'),
        runtimeFetch('/api/config/providers'),
      ]);

      expect(calls).toBe(1);
      // Each caller gets an independently-readable clone.
      expect(await a.json()).toEqual({ ok: true });
      expect(await b.json()).toEqual({ ok: true });

      // After settle the entry is gone — a later call re-fetches.
      await runtimeFetch('/api/config/providers');
      expect(calls).toBe(2);
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('keeps reads for different directories apart', async () => {
    const previous = getRuntimeUrlResolver();
    const seen: string[] = [];
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        const directory = new Headers(init?.headers).get('x-opencode-directory') ?? '';
        seen.push(directory);
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ directory }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const [a, b] = await Promise.all([
        runtimeFetch('/api/config', { headers: { 'x-opencode-directory': encodeURIComponent('/repo/a') } }),
        runtimeFetch('/api/config', { headers: { 'x-opencode-directory': encodeURIComponent('/repo/b') } }),
      ]);

      expect(seen).toHaveLength(2);
      expect(await a.json()).toEqual({ directory: encodeURIComponent('/repo/a') });
      expect(await b.json()).toEqual({ directory: encodeURIComponent('/repo/b') });
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('does not coalesce non-GET, non-allowlisted, or signal-bearing requests', async () => {
    const previous = getRuntimeUrlResolver();
    let calls = 0;
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });
      globalThis.fetch = (async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      // POST to an allowlisted path → not coalesced.
      await Promise.all([
        runtimeFetch('/api/config/providers', { method: 'POST' }),
        runtimeFetch('/api/config/providers', { method: 'POST' }),
      ]);
      expect(calls).toBe(2);

      calls = 0;
      // GET to a non-allowlisted path → not coalesced.
      await Promise.all([
        runtimeFetch('/api/session'),
        runtimeFetch('/api/session'),
      ]);
      expect(calls).toBe(2);

      calls = 0;
      calls = 0;
      // Settings reads → not coalesced: a reread after a file change must not join the older GET.
      await Promise.all([
        runtimeFetch('/api/config/settings?surface=web'),
        runtimeFetch('/api/config/settings?surface=web'),
      ]);
      expect(calls).toBe(2);

      calls = 0;
      // GET to an allowlisted path but carrying an AbortSignal → not coalesced.
      await Promise.all([
        runtimeFetch('/api/config/providers', { signal: AbortSignal.timeout(1000) }),
        runtimeFetch('/api/config/providers', { signal: AbortSignal.timeout(1000) }),
      ]);
      expect(calls).toBe(2);

      calls = 0;
      // Directory/auth-affecting custom headers must retain request identity.
      await Promise.all([
        runtimeFetch('/api/config/providers', { headers: { 'x-opencode-directory': '/a' } }),
        runtimeFetch('/api/config/providers', { headers: { 'x-opencode-directory': '/b' } }),
      ]);
      expect(calls).toBe(2);
    } finally {
      setRuntimeUrlResolver(previous);
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });

  test('does not reuse an in-flight read across runtime generations', async () => {
    const previousApiBaseUrl = getRuntimeApiBaseUrl();
    const previousRuntimeKey = getRuntimeKey();
    const responses: Array<(response: Response) => void> = [];
    let calls = 0;
    try {
      switchRuntimeEndpoint({ apiBaseUrl: 'https://coalesce.example', runtimeKey: 'coalesce-runtime' });
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/auth/url-token')) {
          return Promise.resolve(new Response(null, { status: 404 }));
        }
        calls += 1;
        return new Promise<Response>((resolve) => responses.push(resolve));
      }) as typeof fetch;

      const first = runtimeFetch('/api/config/providers');
      while (calls < 1) await Promise.resolve();
      switchRuntimeEndpoint({ apiBaseUrl: 'https://coalesce.example', runtimeKey: 'coalesce-runtime' });
      const second = runtimeFetch('/api/config/providers');
      while (calls < 2) await Promise.resolve();

      responses[0](new Response('{"runtime":"first"}', { headers: { 'content-type': 'application/json' } }));
      responses[1](new Response('{"runtime":"second"}', { headers: { 'content-type': 'application/json' } }));
      expect(await (await first).json()).toEqual({ runtime: 'first' });
      expect(await (await second).json()).toEqual({ runtime: 'second' });
      expect(calls).toBe(2);
    } finally {
      switchRuntimeEndpoint({ apiBaseUrl: previousApiBaseUrl, runtimeKey: previousRuntimeKey });
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });
});

describe('runtimeFetch header sanitization', () => {
  test('isLatin1Safe returns true for Latin-1 strings', () => {
    expect(isLatin1Safe('hello')).toBe(true);
    expect(isLatin1Safe('/path/to/file.txt')).toBe(true);
    expect(isLatin1Safe('')).toBe(true);
    expect(isLatin1Safe('\u00FF')).toBe(true);
  });

  test('isLatin1Safe returns false for strings with characters above U+00FF', () => {
    expect(isLatin1Safe('你好')).toBe(false);
    expect(isLatin1Safe('D:\\文件')).toBe(false);
    expect(isLatin1Safe('\u0100')).toBe(false);
  });

  test('sanitizeHeadersForBrowser encodes non-Latin-1 values in object form', () => {
    const result = sanitizeHeadersForBrowser({ 'x-test': '你好' });
    expect(result).toBeTruthy();
    expect(result![0][0]).toBe('x-test');
    expect(result![0][1]).toBe(encodeURIComponent('你好'));
  });

  test('sanitizeHeadersForBrowser encodes non-Latin-1 values in array form', () => {
    const result = sanitizeHeadersForBrowser([['x-test', 'こんにちは']]);
    expect(result).toBeTruthy();
    expect(result![0][0]).toBe('x-test');
    expect(result![0][1]).toBe(encodeURIComponent('こんにちは'));
  });

  test('sanitizeHeadersForBrowser returns undefined when no encoding needed', () => {
    const result = sanitizeHeadersForBrowser({ 'x-test': 'hello', accept: 'application/json' });
    expect(result).toBeFalsy();
  });

  test('sanitizeHeadersForBrowser leaves Latin-1 directory hints unchanged', () => {
    const path = 'C:\\work\\foo%20bar';
    const result = sanitizeHeadersForBrowser({ 'x-opencode-directory': path });
    expect(result).toBeFalsy();
  });

  test('sanitizeHeadersForBrowser encodes non-Latin-1 directory hints with marker', () => {
    const path = 'D:\\文件夹';
    const result = sanitizeHeadersForBrowser({ 'x-opencode-directory': path });
    expect(result).toBeTruthy();
    const encoded = Object.fromEntries(result!);
    expect(encoded['x-opencode-directory']).toBe(encodeURIComponent(path));
    expect(encoded['x-opencode-directory-encoding']).toBe('uri');
  });

  test('sanitizeHeadersForBrowser returns undefined for empty/undefined input', () => {
    expect(sanitizeHeadersForBrowser(undefined)).toBeFalsy();
    expect(sanitizeHeadersForBrowser({})).toBeFalsy();
  });

  test('sanitizeHeadersForBrowser only encodes non-Latin-1 values, leaves Latin-1 unchanged', () => {
    const result = sanitizeHeadersForBrowser({
      accept: 'application/json',
      'x-chinese': '文件',
      'content-type': 'text/plain',
    });
    expect(result).toBeTruthy();
    const encoded = Object.fromEntries(result!);
    expect(encoded.accept).toBe('application/json');
    expect(encoded['content-type']).toBe('text/plain');
    expect(encoded['x-chinese']).toBe(encodeURIComponent('文件'));
  });

  test('runtimeFetch encodes directory request headers with marker', async () => {
    const previous = getRuntimeUrlResolver();
    const originalWindow = globalThis.window;
    const calls: Array<{ headers: Headers }> = [];

    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://runtime.example' });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { origin: 'https://app.example', href: 'https://app.example/' } },
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ headers: new Headers(init?.headers) });
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      await runtimeFetch('/api/config/providers', {
        headers: { 'x-opencode-directory': 'D:\\文件夹' },
      });

      expect(calls).toHaveLength(1);
      const encoded = calls[0].headers.get('x-opencode-directory');
      expect(encoded).not.toBe('D:\\文件夹');
      // decodeURIComponent round-trips back to original
      expect(decodeURIComponent(encoded!)).toBe('D:\\文件夹');
      expect(calls[0].headers.get('x-opencode-directory-encoding')).toBe('uri');
    } finally {
      setRuntimeUrlResolver(previous);
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      globalThis.fetch = originalFetch;
      clearRuntimeAuthCredentialProvider();
    }
  });
});

describe('runtimeFetch addresses isolated spaces', () => {
  const SPACE = 'a1b2c3d4e5f6';
  const capture = async (input: string | URL | Request, init?: Parameters<typeof runtimeFetch>[1]): Promise<string> => {
    let seen = '';
    globalThis.fetch = (async (target: string | URL | Request) => {
      seen = target instanceof Request ? target.url : target.toString();
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      await runtimeFetch(input, init);
    } finally {
      globalThis.fetch = originalFetch;
    }
    return seen;
  };

  test('prefixes a request whose directory query names a space, and leaves a host directory alone', async () => {
    expect(await capture(`/api/git/status?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`))
      .toBe(`/api/spaces/${SPACE}/git/status?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`);
    expect(await capture('/api/git/status?directory=%2Fhome%2Fme%2Frepo')).toBe('/api/git/status?directory=%2Fhome%2Fme%2Frepo');
  });

  test('reads the directory header the SDK sets, URI-encoded, and a plain one', async () => {
    // The SDK builds a Request on the page's own origin.
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/index.html' } },
    });
    try {
      const encoded = new Request('http://localhost:3000/api/session', { headers: { 'x-opencode-directory': encodeURIComponent(`/spaces/${SPACE}/repo`) } });
      expect(await capture(encoded)).toBe(`http://localhost:3000/api/spaces/${SPACE}/session`);
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    }
    expect(await capture('/api/fs/list', { headers: { 'x-opencode-directory': `/spaces/${SPACE}/repo` } })).toBe(`/api/spaces/${SPACE}/fs/list`);
  });

  test('takes the caller directory option for a request that names it only in a body', async () => {
    expect(await capture('/api/terminal/create', { method: 'POST', directory: `/spaces/${SPACE}/repo` })).toBe(`/api/spaces/${SPACE}/terminal/create`);
    expect(await capture('/api/fs/raw', { query: { path: '/x', directory: `/spaces/${SPACE}/repo` } }))
      .toBe(`/api/spaces/${SPACE}/fs/raw?path=%2Fx&directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`);
  });

  test('never prefixes twice, and leaves paths outside /api/ alone', async () => {
    expect(await capture(`/api/spaces/${SPACE}/session?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`))
      .toBe(`/api/spaces/${SPACE}/session?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`);
    expect(await capture('/health', { directory: `/spaces/${SPACE}/repo` })).toBe('/health');
  });

  test('rewrites the path of an absolute URL on the configured runtime origin', async () => {
    const previous = getRuntimeUrlResolver();
    try {
      configureRuntimeUrlResolver({ apiBaseUrl: 'https://api.example' });
      expect(await capture(`https://api.example/api/git/status?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`))
        .toBe(`https://api.example/api/spaces/${SPACE}/git/status?directory=${encodeURIComponent(`/spaces/${SPACE}/repo`)}`);
    } finally {
      setRuntimeUrlResolver(previous);
    }
  });
});
