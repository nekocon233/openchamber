import { fetchWithOutboundProxy } from '../../../outbound-proxy.js';

import { createHash } from 'crypto';
import { z } from 'zod';

import { buildResult, reportedNumber } from '../../utils/index.js';
import type { QuotaResult } from '../../utils/contracts.js';
import { readOpenCodeCredentials } from '../../../opencode/auth.js';
import type { LegacyAuthFile } from '../../../opencode/auth.js';
import { activeCooldown, clearCooldowns, startCooldown } from '../../utils/cooldown.js';
import { CLAUDE_ACCESS_EXPIRED_ERROR, CLAUDE_HOME_UNREADABLE_ERROR, CLAUDE_SESSION_EXPIRED_ERROR, claudeAccessState, claudeAccountSource, claudeLoginExpiry, findClaudeCredential, isClaudeConnected, readClaudeCredentialContext } from './auth.js';
import type { ClaudeCredential, ClaudeCredentialContext } from './auth.js';
import { createClaudeQuotaTracker } from './tracker.js';
import type { ClaudeQuotaResult, ClaudeQuotaTracker } from './tracker.js';
import { toClaudeUsage } from './transforms.js';

export const providerId = 'claude';
export const providerName = 'Claude';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA_HEADER = 'oauth-2025-04-20';
export const CLAUDE_COOLDOWN = { fallbackMs: 5 * 60 * 1000, maxMs: 60 * 60 * 1000 };
const RATE_LIMITED_ERROR = 'Rate limited. Retrying soon.';
const REQUEST_TIMEOUT_MS = 15_000;
const ACCOUNT_CHANGED_ERROR = 'Claude usage account changed. Refresh usage again.';

type PendingFetch = { context: ClaudeCredentialContext; promise: Promise<QuotaResult> };

const trackers = new Map<string, ClaudeQuotaTracker>();
const pendingFetches = new Map<string, PendingFetch>();
const activeFetchContexts = new Map<string, () => boolean>();

const accountOf = (credential: ClaudeCredential) => ({ accountLabel: credential.accountLabel ?? null, ...claudeAccountSource(credential) });

const withAccount = (result: ClaudeQuotaResult, credential: ClaudeCredential): ClaudeQuotaResult => {
  const { accountLabel, accountSource } = accountOf(credential);
  const withLabel = accountLabel ? { ...result, accountLabel } : result;
  return accountSource ? { ...withLabel, accountSource } : withLabel;
};

const failure = (error: string, { configured = true } = {}) =>
  buildResult({ providerId, providerName, ok: false, configured, error });

const sameSelection = (a: ClaudeCredentialContext, b: ClaudeCredentialContext) =>
  a.configDir === b.configDir && a.error === b.error;

const selectionOf = (context: ClaudeCredentialContext) =>
  createHash('sha256').update(JSON.stringify([context.configDir, context.error])).digest('hex').slice(0, 16);

const loginExpired = (credential: ClaudeCredential, context: ClaudeCredentialContext) => ({ ...failure(CLAUDE_SESSION_EXPIRED_ERROR), ...claudeLoginExpiry(credential, context) });

const accessExpired = async (tracker: ClaudeQuotaTracker, credential: ClaudeCredential) => {
  const kept = await tracker.readCachedQuota(() => credential).catch(() => null);
  const result = buildResult({
    providerId, providerName, ok: false, configured: true, error: CLAUDE_ACCESS_EXPIRED_ERROR,
    usage: kept?.usage ?? null, planLabel: credential.planLabel ?? kept?.planLabel, ...accountOf(credential),
  });
  return kept ? { ...result, fetchedAt: kept.fetchedAt } : result;
};

export const isConfigured = (auth: LegacyAuthFile) => {
  if (!isClaudeConnected(auth)) return false;
  const context = readClaudeCredentialContext();
  return Boolean(context.configDir || context.error || findClaudeCredential(auth, context));
};

