import { z } from 'zod';
import type { ProviderResult, QuotaProviderId, UsageLimitReset } from '@/types';
import { runtimeFetch } from '@/lib/runtime-fetch';

const trendCycleSchema = z.object({ start: z.number().nonnegative(), reset: z.number().nonnegative() })
  .refine(cycle => cycle.reset > cycle.start);

const magpieTrendSchema = z.object({
  points: z.array(z.object({ at: z.number().nonnegative(), left: z.number().min(0).max(100) })).min(1).max(96),
  cycle: trendCycleSchema.optional(),
  matchesSnapshot: z.boolean(),
}).refine(({ points, cycle }) => points.every((point, index) =>
  (points[index - 1]?.at ?? -Infinity) < point.at &&
  (!cycle || (cycle.start <= point.at && point.at < cycle.reset)),
));

const windowSchema = z.object({
  usedPercent: z.number().nullable(),
  remainingPercent: z.number().nullable(),
  windowSeconds: z.number().nullable(),
  resetAfterSeconds: z.number().nullable(),
  resetAt: z.number().nullable(),
  resetAtFormatted: z.string().nullable(),
  resetAfterFormatted: z.string().nullable(),
  valueLabel: z.string().nullable().optional(),
  value: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('requests'), count: z.number().finite().nonnegative() }),
    z.object({ kind: z.literal('remaining'), amount: z.number().finite(), used: z.number().finite().nonnegative().optional(), unit: z.string() }),
    z.object({ kind: z.literal('unlimited') }),
    z.object({ kind: z.literal('spend'), spent: z.number().finite().nonnegative().nullable(), limit: z.number().finite().positive().nullable() }),
  ]).optional(),
  creditsUsed: z.number().finite().nonnegative().optional(),
  credits: z.object({ used: z.number().finite().nonnegative(), limit: z.number().finite().positive(), remaining: z.number().finite().nonnegative().optional() }).optional(),
  magpieTrend: magpieTrendSchema.nullable().optional().catch(undefined),
  giftReset: z.object({ recordId: z.number(), expireAt: z.number(), grantType: z.string().optional() }).nullable().optional(),
});
const windowsSchema = z.record(z.string(), windowSchema);
const accountUsageSchema = z.object({
  accounts: z.array(z.object({
    providerId: z.string(),
    id: z.string(),
    integrationId: z.string().min(1).optional(),
    label: z.string(),
    status: z.enum(['fresh', 'expired', 'missing', 'unsupported', 'transient', 'cooldown']),
    retryAt: z.number().positive().optional(),
    reading: z.object({
      fetchedAt: z.number(),
      planLabel: z.string().nullable(),
      usage: z.object({
        windows: windowsSchema,
        models: z.record(z.string(), z.object({ windows: windowsSchema })).optional(),
      }),
    }).nullable(),
  })),
});

export type QuotaAccountUsage = z.infer<typeof accountUsageSchema>['accounts'][number];

export const fetchQuotaAccounts = async (providers: string, refresh: boolean, signal: AbortSignal, machine: string | null = null) => {
  const response = await runtimeFetch('/api/quota/accounts/usage', {
    query: { providers, refresh: refresh ? '1' : undefined },
    signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    directory: quotaDirectory(machine),
  });
  if (!response.ok) throw new Error('Account usage unavailable');
  return accountUsageSchema.parse(await response.json()).accounts;
};

const readableAccountsSchema = z.object({ readable: z.record(z.string(), z.number().int().nonnegative()) });

export const fetchReadableAccountCounts = async (providers: string, signal: AbortSignal) => {
  const response = await runtimeFetch('/api/quota/accounts/readable', { query: { providers }, signal });
  if (!response.ok) throw new Error('Account usage unavailable');
  return readableAccountsSchema.parse(await response.json()).readable;
};

const consoleBudgetsSchema = z.object({
  workspace: z.string().nullable(),
  budgets: z.array(z.object({
    id: z.string(),
    limit: z.number(),
    spent: z.number(),
    usedPercent: z.number(),
    reached: z.boolean(),
    resetsAt: z.number(),
    sharing: z.enum(['you', 'everyone', 'group']),
    perModel: z.boolean(),
    kind: z.enum(['all', 'vendors', 'price', 'models', 'each']),
    vendors: z.array(z.string()),
    models: z.array(z.string()),
    inputPriceAtLeast: z.number().nullable(),
  })),
});

