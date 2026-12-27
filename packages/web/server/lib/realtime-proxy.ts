import { GUEST_SERVICE_SOCKET_FRAME_MAX, GUEST_SERVICE_SOCKET_BUFFER_MAX } from '@openchamber/sdk';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeader, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Application, Query, Request } from './shared/http-contracts.js';
import type { RawData, WebSocket as WsSocket } from './shared/websocket-contracts.js';
import { openWindowConnection, withoutCredentials } from './nodes/transport.js';
import { asMessage, joinSockets, type UpstreamSocket } from './nodes/upstream-socket.js';
import { isProxiedByEnv } from './outbound-proxy.js';
import { trackRequestClientConnection } from './client-auth/client-connections.js';

export interface DesktopRuntimeConfig {
  apiBaseUrl?: unknown;
  requestHeaders?: unknown;
  serverId?: unknown;
}

type RuntimeConfigReader = () => DesktopRuntimeConfig | null;
type ProxyRequest = IncomingMessage & { query?: Query };
type SessionResponse = { setHeader: (name: string, value: OutgoingHttpHeader) => void };

export interface RealtimeProxyOptions {
  app: Application | null;
  server: Server | null;
  getDesktopRuntimeConfig: RuntimeConfigReader | null;
  getUiAuthController?: () => {
    ensureSessionToken?: (req: IncomingMessage, res: SessionResponse) => string | null | Promise<string | null>;
  } | null;
  isRequestOriginAllowed?: (req: IncomingMessage) => boolean | Promise<boolean>;
}

const isHeaderString = (value: unknown): value is string => typeof value === 'string';
const isHeaderRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

const PROXY_SSE_PATH = '/api/openchamber/realtime-proxy/sse';
const PROXY_WS_PATH = '/api/openchamber/realtime-proxy/ws';

const isAllowedSsePath = (pathname: string) => {
  return pathname === '/api/event'
    || pathname === '/api/global/event'
    || pathname === '/api/openchamber/events'
    || pathname === '/api/notifications/stream';
};

const SPACE_WS_PATH = /^\/api\/spaces\/[0-9a-f]{12}\/(?:terminal\/ws|event\/ws|global\/event\/ws)$/;
const GUEST_SERVICE_WS_PATH = /^\/api\/guests\/[a-z][a-z0-9-]*\/service\/ws$/;
const GUEST_SURFACE_WS_PATH = /^\/api\/guests\/[a-z][a-z0-9-]*\/surface\/ws$/;

const isAllowedWebSocketPath = (pathname: string) => {
  return pathname === '/api/event/ws'
    || pathname === '/api/global/event/ws'
    || pathname === '/api/terminal/ws'
    || GUEST_SERVICE_WS_PATH.test(pathname)
    || pathname === '/api/dictation/ws'
    || SPACE_WS_PATH.test(pathname)
    || GUEST_SURFACE_WS_PATH.test(pathname);
};

const normalizeBaseUrl = (value: string | undefined) => {
  if (value === undefined) return '';
  return value.trim().replace(/\/+$/, '');
};

const sanitizeHeaders = (config: DesktopRuntimeConfig | null) => {
  const headers = config?.requestHeaders;
  if (!isHeaderRecord(headers)) return {};
  const next: Record<string, string> = {};
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim();
    const value = isHeaderString(rawValue) ? rawValue.trim() : '';
    if (!name || !value || /[\r\n:]/.test(name) || /[\r\n]/.test(value)) continue;
    if (name.toLowerCase() === 'authorization') continue;
    next[name] = value;
  }
  return next;
};

const hasHeaders = (headers: Record<string, string>) => Object.keys(headers).length > 0;

