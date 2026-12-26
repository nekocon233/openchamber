import type { ProviderResult, QuotaProviderId } from '@/types';
import { quotaProviderIds, type ExtensionQuotaProvider } from '@/lib/quota/extensionProviders';
import type { DesktopSettings } from '@/lib/desktop';
import type { QuotaMachineUnavailable } from '@/lib/quota/fetchQuota';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type QuotaMachine = string | null;

export interface QuotaScope {
  results: ProviderResult[];
  extensionProviders: ExtensionQuotaProvider[];
  loadedRuntimeKey: string | null;
  isLoading: boolean;
  isFetchingProvider: Record<string, boolean>;
  lastUpdated: number | null;
  error: string | null;
  refreshErrors: Partial<Record<QuotaProviderId, string>>;
  unavailable: QuotaMachineUnavailable | null;
}

export const EMPTY_SCOPE: QuotaScope = Object.freeze({
  results: [],
  extensionProviders: [],
  loadedRuntimeKey: null,
  isLoading: false,
  isFetchingProvider: {},
  lastUpdated: null,
  error: null,
  refreshErrors: {},
  unavailable: null,
});

export const quotaScopeKey = (machine: QuotaMachine, runtimeKey = getRuntimeKey()) => `${runtimeKey}\u0000${machine ?? ''}`;

export type ProviderRequest = {
  controller: AbortController;
  promise: Promise<boolean>;
  source: 'live' | 'cached';
};

export type NativeQuotaProvider = { id: QuotaProviderId; name: string; revision: number };

interface QuotaSettingsState {
  dropdownProvidersExplicit: boolean;
  displayMode: 'usage' | 'remaining';
  resetDisplay: 'absolute' | 'relative';
  dropdownProviderIds: QuotaProviderId[];
  savedDropdownProviderIds: string[] | null;
  selectedModels: Record<string, string[]>;
  expandedFamilies: Record<string, string[]>;
}

export interface QuotaStore extends QuotaSettingsState {
  scopes: Readonly<Record<string, QuotaScope>>;
  nativeProviders: NativeQuotaProvider[];
  nativeProviderError: string | null;
  results: ProviderResult[];
  extensionProviders: ExtensionQuotaProvider[];
  loadedRuntimeKey: string | null;
  isLoading: boolean;
  isFetchingProvider: Record<string, boolean>;
  lastUpdated: number | null;
  error: string | null;
  refreshErrors: Partial<Record<QuotaProviderId, string>>;
  selectedProviderId: QuotaProviderId | null;

  loadNativeProviders: (force?: boolean) => Promise<void>;
  refreshSelectedQuotas: (options?: { manual?: boolean; machine?: QuotaMachine }) => Promise<boolean>;
  invalidateProviderQuota: (providerId: QuotaProviderId, machine?: QuotaMachine) => void;
  loadCachedClaudeQuota: (machine?: QuotaMachine) => Promise<boolean>;
  orderDropdownProviders: (orderedIds: readonly string[]) => string[];
  setDropdownProviderIds: (providerIds: QuotaProviderId[]) => void;
  toggleModelSelected: (providerId: string, modelName: string) => void;
  loadSettings: () => Promise<void>;
  loadExtensionProviders: (machine?: QuotaMachine) => Promise<void>;
  fetchAllQuotas: (optionsOrMachine?: QuotaMachine | { manual?: boolean; machine?: QuotaMachine }) => Promise<void>;
  fetchQuotas: (providerIds: QuotaProviderId[], options?: { invalidate?: boolean; manual?: boolean; machine?: QuotaMachine }) => Promise<boolean>;
  fetchProviderQuota: (providerId: QuotaProviderId, invalidate?: boolean, machine?: QuotaMachine) => Promise<boolean>;
  setSelectedProvider: (providerId: QuotaProviderId | null) => void;
  setDisplayMode: (mode: 'usage' | 'remaining') => void;
  setResetDisplay: (display: 'absolute' | 'relative') => void;
  setProviderInDropdown: (providerId: QuotaProviderId, shown: boolean) => string[];
  setSelectedModels: (providerId: string, modelNames: string[]) => void;
  setExpandedFamilies: (providerId: string, familyIds: string[]) => void;
  toggleFamilyExpanded: (providerId: string, familyId: string) => void;
  applyDefaultSelections: (providerId: string, availableModels: string[]) => void;
  ensureLoadedForRuntime: (options?: { refresh?: boolean; allProviders?: boolean; visibleOnly?: boolean; machine?: QuotaMachine }) => Promise<void>;
  resetForRuntimeSwitch: () => void;
  refreshAfterCredentialChange: () => Promise<void>;
  reconcileClaudeSelection: (options: { changed: boolean }) => Promise<void>;
}

