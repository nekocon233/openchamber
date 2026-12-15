import type { NotificationAuth } from '../notifications/auth-runtime.js';
import { isString } from '../shared/object-guards.js';
import type { Request, RequestHandler, Response } from '../shared/http-contracts.js';
import type { createUiAuth } from '../ui-auth/ui-auth.js';
import type { createTunnelAuth } from '../tunnels/tunnel-auth.js';

type UiAuthController = ReturnType<typeof createUiAuth>;

type TunnelAuthController = ReturnType<typeof createTunnelAuth>;

export type AuthenticatedRequest = Request & {
  openchamberExternalAuthenticated?: boolean;
  openchamberRelayClientAuthenticated?: boolean;
  openchamberTunnelAuthenticated?: boolean;
  openchamberTunnelSession?: ReturnType<TunnelAuthController['getTunnelSessionFromRequest']>;
  openchamberAuthIdentity?: NotificationAuth | null;
};

export const isPrivateRelayRequest = (req: Request): boolean => {
  const value = req?.headers?.['x-openchamber-relay-connection'];
  if (Array.isArray(value)) return value.some((entry) => isString(entry) && entry.length > 0);
  return isString(value) && value.length > 0;
};

export const isExternalScope = (scope: string | undefined): boolean => scope === 'tunnel' || scope === 'unknown-public';

const sendClientAuthRequired = (res: Response) => (
  res.setHeader('Cache-Control', 'no-store'),
  res.status(401).json({ error: 'Client authentication required', locked: true, clientAuthRequired: true })
);

export const runUiAuthGate = async ({
  req,
  res,
  uiAuthController,
  gate,
  clientOnly = false,
  requireIdentity = false,
}: {
  req: AuthenticatedRequest;
  res: Response;
  uiAuthController: UiAuthController | null | undefined;
  gate: RequestHandler | undefined;
  clientOnly?: boolean;
  requireIdentity?: boolean;
}): Promise<boolean> => {
  if (!gate) return false;
  let allowed = false;
  await gate(req, res, () => {
    allowed = true;
  });
  if (!allowed || req.method === 'OPTIONS') return allowed;

  if (uiAuthController?.resolveChannelAuth) {
    const auth = await uiAuthController.resolveChannelAuth(req, res, {
      allowUrlToken: !clientOnly,
      allowSessionCreation: false,
      clientOnly,
    });
    if (!auth && requireIdentity) {
      sendClientAuthRequired(res);
      return false;
    }
    if (auth) req.openchamberAuthIdentity = auth;
  }
  return true;
};