const getTargetParam = (req: ProxyRequest) => {
  let raw = isHeaderString(req.query?.url) ? req.query.url : '';
  if (!raw) {
    try {
      raw = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('url') || '';
    } catch {
      raw = '';
    }
  }
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

const urlsMatchRuntime = (target: URL, apiBaseUrl: string) => {
  const base = normalizeBaseUrl(apiBaseUrl);
  if (!base) return false;
  try {
    const baseUrl = new URL(base);
    const targetForCompare = new URL(target.toString());
    if (targetForCompare.protocol === 'ws:') targetForCompare.protocol = 'http:';
    if (targetForCompare.protocol === 'wss:') targetForCompare.protocol = 'https:';
    return targetForCompare.origin === baseUrl.origin;
  } catch {
    return false;
  }
};

const protocolMatchesProxyType = (target: URL, type: 'ws' | 'sse') => {
  if (type === 'ws') return target.protocol === 'ws:' || target.protocol === 'wss:';
  return target.protocol === 'http:' || target.protocol === 'https:';
};

const pathMatchesProxyType = (target: URL, type: 'ws' | 'sse') => {
  return type === 'ws' ? isAllowedWebSocketPath(target.pathname) : isAllowedSsePath(target.pathname);
};

const resolveProxyTarget = (req: ProxyRequest, getDesktopRuntimeConfig: RuntimeConfigReader, type: 'ws' | 'sse') => {
  const config = getDesktopRuntimeConfig();
  const requestHeaders = sanitizeHeaders(config);
  const rawApiBaseUrl = config?.apiBaseUrl;
  const apiBaseUrl = normalizeBaseUrl(isHeaderString(rawApiBaseUrl) ? rawApiBaseUrl : undefined);
  const target = getTargetParam(req);
  if (!target || !apiBaseUrl || !hasHeaders(requestHeaders)) return null;
  if (!protocolMatchesProxyType(target, type)) return null;
  if (!pathMatchesProxyType(target, type)) return null;
  if (GUEST_SERVICE_WS_PATH.test(target.pathname) && !target.searchParams.get('path')?.startsWith('/')) return null;
  if (!urlsMatchRuntime(target, apiBaseUrl)) return null;
  return { target, requestHeaders, serverId: isHeaderString(config?.serverId) ? config.serverId : '' };
};

type ProxyTarget = NonNullable<ReturnType<typeof resolveProxyTarget>>;

const safeHeader = (headers: IncomingHttpHeaders, name: string) => {
  const value = headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value.find((item) => isHeaderString(item) && item.trim()) || '';
  return isHeaderString(value) ? value.trim() : '';
};

const buildSseRequestHeaders = (req: Request, requestHeaders: Record<string, string>) => {
  const headers: Record<string, string> = {};
  const accept = safeHeader(req.headers, 'accept');
  const lastEventId = safeHeader(req.headers, 'last-event-id');
  if (accept) headers.Accept = accept;
  if (lastEventId) headers['Last-Event-ID'] = lastEventId;
  return { ...headers, ...requestHeaders };
};

const MAX_QUEUED_BYTES = 32 * 1024 * 1024;
const healthSchema = z.object({ serverId: z.string() });

const confirmServer = async (target: URL, headers: Record<string, string>, serverId: string, signal: AbortSignal) => {
  for (const asked of [{}, withoutCredentials(headers)]) {
    const answer = await fetch(new URL('/health', target), { headers: asked, redirect: 'manual', cache: 'no-store', signal });
    const named = answer.ok ? healthSchema.safeParse(await answer.json().catch(() => null)).data?.serverId : undefined;
    if (named === serverId) return;
    if (named !== undefined) break;
  }
  throw new Error('A different server answers at this address now');
};

const openEventStream = async ({ target, requestHeaders, serverId }: ProxyTarget, headers: Record<string, string>, signal: AbortSignal) => {
  if (!serverId || isProxiedByEnv(target)) {
    if (serverId) await confirmServer(target, requestHeaders, serverId, signal);
    return fetch(target.toString(), { headers, redirect: serverId ? 'manual' : 'follow', signal });
  }
  const connection = openWindowConnection({ url: target.origin, headers: requestHeaders, serverId });
  const { status, headers: answered, body } = await connection.request({ path: `${target.pathname}${target.search}`, headers, signal });
  body.once('close', connection.close);
  return { ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': answered['content-type'] ?? '', 'cache-control': answered['cache-control'] ?? '' }), body };
};

const rejectWebSocketUpgrade = (socket: Duplex, statusCode: number, message: string) => {
  socket.write(`HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
};

export const buildRealtimeProxySseUrl = (localOrigin: string, targetUrl: string) => {
  const url = new URL(PROXY_SSE_PATH, localOrigin);
  url.searchParams.set('url', targetUrl);
  return url.toString();
};

export const buildRealtimeProxyWsUrl = (localOrigin: string, targetUrl: string) => {
  const url = new URL(PROXY_WS_PATH, localOrigin);
  url.searchParams.set('url', targetUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
};

export const attachRealtimeProxy = ({ app, server, getDesktopRuntimeConfig, getUiAuthController, isRequestOriginAllowed }: RealtimeProxyOptions) => {
  if (!app || !server || !getDesktopRuntimeConfig) {
    return { stop: () => {} };
  }

  const originAllowed = async (req: IncomingMessage) => {
    if (!isRequestOriginAllowed) return false;
    try {
      return await isRequestOriginAllowed(req);
    } catch {
      return false;
    }
  };

  const ensureAuthenticated = async (req: IncomingMessage, res: SessionResponse | null) => {
    const controller = getUiAuthController ? getUiAuthController() : null;
    if (!controller?.ensureSessionToken) return false;
    const response = res || { setHeader: () => {} };
    const token = await controller.ensureSessionToken(req, response);
    return Boolean(token);
  };

  app.get(PROXY_SSE_PATH, async (req, res) => {
    if (!await ensureAuthenticated(req, res)) {
      res.status(401).json({ error: 'UI authentication required' });
      return;
    }
    if (!await originAllowed(req)) {
      res.status(403).json({ error: 'Realtime proxy origin is not allowed' });
      return;
    }
    const resolved = resolveProxyTarget(req, getDesktopRuntimeConfig, 'sse');
    if (!resolved) {
      res.status(404).json({ error: 'Realtime proxy is unavailable' });
      return;
    }

    const abort = new AbortController();
    req.on('close', () => abort.abort());
    res.once('close', trackRequestClientConnection(req, () => res.destroy()));
    try {
      const response = await openEventStream(resolved, buildSseRequestHeaders(req, resolved.requestHeaders), abort.signal);
      if (!response.ok || !response.body) {
        res.status(response.status || 502).end();
        return;
      }

      res.status(response.status);
      res.setHeader('Content-Type', response.headers.get('content-type') || 'text/event-stream');
      res.setHeader('Cache-Control', response.headers.get('cache-control') || 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      for await (const chunk of response.body) {
        if (abort.signal.aborted) break;
        res.write(chunk);
      }
      res.end();
    } catch (error) {
      if (!abort.signal.aborted && !res.headersSent) {
        res.status(502).json({ error: error instanceof Error ? error.message : 'Realtime proxy failed' });
      } else if (!res.destroyed) {
        res.end();
      }
    }
  });

  const serviceUpstreams = new WeakMap<IncomingMessage, UpstreamSocket>();
  const pendingProxyUpgrades = new Set<Duplex>();
  let stopped = false;
  const serviceClients = new Set<WsSocket>();
  const wsServer = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered, request) => (serviceUpstreams.has(request)
      ? serviceUpstreams.get(request)?.protocol || false
      : offered.values().next().value || false),
  });

  wsServer.on('connection', (client, request) => {
    const resolved = resolveProxyTarget(request, getDesktopRuntimeConfig, 'ws');
    if (!resolved) {
      client.close(1008, 'Realtime proxy is unavailable');
      return;
    }

    const service = serviceUpstreams.get(request);
    if (service) {
      serviceClients.add(client);
      client.once('close', () => serviceClients.delete(client));
      client.on('error', () => undefined);
      joinSockets(client, service, { maxQueuedBytes: GUEST_SERVICE_SOCKET_BUFFER_MAX, maxFrameBytes: GUEST_SERVICE_SOCKET_FRAME_MAX });
      return;
    }

    const early: [RawData, boolean][] = [];
    const keep = (data: RawData, isBinary: boolean) => { early.push([data, isBinary]); };
    client.on('message', keep);
    client.on('error', () => undefined);
    openWindowConnection({ url: resolved.target.origin.replace(/^ws/, 'http'), headers: resolved.requestHeaders, serverId: resolved.serverId })
      .openSocket({ pathWithQuery: `${resolved.target.pathname}${resolved.target.search}`, protocols: [], sendOrigin: true, headers: {}, compress: true })
      .then((upstream) => {
        client.off('message', keep);
        if (client.readyState !== WebSocket.OPEN) {
          upstream.close(1001, 'The client left');
          return;
        }
        for (const [data, binary] of early) void upstream.send(asMessage(data, binary)).catch(() => undefined);
        joinSockets(client, upstream, { maxQueuedBytes: MAX_QUEUED_BYTES });
      }, () => client.close(1011, 'Realtime proxy upstream error'));
  });

  const upgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = (() => {
      try { return new URL(req.url || '/', 'http://127.0.0.1').pathname; } catch { return ''; }
    })();
    if (pathname !== PROXY_WS_PATH) return;
    if (stopped) { socket.destroy(); return; }
    pendingProxyUpgrades.add(socket);
    socket.once('close', () => pendingProxyUpgrades.delete(socket));
    void ensureAuthenticated(req, null).then((authenticated) => {
      if (stopped || socket.destroyed) { socket.destroy(); return; }
      if (!authenticated) {
        rejectWebSocketUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      void originAllowed(req).then((allowed) => {
        if (stopped || socket.destroyed) { socket.destroy(); return; }
        if (!allowed) {
          rejectWebSocketUpgrade(socket, 403, 'Forbidden');
          return;
        }
        const resolved = resolveProxyTarget(req, getDesktopRuntimeConfig, 'ws');
        if (resolved && GUEST_SERVICE_WS_PATH.test(resolved.target.pathname)) {
          const offered = req.headers['sec-websocket-protocol'];
          const protocols = isHeaderString(offered) ? offered.split(',').map((value) => value.trim()) : [];
          const connection = openWindowConnection({ url: resolved.target.origin.replace(/^ws/, 'http'), headers: resolved.requestHeaders, serverId: resolved.serverId });
          socket.once('close', connection.close);
          void connection.openSocket({ pathWithQuery: resolved.target.pathname + resolved.target.search, protocols, headers: {}, sendOrigin: true })
            .then((upstream) => {
              if (stopped || socket.destroyed) { upstream.terminate(); return; }
              serviceUpstreams.set(req, upstream);
              const abortUpgrade = () => upstream.terminate();
              socket.once('close', abortUpgrade);
              wsServer.handleUpgrade(req, socket, head, (ws) => {
                socket.off('close', abortUpgrade);
                pendingProxyUpgrades.delete(socket);
                ws.once('close', trackRequestClientConnection(req, () => ws.terminate()));
                wsServer.emit('connection', ws, req);
              });
            }, () => {
              if (!socket.destroyed) rejectWebSocketUpgrade(socket, 502, 'Service upgrade failed');
            });
          return;
        }
        wsServer.handleUpgrade(req, socket, head, (ws) => {
          pendingProxyUpgrades.delete(socket);
          ws.once('close', trackRequestClientConnection(req, () => ws.terminate()));
          wsServer.emit('connection', ws, req);
        });
      }).catch(() => {
        rejectWebSocketUpgrade(socket, 403, 'Forbidden');
      });
    }).catch(() => {
      rejectWebSocketUpgrade(socket, 401, 'Unauthorized');
    });
  };

  server.on('upgrade', upgradeHandler);
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      for (const socket of pendingProxyUpgrades) socket.destroy();
      pendingProxyUpgrades.clear();
      for (const client of serviceClients) client.terminate();
      serviceClients.clear();
      server.off('upgrade', upgradeHandler);
      wsServer.close();
    },
  };
};
