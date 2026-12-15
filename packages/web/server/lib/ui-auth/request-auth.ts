import type { IncomingMessage } from 'node:http';
import type { Request } from '../shared/http-contracts.js';
import type { ClientInput } from '../client-auth/contracts.js';
import { canUseUrlAuthTokenForRequest, type UrlAuthScope } from './url-auth-paths.js';

export type AuthRequest = Pick<IncomingMessage, 'headers' | 'method' | 'url'>
  & Partial<Pick<Request, 'query' | 'originalUrl' | 'baseUrl' | 'path' | 'secure'>>;

export interface AuthInput extends ClientInput {
  password?: unknown;
  trustDevice?: unknown;
  issueClientToken?: unknown;
  clientLabel?: unknown;
  scope?: unknown;
}

export const isString = (value: unknown): value is string => typeof value === 'string';

export const getUrlAuthTokenFromRequest = (req: AuthRequest) => {
  const queryToken = req?.query?.oc_url_token;
  let token = Array.isArray(queryToken) ? queryToken[0] : queryToken;
  if (!isString(token) && req?.url !== undefined) {
    try {
      token = new URL(req.url, 'http://localhost').searchParams.get('oc_url_token') || undefined;
    } catch {
      token = undefined;
    }
  }
  if (isString(token) && token.trim()) return token.trim();
  return null;
};

const GUEST_URL_AUTH_SCOPE = /^guest:([a-z][a-z0-9-]*)$/;
const GUEST_SERVICE_WS_PATH = /^\/api\/guests\/[a-z][a-z0-9-]*\/service\/ws$/;

export const parseUrlAuthScope = (value: AuthInput['scope']): UrlAuthScope | null | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined || raw === null || raw === '') return null;
  if (!isString(raw)) return undefined;
  const match = raw.trim().match(GUEST_URL_AUTH_SCOPE);
  return match?.[1] !== undefined ? { kind: 'guest', id: match[1] } : undefined;
};

const isGuestServiceSocketUpgrade = (req: AuthRequest) => {
  const upgrade = req?.headers?.upgrade;
  const upgradeValue = Array.isArray(upgrade) ? upgrade[0] : upgrade;
  if (String(upgradeValue || '').toLowerCase() !== 'websocket') return false;
  const rawUrl = req?.originalUrl || req?.url;
  let pathname = req?.path || '';
  if (rawUrl) {
    try {
      pathname = new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      void 0;
    }
  }
  return GUEST_SERVICE_WS_PATH.test(pathname);
};

export const isUrlAuthPathAllowed = (req: AuthRequest, scope: UrlAuthScope | null = null) =>
  canUseUrlAuthTokenForRequest(req, scope) || (scope === null && isGuestServiceSocketUpgrade(req));

export const isUrlAuthScope = (value: unknown): value is UrlAuthScope =>
  value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'guest';