const limitResetListSchema = z.object({
  limitResets: z.array(z.object({
    kind: z.enum(['session', 'weekly', 'model', 'general']),
    model: z.string().optional(),
    count: z.number().int().positive(),
    expiresAt: z.number().nullable(),
    spendable: z.boolean().optional(),
  })).catch([]),
  account: z.string().catch(''),
});

export type QuotaGiftResetType = 'FIVE_HOUR' | 'WEEK';

const PROVIDER_LIST_TIMEOUT_MS = 10_000;

export type QuotaMachineUnavailable = 'offline' | 'outdated' | 'forbidden';

export type ConfiguredQuotaProviders =
  | { kind: 'listed'; providers: ReadonlySet<string> }
  | { kind: 'unavailable'; reason: QuotaMachineUnavailable }
  | null;

export const quotaDirectory = (machine: string | null) => (machine ? `/nodes/${machine}@settings` : null);

const failureCodeSchema = z.object({ code: z.string() });

const machineUnavailable = async (response: Response): Promise<QuotaMachineUnavailable | null> => {
  const code = failureCodeSchema.safeParse(await response.json().catch(() => null)).data?.code;
  if (code === 'needs_update') return 'outdated';
  if (code === 'node_refused' || code === 'enterprise_mode' || code === 'host_only_route' || response.status === 401 || response.status === 403) return 'forbidden';
  if (code === 'node_unreachable' || code === 'node_not_found' || response.status === 503) return 'offline';
  return null;
};

export const fetchConfiguredQuotaProviders = async (machine: string | null, timeoutMs = PROVIDER_LIST_TIMEOUT_MS): Promise<ConfiguredQuotaProviders> => {
  const controller = new AbortController();
  const read = async (): Promise<ConfiguredQuotaProviders> => {
    const response = await runtimeFetch('/api/quota/providers', { signal: controller.signal, directory: quotaDirectory(machine) });
    if (!response.ok) {
      const reason = machine ? await machineUnavailable(response) : null;
      return reason ? { kind: 'unavailable', reason } : null;
    }
    return { kind: 'listed', providers: new Set(z.object({ providers: z.array(z.string()) }).parse(await response.json()).providers) };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([read().catch(() => null), deadline]);
  } finally {
    clearTimeout(timer);
  }
};

interface QuotaReadOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  manual?: boolean;
  machine?: string | null;
}

function requestQuota(providerId: QuotaProviderId, options: QuotaReadOptions, cached: false): Promise<ProviderResult>;
function requestQuota(providerId: 'claude', options: QuotaReadOptions, cached: true): Promise<ProviderResult | null>;
async function requestQuota(
  providerId: QuotaProviderId,
  { signal, manual = false, timeoutMs = providerId === 'magpie' && manual ? 40_000 : 30_000, machine = null }: QuotaReadOptions,
  cached: boolean,
): Promise<ProviderResult | null> {
  const controller = new AbortController();
  const abort = () => controller.abort(new DOMException('The operation was aborted.', 'AbortError'));
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException('Quota request timed out', 'TimeoutError')), timeoutMs);
  let rejectAborted: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    if (controller.signal.aborted) rejectAborted();
    else controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });
  const readResult = async () => {
    controller.signal.throwIfAborted();
    const refreshMagpie = providerId === 'magpie' && manual;
    const route = cached ? '/api/quota/claude/cached'
      : `/api/quota/${encodeURIComponent(providerId)}${refreshMagpie ? '/refresh' : ''}`;
    const response = await runtimeFetch(route, {
      ...(refreshMagpie ? { method: 'POST' } : {}),
      signal: controller.signal,
      directory: quotaDirectory(machine),
    });
    const payload = await response.json();
    if (!response.ok) {
      const failure = z.object({ error: z.string() }).safeParse(payload);
      throw new Error(failure.success ? failure.data.error : `Failed to fetch quota (${response.status})`);
    }
    const schema = z.object({
      providerId: z.literal(providerId),
      providerName: z.string(),
      ok: z.boolean(),
      configured: z.boolean(),
      availability: z.enum(['available', 'unsupported']).optional(),
      error: z.string().optional(),
      planLabel: z.string().nullable().optional(),
      accountLabel: z.string().nullable().optional(),
      accountSource: z.enum(['claude-code', 'claude-env', 'codex-cli']).optional(),
      selection: z.string().optional(),
      loginExpired: z.enum(['claude-code', 'opencode']).optional(),
      usage: z.object({
        windows: windowsSchema,
        models: z.record(z.string(), z.object({ windows: windowsSchema })).optional(),
        consoleBudgets: consoleBudgetsSchema.optional(),
        accounts: z.array(z.object({
          id: z.string(), providerId: z.string(), providerName: z.string(),
          accountLabel: z.string().nullable(), planLabel: z.string().nullable(),
          sampledAt: z.number().nullable(), error: z.string().nullable(),
          sharedBalance: z.string().optional(), windows: windowsSchema,
        })).optional(),
      }).nullable(),
      fetchedAt: z.number(),
      refresh: z.object({
        state: z.enum(['fresh', 'cached', 'rate-limited', 'error']),
        sampledAt: z.number().nonnegative().nullable(),
        nextAttemptAt: z.number().nonnegative(),
      }).optional(),
    });
    if (!cached) return schema.parse(payload);
    const parsed = schema.nullable().safeParse(payload);
    if (!parsed.success) throw new Error('Could not read saved Claude usage');
    return parsed.data;
  };
  try {
    return await Promise.race([readResult(), aborted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectAborted);
  }
}