const requestUsage = (accessToken: string, signal: AbortSignal, redirect: RequestRedirect = 'follow') => fetchWithOutboundProxy(USAGE_URL, {
  method: 'GET',
  redirect,
  headers: {
    Authorization: `Bearer ${accessToken}`,
    'anthropic-beta': OAUTH_BETA_HEADER
  },
  signal
});

const legacyAccountWindow = z.looseObject({ utilization: reportedNumber });
const accountAmount = z.looseObject({ amount_minor: reportedNumber.nullish() }).nullish();
const accountQuotaPayload = z.looseObject({
  limits: z.array(z.looseObject({ kind: z.string(), percent: z.unknown() }).refine(({ kind, percent }) =>
    !['session', 'weekly_all', 'weekly_scoped'].includes(kind) || reportedNumber.safeParse(percent).success)).nullish(),
  five_hour: legacyAccountWindow.nullish(),
  seven_day: legacyAccountWindow.nullish(),
  spend: z.looseObject({ enabled: z.boolean(), percent: reportedNumber.nullish(), used: accountAmount, limit: accountAmount }).nullish(),
}).refine((payload) => 'limits' in payload || 'five_hour' in payload || 'seven_day' in payload || 'spend' in payload);

export const readClaudeAccountUsage = async ({ accessToken }: { accessToken: string }, deadline: AbortSignal) => {
  const cooldown = activeCooldown(providerId, accessToken);
  if (cooldown) return { status: 'cooldown', ...cooldown } as const;
  const response = await requestUsage(accessToken, AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]), 'error');
  if (response.status === 401) return { status: 'expired' } as const;
  if (response.status === 403) return { status: 'unsupported' } as const;
  if (response.status === 429) return { status: 'cooldown', ...startCooldown(providerId, accessToken, response, CLAUDE_COOLDOWN) } as const;
  if (!response.ok) return { status: 'transient' } as const;
  const payload = accountQuotaPayload.safeParse(await response.json());
  if (!payload.success) return { status: 'transient' } as const;
  const usage = toClaudeUsage(payload.data);
  if (payload.data.spend?.enabled && !usage.windows.extra_usage) return { status: 'transient' } as const;
  return { status: 'fresh', usage, planLabel: null } as const;
};

const loadCurrentCredential = async (context = readClaudeCredentialContext()): Promise<ClaudeCredential | null> => {
  const auth = await readOpenCodeCredentials();
  if (!isClaudeConnected(auth) || context.error) return null;
  return findClaudeCredential(auth, context);
};

