import { sendSessionStatus } from '../ui-auth/session-status-response.js';
import { createTunnelSessionNotificationAuth } from '../notifications/auth-runtime.js';
import { trackRequestClientConnection } from '../client-auth/client-connections.js';
import { isString } from '../shared/object-guards.js';
import { isRouteGatedApiRequest } from './api-auth-gate.js';
import { isExternalScope, isPrivateRelayRequest, runUiAuthGate, type AuthenticatedRequest } from './server-status-routes.js';
import type { NextFunction, Request, Response } from '../shared/http-contracts.js';
import type { createTunnelAuth } from '../tunnels/tunnel-auth.js';
import type { createUiAuth } from '../ui-auth/ui-auth.js';

type UiAuthController = ReturnType<typeof createUiAuth>;
type TunnelAuthController = ReturnType<typeof createTunnelAuth>;

export const SELF_AUTHENTICATED_API_PATHS = new Set(['/api/git/repository-credential']);
const CLIENT_STREAM_PATHS = new Set(['/api/event', '/api/global/event', '/api/openchamber/events', '/api/notifications/stream']);

export const requestPathname = (req: Request) => {
  const rawUrl = req?.originalUrl || req?.url || '';
  if (!isString(rawUrl) || rawUrl.length === 0) return '';
  try {
    return new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return rawUrl.split('?', 1).join('');
  }
};

const normalizeApiPrefix = (pathname: string) => pathname.replace(/^\/api(?=\/|$)/i, '/api');

export const routedApiPathname = (req: Request) => (req.baseUrl ? `/api${req.path}` : normalizeApiPrefix(requestPathname(req)));

const isGuestOauthCallback = (req: Request, pathname: string) => (
  req.method === 'GET'
  && /^\/api\/(?:guests\/[a-z][a-z0-9-]*|tracker\/ext-[a-z][a-z0-9-]*)\/oauth\/callback$/.test(pathname)
);

const isMcpOauthCallback = (req: Request, pathname: string) => (
  req.method === 'GET'
  && /^\/api\/mcp\/oauth\/[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?\/callback$/.test(pathname)
);

const isFilePreviewRead = (req: Request, pathname: string) => (
  req.method === 'GET'
  && /^\/api\/fs\/preview\/[^/]+\/./.test(pathname)
);

const isGuestFrameFileRead = (req: Request, pathname: string) => (
  req.method === 'GET'
  && /^\/api\/guest-files\/[^/]+\/./.test(pathname)
);

export const isPublicApiReadOrCallback = (req: Request, pathname: string) => (
  isGuestOauthCallback(req, pathname)
  || isMcpOauthCallback(req, pathname)
  || isFilePreviewRead(req, pathname)
  || isGuestFrameFileRead(req, pathname)
);

const isRoutedClientStreamPath = (pathname: string) => CLIENT_STREAM_PATHS.has(pathname.toLowerCase().replace(/\/+$/, ''));

export const trackingClientStream = (req: Request, res: Response, pathname: string, next: NextFunction): NextFunction => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !isRoutedClientStreamPath(pathname)) return next;
  return (cause) => {
    if (cause === undefined) {
      const untrack = trackRequestClientConnection(req, () => res.destroy());
      res.once('close', untrack);
    }
    next(cause);
  };
};

const sendClientAuthRequired = (res: Response) => (
  res.setHeader('Cache-Control', 'no-store'),
  res.status(401).json({ error: 'Client authentication required', locked: true, clientAuthRequired: true })
);

const isExternalAuthExemptPath = (req: Request, pathname: string) => {
  const normalized = normalizeApiPrefix(pathname);
  const lower = normalized.toLowerCase();
  if (SELF_AUTHENTICATED_API_PATHS.has(lower)) return true;
  if (isRouteGatedApiRequest(req)) return true;
  if (isPublicApiReadOrCallback(req, normalized)) return true;
  if (req.method === 'POST' && (lower === '/api/client-auth/pairing/redeem' || lower === '/api/client-auth/account-grant/redeem')) return true;
  if (lower === '/api/version' || lower === '/health') return true;
  if (lower.startsWith('/api/client-auth/')) return true;
  return false;
};