export const fetchQuota = (providerId: QuotaProviderId, options: QuotaReadOptions = {}): Promise<ProviderResult> =>
  requestQuota(providerId, options, false);

/** Cache misses and unsupported older servers never fall back to a live query. */
export const readCachedClaudeQuota = (options: QuotaReadOptions = {}): Promise<ProviderResult | null> =>
  requestQuota('claude', options, true);

export class QuotaActionError extends Error {
  declare status: number;
  declare code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'QuotaActionError';
    this.status = status;
    this.code = code;
  }
}

type QuotaActionBody =
  | { recordId: number; resetType: QuotaGiftResetType; grantType: string | undefined }
  | (Pick<UsageLimitReset, 'kind' | 'model'> & { account: string });

const postQuotaAction = async (
  path: string,
  body: QuotaActionBody,
  errors: { timedOut: string; failed: string },
  { signal, timeoutMs, machine }: { signal?: AbortSignal; timeoutMs: number; machine: string | null },
): Promise<void> => {
  const controller = new AbortController();
  const abort = () => controller.abort(new DOMException('The operation was aborted.', 'AbortError'));
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException(errors.timedOut, 'TimeoutError')), timeoutMs);
  let rejectAborted: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    if (controller.signal.aborted) rejectAborted();
    else controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });
  const readResult = async () => {
    controller.signal.throwIfAborted();
    const response = await runtimeFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      directory: quotaDirectory(machine),
    });
    if (!response.ok) {
      const failure = z.object({ error: z.string(), code: z.string().optional() }).safeParse(await response.json().catch(() => null));
      throw new QuotaActionError(failure.success ? failure.data.error : `${errors.failed} (${response.status})`, response.status, failure.data?.code);
    }
    await response.json();
  };
  try {
    await Promise.race([readResult(), aborted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectAborted);
  }
};

export const activateGiftReset = (
  providerId: QuotaProviderId,
  recordId: number,
  resetType: QuotaGiftResetType,
  grantType?: string,
  { signal, timeoutMs = 30_000, machine = null }: { signal?: AbortSignal; timeoutMs?: number; machine?: string | null } = {},
): Promise<void> => postQuotaAction(
  `/api/quota/${encodeURIComponent(providerId)}/gift-reset/use`,
  { recordId, resetType, grantType },
  { timedOut: 'Gift reset request timed out', failed: 'Failed to activate gift reset' },
  { signal, timeoutMs, machine },
);

export const spendLimitReset = (
  providerId: QuotaProviderId,
  reset: Pick<UsageLimitReset, 'kind' | 'model'>,
  account: string,
  machine: string | null,
): Promise<void> => postQuotaAction(
  `/api/quota/${encodeURIComponent(providerId)}/limit-reset/use`,
  { kind: reset.kind, model: reset.model, account },
  { timedOut: 'The request timed out. Refresh usage to see whether the reset was used.', failed: 'Failed to use the limit reset' },
  { timeoutMs: 60_000, machine },
);

export type LimitResetList = { limitResets: UsageLimitReset[]; account: string };

export const fetchLimitResets = async (providerId: QuotaProviderId, { machine = null, signal }: { machine?: string | null; signal?: AbortSignal } = {}): Promise<LimitResetList> => {
  const response = await runtimeFetch(`/api/quota/${encodeURIComponent(providerId)}/limit-resets`, { signal, directory: quotaDirectory(machine) });
  if (!response.ok) {
    const failure = z.object({ error: z.string(), code: z.string().optional() }).safeParse(await response.json().catch(() => null));
    throw new QuotaActionError(failure.success ? failure.data.error : `Failed to read the limit resets (${response.status})`, response.status, failure.data?.code);
  }
  return limitResetListSchema.parse(await response.json());
};