const bearerTokenFrom = (headers: HeadersInit | undefined): string | null => {
  if (!headers) return null;
  const authorization = new Headers(headers).get('authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  return authorization.slice('Bearer '.length) || null;
};

const trackerFor = (cacheScope: string): ClaudeQuotaTracker => {
  let tracker = trackers.get(cacheScope);
  if (!tracker) {
    tracker = createClaudeQuotaTracker({
      cacheScope,
      loadCredential: () => loadCurrentCredential(),
      fetchImpl: async (input, init) => {
        const token = bearerTokenFrom(init?.headers);
        const contextKey = token ? `${cacheScope}\0${token}` : cacheScope;
        const isCurrent = activeFetchContexts.get(contextKey);
        if (isCurrent && !isCurrent()) {
          throw new Error(ACCOUNT_CHANGED_ERROR);
        }
        const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
        const response = await fetchWithOutboundProxy(input, { ...init, signal });
        if (isCurrent && !isCurrent()) {
          throw new Error(ACCOUNT_CHANGED_ERROR);
        }
        if (response.status === 429 && token) {
          startCooldown(providerId, token, response, CLAUDE_COOLDOWN);
        }
        return response;
      },
    });
    trackers.set(cacheScope, tracker);
  }
  return tracker;
};

const fetchQuotaUncoalesced = async (
  cacheScope: string,
  context: ClaudeCredentialContext,
  isCurrent: () => boolean,
): Promise<QuotaResult> => {
  let auth: LegacyAuthFile;
  try {
    auth = await readOpenCodeCredentials();
  } catch (error) {
    return failure(error instanceof Error ? error.message : 'Request failed');
  }
  if (!isClaudeConnected(auth)) return failure('Not configured', { configured: false });
  if (context.error) return failure(context.error);
  const credential = findClaudeCredential(auth, context);
  if (!credential) {
    if (context.configDir) return failure(CLAUDE_HOME_UNREADABLE_ERROR);
    return failure('Not configured', { configured: false });
  }
  if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);

  const access = claudeAccessState(credential);
  if (access === 'renewable') return accessExpired(trackerFor(cacheScope), credential);
  if (access === 'login-expired') return loginExpired(credential, context);

  const tracker = trackerFor(cacheScope);
  const cooldown = activeCooldown(providerId, credential.accessToken);
  if (cooldown) {
    const cached = await tracker.readCachedQuota(() => credential).catch(() => null);
    if (cached?.usage) {
      return withAccount({
        ...cached,
        ok: false,
        error: RATE_LIMITED_ERROR,
        refresh: {
          state: 'rate-limited',
          sampledAt: cached.refresh?.sampledAt ?? null,
          nextAttemptAt: Math.max(cached.refresh?.nextAttemptAt ?? 0, cooldown.until),
        },
      }, credential);
    }
    return failure(RATE_LIMITED_ERROR);
  }

  const contextKey = `${cacheScope}\0${credential.accessToken}`;
  activeFetchContexts.set(contextKey, isCurrent);
  try {
    const result = await tracker.fetchQuota(() => credential);
    if (!isCurrent()) return failure(ACCOUNT_CHANGED_ERROR);
    if (result.error === CLAUDE_SESSION_EXPIRED_ERROR) return loginExpired(credential, context);
    return withAccount(result, credential);
  } finally {
    if (activeFetchContexts.get(contextKey) === isCurrent) {
      activeFetchContexts.delete(contextKey);
    }
  }
};

export const fetchQuota = (cacheScope = 'web'): Promise<QuotaResult> => {
  const context = readClaudeCredentialContext();
  const existing = pendingFetches.get(cacheScope);
  if (existing && sameSelection(existing.context, context)) return existing.promise;

  const selection = selectionOf(context);
  const isCurrent = () => pendingFetches.get(cacheScope) === pending && sameSelection(readClaudeCredentialContext(), context);
  const pending: PendingFetch = {
    context,
    promise: fetchQuotaUncoalesced(cacheScope, context, isCurrent)
      .then((result): QuotaResult => {
        const current = readClaudeCredentialContext();
        if (result.error === ACCOUNT_CHANGED_ERROR || !sameSelection(current, context)) {
          return { ...failure(ACCOUNT_CHANGED_ERROR), selection: selectionOf(current) };
        }
        return { ...result, selection };
      })
      .finally(() => {
        if (pendingFetches.get(cacheScope) === pending) pendingFetches.delete(cacheScope);
      }),
  };
  pendingFetches.set(cacheScope, pending);
  return pending.promise;
};

export const readCachedQuota = async (cacheScope = 'web'): Promise<ClaudeQuotaResult | null> => {
  const context = readClaudeCredentialContext();
  if (context.error) return null;
  const selection = selectionOf(context);
  const credential = await loadCurrentCredential(context);
  if (!credential) {
    return trackerFor(cacheScope).readCachedQuota(() => null);
  }
  const cached = await trackerFor(cacheScope).readCachedQuota(() => credential);
  return cached ? { ...withAccount(cached, credential), selection } : null;
};

export const forgetClaudeUsage = () => {
  for (const tracker of trackers.values()) tracker.forget();
  trackers.clear();
  clearCooldowns(providerId);
  pendingFetches.clear();
  activeFetchContexts.clear();
};

export const resetClaudeQuotaCache = () => {
  forgetClaudeUsage();
};