export type QuotaRequest =
  | { source: 'live'; providerId: QuotaProviderId; invalidate: boolean; machine: QuotaMachine }
  | { source: 'cached'; providerId: 'claude' | 'magpie'; machine: QuotaMachine };

export const providerIdsFor = (extensions: readonly ExtensionQuotaProvider[], native: readonly NativeQuotaProvider[]) => (
  [...quotaProviderIds(extensions), ...native.map((provider) => provider.id)]
);

export const resolveDropdownProviderIds = (saved: readonly string[] | null, known: readonly QuotaProviderId[]): QuotaProviderId[] => (
  saved === null
    ? [...known]
    : saved.filter((entry): entry is QuotaProviderId => known.some((id) => id === entry))
);

export const parseSettings = (
  data: DesktopSettings,
  extensionProviders: readonly ExtensionQuotaProvider[] = [],
  nativeProviders: readonly NativeQuotaProvider[] = [],
): QuotaSettingsState => {
  const savedDropdownProviderIds = data.usageDropdownProviders ?? null;
  return {
    dropdownProvidersExplicit: savedDropdownProviderIds !== null,
    displayMode: data.usageDisplayMode === 'remaining' ? 'remaining' : 'usage',
    resetDisplay: data.usageResetDisplay === 'relative' ? 'relative' : 'absolute',
    savedDropdownProviderIds,
    dropdownProviderIds: resolveDropdownProviderIds(savedDropdownProviderIds, providerIdsFor(extensionProviders, nativeProviders)),
    selectedModels: data.usageSelectedModels ?? {},
    expandedFamilies: data.usageExpandedFamilies ?? {},
  };
};

export const defaultQuotaSettings = (
  extensionProviders: readonly ExtensionQuotaProvider[] = [],
  nativeProviders: readonly NativeQuotaProvider[] = [],
): QuotaSettingsState => ({
  dropdownProvidersExplicit: false,
  displayMode: 'usage',
  resetDisplay: 'absolute',
  savedDropdownProviderIds: null,
  dropdownProviderIds: providerIdsFor(extensionProviders, nativeProviders),
  selectedModels: {},
  expandedFamilies: {},
});

export const quotaScopeOf = (state: Pick<QuotaStore, 'scopes'>, machine: QuotaMachine = null): QuotaScope => state.scopes[quotaScopeKey(machine)] ?? EMPTY_SCOPE;

export const quotaDropdownProviderIds = (
  state: Pick<QuotaStore, 'scopes' | 'savedDropdownProviderIds'> & Partial<Pick<QuotaStore, 'nativeProviders'>>,
  machine: QuotaMachine = null,
) => (
  resolveDropdownProviderIds(
    state.savedDropdownProviderIds,
    providerIdsFor(quotaScopeOf(state, machine).extensionProviders, machine === null ? (state.nativeProviders ?? []) : []),
  )
);

export const withLoginVerdict = (results: ProviderResult[], providerId: QuotaProviderId, loginExpired: ProviderResult['loginExpired']): ProviderResult[] => {
  if (results.every((entry) => entry.providerId !== providerId || entry.loginExpired === loginExpired)) return results;
  return results.map((entry) => {
    if (entry.providerId !== providerId) return entry;
    const { loginExpired: _previous, ...kept } = entry;
    return loginExpired ? { ...kept, loginExpired } : kept;
  });
};

export const savedOrDefaultDropdownProviderIds = (state: QuotaStore): readonly string[] => (
  state.savedDropdownProviderIds ?? [...new Set([
    ...providerIdsFor([], state.nativeProviders),
    ...Object.values(state.scopes).flatMap((scope) => quotaProviderIds(scope.extensionProviders)),
  ])]
);