const requiresExternalRequestAuth = (req: Request, pathname: string) => {
  if (isExternalAuthExemptPath(req, pathname)) return false;
  const lower = pathname.toLowerCase();
  if (lower === '/api' || lower.startsWith('/api/')) return true;
  return lower.startsWith('/auth/follow-up-queue/')
    || lower === '/auth/url-token'
    || (req.method === 'GET' && lower === '/auth/session');
};

export const enforceCoreExternalRequestAuth = async ({
  req,
  res,
  next,
  tunnelAuthController,
  uiAuthController,
}: {
  req: AuthenticatedRequest;
  res: Response;
  next: NextFunction;
  tunnelAuthController: TunnelAuthController | null | undefined;
  uiAuthController: UiAuthController | null | undefined;
}) => {
  const pathname = requestPathname(req);
  const lower = pathname.toLowerCase();
  const managesPasskeys = (req.method === 'GET' && lower === '/api/passkeys')
    || ((req.method === 'PATCH' || req.method === 'DELETE') && /^\/api\/passkeys\/[^/]+$/.test(lower));
  if (managesPasskeys && (isPrivateRelayRequest(req) || isExternalScope(tunnelAuthController?.classifyRequestScope?.(req)))) {
    return res.status(403).json({ error: 'Passkey management is disabled for tunnel scope', tunnelLocked: true });
  }
  if (req.openchamberExternalAuthenticated === true) return next();

  if (isPrivateRelayRequest(req)) {
    if (req.method === 'POST' && (lower === '/api/client-auth/pairing/redeem' || lower === '/api/client-auth/account-grant/redeem')) {
      return next();
    }
    if (lower === '/health' || lower === '/api/version' || isRouteGatedApiRequest(req)) {
      return next();
    }
    const allowed = await runUiAuthGate({
      req,
      res,
      uiAuthController,
      gate: uiAuthController?.requireClientAuth,
      clientOnly: true,
      requireIdentity: true,
    });
    if (!allowed) {
      if (!res.headersSent && !uiAuthController?.requireClientAuth) {
        sendClientAuthRequired(res);
      }
      return;
    }
    req.openchamberRelayClientAuthenticated = true;
    req.openchamberExternalAuthenticated = true;
    return next();
  }

  if (!requiresExternalRequestAuth(req, pathname)) return next();
  const requestScope = tunnelAuthController?.classifyRequestScope
    ? tunnelAuthController.classifyRequestScope(req)
    : 'local';
  if (!isExternalScope(requestScope)) return next();

  const tunnelSession = tunnelAuthController?.getTunnelSessionFromRequest
    ? tunnelAuthController.getTunnelSessionFromRequest(req)
    : null;
  if (tunnelSession?.sessionId) {
    req.openchamberTunnelAuthenticated = true;
    req.openchamberTunnelSession = tunnelSession;
    req.openchamberAuthIdentity = createTunnelSessionNotificationAuth(
      tunnelSession.sessionId,
      tunnelSession.expiresAt,
    );
    req.openchamberExternalAuthenticated = true;
    return next();
  }

  if (tunnelAuthController?.hasHubBearer && await tunnelAuthController.hasHubBearer(req)) {
    req.openchamberExternalAuthenticated = true;
    return next();
  }

  if (uiAuthController?.enabled === true && lower === '/auth/session') {
    return next();
  }
  if (req.method === 'GET' && lower === '/auth/session' && !req.headers.authorization && uiAuthController && tunnelAuthController) {
    tunnelAuthController.clearTunnelSessionCookie(req, res);
    return sendSessionStatus(res, 401, { authenticated: false, locked: true, tunnelLocked: true, accountLogin: uiAuthController.accountLoginStatus() });
  }
  const clientOnly = uiAuthController?.enabled !== true;
  const gate = clientOnly ? uiAuthController?.requireClientAuth : uiAuthController?.requireAuth;
  const allowed = await runUiAuthGate({
    req,
    res,
    uiAuthController,
    gate,
    clientOnly,
    requireIdentity: true,
  });
  if (!allowed) {
    if (!res.headersSent && !gate) {
      sendClientAuthRequired(res);
    }
    return;
  }
  req.openchamberExternalAuthenticated = true;
  return next();
};
