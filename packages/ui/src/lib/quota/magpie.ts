import type { I18nKey } from '@/lib/i18n';
import type { MagpieQuotaTrend, UsageWindow } from '@/types/quota';

const errors = new Map<string, I18nKey>([
  ['MAGPIE_NOT_CONFIGURED', 'quota.magpie.error.notConfigured'],
  ['MAGPIE_SETTINGS_INVALID', 'quota.magpie.error.settings'],
  ['MAGPIE_UNAVAILABLE', 'quota.magpie.error.unavailable'],
  ['MAGPIE_FORBIDDEN', 'quota.magpie.error.forbidden'],
  ['MAGPIE_REQUEST_FAILED', 'quota.magpie.error.request'],
  ['MAGPIE_QUOTA_STALE', 'quota.magpie.error.stale'],
  ['MAGPIE_AGY_SIGN_IN_RENEWAL', 'quota.magpie.error.agySignInRenewal'],
  ['MAGPIE_INVALID_RESPONSE', 'quota.magpie.error.invalid'],
  ['MAGPIE_TIMEOUT', 'quota.magpie.error.timeout'],
]);

export const formatMagpieError = (error: string, t: (key: I18nKey) => string): string => {
  const key = errors.get(error);
  return key ? t(key) : error;
};

const FIVE_HOURS_SECONDS = 5 * 3600;
const FIVE_HOUR_NAMES = new Set(['5h', '5 hour', '5-hour', '5 hours', 'five_hour', '5 小时', '5 小時', '5小时', '5小時']);
const WINDOW_LENGTH = /^(\d+)[\s-]*(h|hours?|小时|小時|d|days?|天|日)$/i;
const HOUR_UNIT = /^(h|hour|小)/i;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NAMED_LENGTHS = new Map([['weekly', 7 * DAY_MS], ['daily', DAY_MS]]);

const isFiveHourRow = (name: string, { windowSeconds, magpieTrend }: Pick<UsageWindow, 'windowSeconds' | 'magpieTrend'>): boolean => {
  const fiveHourRow = windowSeconds === null
    ? name.split(' · ').some(part => FIVE_HOUR_NAMES.has(part.trim().toLowerCase()))
    : windowSeconds === FIVE_HOURS_SECONDS;
  const cycle = magpieTrend?.cycle;
  return fiveHourRow || (cycle !== undefined && cycle.reset - cycle.start === FIVE_HOURS_SECONDS * 1000);
};

export function isHiddenMagpieWorkStatusWindow(providerId: string, name: string): boolean {
  if (providerId !== 'agy-cli') return false;
  const pool = name.split(' · ')[0]?.trim().toLowerCase() ?? '';
  return pool === 'claude & gpt';
}

export function magpieWorkStatusTrend(
  name: string,
  window: Pick<UsageWindow, 'windowSeconds' | 'magpieTrend'>,
): MagpieQuotaTrend | null | undefined {
  return isFiveHourRow(name, window) ? undefined : window.magpieTrend;
}

export const magpieDisplayPercent = (left: number, showRemaining: boolean): number =>
  showRemaining ? left : 100 - left;

export type MagpiePaceCycle = NonNullable<MagpieQuotaTrend['cycle']>;

export function magpieReferenceLeft(cycle: MagpiePaceCycle, at: number) {
  return 100 * (cycle.reset - at) / (cycle.reset - cycle.start);
}

export const magpiePaceDifference = (reference: number, left: number): number =>
  Number((reference - left).toFixed(10));

const windowLengthMs = (name: string, windowSeconds: number | null): number | null => {
  if (windowSeconds !== null) return windowSeconds * 1000;
  for (const part of name.split(' · ')) {
    const word = part.trim().toLowerCase();
    const match = WINDOW_LENGTH.exec(word);
    if (match?.[1] && match[2]) return Number(match[1]) * (HOUR_UNIT.test(match[2]) ? HOUR_MS : DAY_MS);
    const named = NAMED_LENGTHS.get(word);
    if (named) return named;
  }
  return null;
};

export function magpiePaceCycle(
  name: string,
  { windowSeconds, resetAt, magpieTrend }: Pick<UsageWindow, 'windowSeconds' | 'resetAt' | 'magpieTrend'>,
): MagpiePaceCycle | null {
  const recorded = magpieTrend?.cycle;
  const length = windowLengthMs(name, windowSeconds) ?? (recorded ? recorded.reset - recorded.start : null);
  return length && resetAt !== null ? { start: resetAt - length, reset: resetAt } : null;
}

export function magpieWorkStatusPaceCycle(
  name: string,
  window: Pick<UsageWindow, 'windowSeconds' | 'magpieTrend' | 'resetAt'>,
): MagpiePaceCycle | null {
  const cycle = magpiePaceCycle(name, window);
  return cycle && !isFiveHourRow(name, window) && cycle.reset - cycle.start !== FIVE_HOURS_SECONDS * 1000 ? cycle : null;
}

export function magpieQuotaPaceDeadlines(cycle: MagpiePaceCycle | null, left: number | null): number[] {
  if (!cycle || left === null) return [];
  const evenAt = cycle.reset - (cycle.reset - cycle.start) * (left / 100);
  return evenAt < cycle.reset ? [evenAt, Math.floor(evenAt) + 1, cycle.reset] : [cycle.reset];
}

export function magpieQuotaComparison(cycle: MagpiePaceCycle | null, left: number | null, now: number) {
  if (!cycle || left === null || now >= cycle.reset) return null;
  const referenceLeft = magpieReferenceLeft(cycle, Math.max(now, cycle.start));
  return { referenceLeft, difference: magpiePaceDifference(referenceLeft, left) };
}
