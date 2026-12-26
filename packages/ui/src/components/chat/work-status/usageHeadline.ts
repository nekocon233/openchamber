import type { UsageProviderGroup, UsageLimitRow } from '@/components/usage/usageGroups';
import { openRouterSpendSelection } from '@/lib/quota/windowKeys';


/**
 * Quota provider ids mostly match OpenCode provider ids; these are the ones
 * that do not. Unmatched providers simply produce no headline.
 *
 * `claude-code` is the provider the opencode-claude integration registers, and
 * it bills against the same Claude subscription the `claude` quota reports.
 * The native CLI providers bill against their CLI's subscription the same way,
 * unless a managed connection gives them their own billing identity.
 * `kilocode` / `kilo-code` are the same Kilo Gateway account as `kilo`.
 */
const QUOTA_PROVIDER_ALIASES = new Map<string, string>([
  ['openai', 'codex'],
  ['chatgpt', 'codex'],
  ['anthropic', 'claude'],
  ['claude-agent', 'claude'],
  ['claude-code', 'claude'],
  ['claude-native', 'claude'],
  ['codex-native', 'codex'],
  ['antigravity-native', 'antigravity-cli'],
  ['gemini', 'google'],
  ['kilocode', 'kilo'],
  ['kilo-code', 'kilo'],
]);

const normalize = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase();

export const resolveQuotaProviderId = (modelProviderId: string | null | undefined, modelId?: string | null): string | null => {
  const normalized = normalize(modelProviderId);
  if (!normalized) return null;
  if (normalized === 'claude-native' && modelId?.startsWith('connection:')) {
    const connectionId = modelId.split(':')[1];
    return connectionId ? `kimi-claude:${connectionId}` : null;
  }
  return QUOTA_PROVIDER_ALIASES.get(normalized) ?? normalized;
};

type UsageHeadline = { group: UsageProviderGroup; row: UsageLimitRow };

const coversOnly = (group: UsageProviderGroup, providerId: string): boolean => (
  group.providers.length === 1 && normalize(group.providers[0]) === providerId
);

const isFinitePercent = (value: number | null): boolean => value !== null && Number.isFinite(value);

const hasMetric = (row: UsageLimitRow): boolean => {
  const { window } = row;
  return Boolean(window.value) || window.creditsUsed !== undefined || (window.valueLabel ?? null) !== null
    || isFinitePercent(window.usedPercent) || isFinitePercent(window.remainingPercent);
};

const pickGroupRow = (
  group: UsageProviderGroup,
  usable: (row: UsageLimitRow) => boolean = () => true,
  modelId?: string | null,
): UsageHeadline | null => {
  const groupRows = group.rows.filter(usable);
  if (groupRows.length === 0) return null;

  const providerRows = groupRows.filter((row) => !row.subtitle);
  let rows = providerRows.length > 0 ? providerRows : groupRows;
  if (normalize(group.providerId) === 'antigravity-cli') {
    const family = modelId?.startsWith('gemini-') ? 'Gemini'
      : modelId?.startsWith('claude-') || modelId?.startsWith('gpt-') ? 'Claude / GPT' : null;
    rows = rows.filter((row) => family !== null && row.subtitle === family);
    if (rows.length === 0) return null;
  }

  const windowRows = new Map(rows.filter((row) => row.key.startsWith('window-')).map((row) => [row.key.slice('window-'.length), row]));
  const openRouter = openRouterSpendSelection(group.providerId, Object.fromEntries([...windowRows].map(([key, row]) => [key, row.window])));
  const candidates = openRouter ? openRouter.capKeys.flatMap((key) => windowRows.get(key) ?? []) : rows;

  let best: UsageLimitRow | null = null;
  let bestSeconds = Number.POSITIVE_INFINITY;
  for (const row of candidates) {
    const seconds = row.window.windowSeconds;
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) continue;
    if (seconds < bestSeconds) {
      best = row;
      bestSeconds = seconds;
    }
  }

  return { group, row: best ?? candidates[0] ?? (openRouter ? windowRows.get(openRouter.fallbackKey) : undefined) ?? rows[0] };
};

export const pickUsageHeadline = (
  groups: readonly UsageProviderGroup[],
  modelProviderId: string | null | undefined,
  modelId?: string | null,
): UsageHeadline | null => {
  const quotaProviderId = resolveQuotaProviderId(modelProviderId, modelId);
  if (!quotaProviderId) return null;
  // Magpie chooses its upstream account at request time; its account list
  // cannot identify the account that will handle the composer's next turn.
  if (quotaProviderId === 'magpie') return null;

  const direct = groups.find((candidate) => normalize(candidate.providerId) === quotaProviderId);
  if (direct) return pickGroupRow(direct, undefined, modelId);

  if (quotaProviderId.startsWith('kimi-claude:')) return null;

  const providerId = normalize(modelProviderId);
  for (const candidate of groups) {
    if (!coversOnly(candidate, providerId)) continue;
    const headline = pickGroupRow(candidate, hasMetric, modelId);
    if (headline) return headline;
  }
  return null;
};

const remainingOf = (row: UsageLimitRow): number | null => {
  const { remainingPercent, usedPercent } = row.window;
  if (remainingPercent !== null && Number.isFinite(remainingPercent)) return remainingPercent;
  if (usedPercent !== null && Number.isFinite(usedPercent)) return 100 - usedPercent;
  return null;
};

export const pickProviderGlanceRow = (group: UsageProviderGroup): UsageLimitRow | null => {
  let tightest: UsageLimitRow | null = null;
  let tightestRemaining = Number.POSITIVE_INFINITY;
  for (const row of group.rows) {
    const remaining = remainingOf(row);
    if (remaining === null || remaining >= tightestRemaining) continue;
    tightest = row;
    tightestRemaining = remaining;
  }
  return tightest ?? pickGroupRow(group)?.row ?? null;
};
