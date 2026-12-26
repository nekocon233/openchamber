import { fetchWithOutboundProxy } from '../../outbound-proxy.js';
import { readOpenCodeCredentials } from '../../opencode/auth.js';
import type { LegacyAuthFile } from '../../opencode/auth.js';
import {
  normalizeAuthEntry,
  buildResult,
  toUsageWindow,
  asNonEmptyString,
  formatMoney,
  asObject
} from '../utils/index.js';
import { asKimiPayload, kimiUsageWindows } from './kimi-windows.js';

const MOONSHOT_BALANCE_URL = 'https://api.moonshot.ai/v1/users/me/balance';

export interface KimiDependencies {
  readAuth?: () => LegacyAuthFile | Promise<LegacyAuthFile>;
  fetchImpl?: typeof fetch;
}

export interface KimiDirectQuotaOptions {
  apiKey?: string | null | undefined;
  baseURL?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

const hasBalanceData = (value: unknown): value is { data?: unknown } => asObject(value) !== null;
const hasBalance = (value: unknown): value is { available_balance?: unknown } => asObject(value) !== null;
const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);
const hasAuthFields = (value: unknown): value is { key?: unknown; token?: unknown } => value != null;

const fetchMoonshotBalanceWindows = async (apiKey: string, fetchImpl: typeof fetch, refreshSignal?: AbortSignal) => {
  try {
    const timeout = AbortSignal.timeout(refreshSignal ? 5_000 : 15_000);
    const response = await fetchImpl(MOONSHOT_BALANCE_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: refreshSignal ? AbortSignal.any([refreshSignal, timeout]) : timeout
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    const data = hasBalanceData(payload) ? payload.data : null;
    const balance = hasBalance(data) ? data.available_balance : null;
    if (!isFiniteNumber(balance)) return null;
    return {
      credits_balance: toUsageWindow({
        usedPercent: null,
        windowSeconds: null,
        resetAt: null,
        valueLabel: `$${formatMoney(balance)}`
      })
    };
  } catch {
    return null;
  }
};

export const providerId = 'kimi-for-coding';
export const providerName = 'Kimi for Coding';
const aliases = ['kimi-code-plan-cn', 'kimi-for-coding', 'kimi', 'kimi-code-plan-global'];

export const isKimiCodingEndpoint = (baseURL: string): boolean => {
  try {
    const url = new URL(baseURL);
    return ['https://api.kimi.com', 'https://api.kimi.ai'].includes(url.origin)
      && url.pathname.replace(/\/$/, '') === '/coding'
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
};

const collectApiKeys = (auth: LegacyAuthFile) => {
  const keys: { apiKey: string; endpoint: string }[] = [];
  const seen = new Set<string>();
  for (const alias of aliases) {
    const rawEntry: unknown = normalizeAuthEntry(auth?.[alias] ?? null);
    const entry = hasAuthFields(rawEntry) ? rawEntry : null;
    const apiKey = asNonEmptyString(entry?.key) ?? asNonEmptyString(entry?.token);
    const endpoint = alias === 'kimi-code-plan-global'
      ? 'https://api.kimi.ai/coding/v1/usages'
      : 'https://api.kimi.com/coding/v1/usages';
    const identity = JSON.stringify([endpoint, apiKey]);
    if (apiKey && !seen.has(identity)) {
      seen.add(identity);
      keys.push({ apiKey, endpoint });
    }
  }
  return keys;
};

export const isConfigured = (auth: LegacyAuthFile) => collectApiKeys(auth).length > 0;

export const fetchKimiQuota = async ({ apiKey, baseURL = 'https://api.kimi.com/coding/', fetchImpl = fetchWithOutboundProxy }: KimiDirectQuotaOptions) => {
  if (!apiKey) {
    return buildResult({
      providerId,
      providerName,
      ok: false,
      configured: false,
      error: 'Not configured'
    });
  }

  try {
    if (!isKimiCodingEndpoint(baseURL)) throw new Error('Unsupported Kimi Coding endpoint');
    const endpoint = new URL(`${baseURL.replace(/\/$/, '')}/v1/usages`);
    const response = await fetchImpl(endpoint.href, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        const balanceWindows = await fetchMoonshotBalanceWindows(apiKey, fetchImpl);
        if (balanceWindows) {
          return buildResult({
            providerId,
            providerName,
            ok: true,
            configured: true,
            usage: { windows: balanceWindows }
          });
        }
      }
      return buildResult({
        providerId,
        providerName,
        ok: false,
        configured: true,
        error: `API error: ${response.status}`
      });
    }

    const rawPayload: unknown = await response.json();
    const windows = kimiUsageWindows(asKimiPayload(rawPayload));

    return buildResult({
      providerId,
      providerName,
      ok: true,
      configured: true,
      usage: { windows }
    });
  } catch (error) {
    return buildResult({
      providerId,
      providerName,
      ok: false,
      configured: true,
      error: error instanceof Error ? error.message : 'Request failed'
    });
  }
};

export const fetchQuota = async ({ readAuth = readOpenCodeCredentials, fetchImpl = fetchWithOutboundProxy }: KimiDependencies = {}) => {
  const apiKeys = collectApiKeys(await readAuth());

  if (apiKeys.length === 0) {
    return buildResult({
      providerId,
      providerName,
      ok: false,
      configured: false,
      error: 'Not configured'
    });
  }

  try {
    const refreshSignal = AbortSignal.timeout(25_000);
    let firstError: string | null = null;
    for (const { apiKey, endpoint } of apiKeys) {
      refreshSignal.throwIfAborted();
      const response = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        signal: AbortSignal.any([refreshSignal, AbortSignal.timeout(5_000)])
      });

      if (response.ok) {
        const windows = kimiUsageWindows(asKimiPayload(await response.json()));

        return buildResult({
          providerId,
          providerName,
          ok: true,
          configured: true,
          usage: { windows }
        });
      }

      if (response.status === 401 || response.status === 403) {
        const balanceWindows = await fetchMoonshotBalanceWindows(apiKey, fetchImpl, refreshSignal);
        if (balanceWindows) {
          return buildResult({
            providerId,
            providerName,
            ok: true,
            configured: true,
            usage: { windows: balanceWindows }
          });
        }
        firstError ??= `API error: ${response.status}`;
        continue;
      }

      return buildResult({
        providerId,
        providerName,
        ok: false,
        configured: true,
        error: `API error: ${response.status}`
      });
    }

    return buildResult({
      providerId,
      providerName,
      ok: false,
      configured: true,
      error: firstError ?? 'Request failed'
    });
  } catch (error) {
    return buildResult({
      providerId,
      providerName,
      ok: false,
      configured: true,
      error: error instanceof Error ? error.message : 'Request failed'
    });
  }
};
