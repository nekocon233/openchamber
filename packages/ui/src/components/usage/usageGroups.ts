import React from 'react';
import { useI18n } from '@/lib/i18n';
import { formatWindowLabel } from '@/lib/quota';
import { getDisplayModelName } from '@/lib/quota/model-families';
import { formatQuotaRefreshStatus } from '@/lib/quota/refreshStatus';
import { formatMagpieError } from '@/lib/quota/magpie';
import { useQuotaDropdownProviderIds, useQuotaProviders, useQuotaScope, useQuotaStore, type QuotaMachine } from '@/stores/useQuotaStore';
import type { ProviderResult, QuotaProviderId, UsageWindow } from '@/types';
import type { QuotaAccount } from '@/types/quota';
import { selectVisibleModelEntries } from './usageModelSelection';

export type UsageLimitRow = {
  key: string;
  label: string;
  subtitle?: string;
  window: UsageWindow;
};

export type UsageProviderGroup = {
  providerId: QuotaProviderId;
  providerName: string;
  planLabel?: string | null;
  accountLabel?: string | null;
  accountSource?: ProviderResult['accountSource'];
  providers: string[];
  rows: UsageLimitRow[];
  accounts?: QuotaAccount[];
  /** Provider-level message: a fetch error, or "nothing reported". */
  status: string | null;
  staleSince: number | null;
  loginExpired: ProviderResult['loginExpired'] | null;
};

export function usageRows(
  providerId: QuotaProviderId,
  usage: ProviderResult['usage'] | undefined,
  selectedModels: readonly string[],
): UsageLimitRow[] {
  const rows = Object.entries(usage?.windows ?? {}).map(([label, window]): UsageLimitRow =>
    ({ key: `window-${label}`, label: formatWindowLabel(label), window }),
  );
  const modelEntries = Object.entries(usage?.models ?? {});
  for (const [modelName, modelUsage] of selectVisibleModelEntries(providerId, modelEntries, selectedModels)) {
    const entries = Object.entries(modelUsage.windows ?? {});
    if (entries.length === 0) continue;
    const visibleWindows = providerId === 'antigravity-cli' ? entries : entries.slice(0, 1);
    for (const [label, window] of visibleWindows) {
      rows.push({
        key: `model-${modelName}-${label}`,
        label: formatWindowLabel(label),
        subtitle: getDisplayModelName(modelName),
        window,
      });
    }
  }
  return rows;
}

/**
 * Quota windows grouped by provider, shaped for the compact usage list.
 *
 * Used by desktop and mobile work status to select providers, filter model
 * rows and report provider-level status.
 *
 * Include selected, configured providers and first-load failures whose
 * configuration is still unknown. Confirmed unconfigured providers stay hidden.
 * Providers follow the saved list's order, which Work status lets people drag.
 */
export const useUsageProviderGroups = (machine: QuotaMachine = null): UsageProviderGroup[] => {
  const { t } = useI18n();
  const quotaResults = useQuotaScope(machine, (scope) => scope.results);
  const nativeProviders = useQuotaStore((state) => state.nativeProviders);
  const refreshErrors = useQuotaScope(machine, (scope) => scope.refreshErrors);
  const dropdownProviderIds = useQuotaDropdownProviderIds(machine);
  const selectedQuotaModels = useQuotaStore((state) => state.selectedModels);
  const providers = useQuotaProviders(machine);

  return React.useMemo<UsageProviderGroup[]>(() => {
    const scopedNativeProviders = machine === null ? nativeProviders : [];
    const resultsByProvider = new Map(quotaResults.map((result) => [result.providerId, result]));
    const seenProviderIds = new Set<QuotaProviderId>();
    const allProviders = [
      ...providers.map((provider) => (
        provider.id === 'kimi-for-coding' && scopedNativeProviders.length > 0 && !provider.name.endsWith(' / OpenCode')
          ? { ...provider, name: `${provider.name} / OpenCode` }
          : provider
      )),
      ...scopedNativeProviders,
    ].filter((provider) => {
      if (seenProviderIds.has(provider.id)) return false;
      seenProviderIds.add(provider.id);
      return true;
    });
    const providerById = new Map(allProviders.map((provider) => [provider.id, provider]));
    return dropdownProviderIds.flatMap((id) => providerById.get(id) ?? [])
      .filter((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        return result?.configured === true || (!result && (providerMeta.id === 'claude' || Boolean(refreshErrors[providerMeta.id])));
      })
      .map((providerMeta) => {
        const result = resultsByProvider.get(providerMeta.id);
        const rows = usageRows(providerMeta.id, result?.usage, selectedQuotaModels[providerMeta.id] ?? []);
        const refreshError = refreshErrors[providerMeta.id];
        let status = formatQuotaRefreshStatus(result, t, refreshError);
        if (!status) {
          if (refreshError && providerMeta.id === 'magpie') {
            status = formatMagpieError(refreshError, t);
          } else if (refreshError) {
            status = result?.usage
              ? t('header.services.usageRefreshFailedStale', { error: refreshError })
              : refreshError;
          } else if (!result?.ok && result?.error) {
            status = result.error;
          } else if (rows.length === 0 && providerMeta.id !== 'claude' && providerMeta.id !== 'magpie') {
            status = t('header.services.noRateLimitsReported');
          }
        }

        return {
          providerId: providerMeta.id,
          providerName: providerMeta.name,
          planLabel: result?.planLabel,
          accountLabel: result?.accountLabel,
          accountSource: result?.accountSource,
          providers: 'providers' in providerMeta ? providerMeta.providers ?? [] : [],
          rows,
          accounts: result?.usage?.accounts,
          status,
          staleSince: providerMeta.id === 'claude' && refreshError && result?.usage && rows.length > 0 ? result.fetchedAt : null,
          loginExpired: result?.loginExpired ?? null,
        };
      });
  }, [dropdownProviderIds, machine, nativeProviders, providers, quotaResults, refreshErrors, selectedQuotaModels, t]);
};
