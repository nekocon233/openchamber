import type { NativeAgentModel } from '@/lib/native-agents/combinations';
import { parseModelIdentifier, parseModelSelection } from '@/lib/modelIdentifier';
import { type Model, findCatalogModel, type Agent, nativeModelAliasVariant } from '@/lib/opencode/model';
import { type ConfigStore, type CurrentVariantSelection, type DirectoryScopedConfig, type ProviderWithModelList, type ProviderModelSelection, type DefaultAgentModelSelection } from './types';
import { listModelVariantIds, modelVariantNames, preferredModelVariant } from '@/lib/modelVariants';
import { type EffortChoice, resolveEffortChoice, readRememberedEffort } from '@/lib/modelEfforts';
import { isAutoModel } from '@/lib/routing/autoModel';
import { selectAutoReady, useRoutingStore } from '@/stores/useRoutingStore';
import { useUIStore } from '@/stores/useUIStore';
import { type ModelRef } from '@/lib/settings/parsers';
import { isPrimaryMode } from '@/components/chat/mobileControlsUtils';
import { isUpstreamKey, nodeIdOfLocation, upstreamRootDirectory } from '@/lib/locations/location';
import { sharesModelCatalog } from '@/lib/locations/traits';
import { isAgentHidden } from '../useAgentsStore';

export const defaultModelVariant = (model: Model | undefined, modelId: string): EffortChoice => {
    if (!model) return undefined;
    const variants = listModelVariantIds(model.variants);
    return resolveEffortChoice([
        nativeModelAliasVariant(model, modelId),
        readRememberedEffort(model.providerID, model.modelID),
        preferredModelVariant(variants, model.providerID),
    ], variants);
};

const FALLBACK_PROVIDER_ID = "opencode";
const FALLBACK_MODEL_ID = "big-pickle";

export const resolveVariantFromSelection = (selection: CurrentVariantSelection): string | undefined => {
    if (selection.override === null) return undefined;
    const variant = selection.override ?? selection.inherited;
    return variant ?? undefined;
};

export const variantAfterResolve = (selection: CurrentVariantSelection | undefined, resolved: string | null | undefined): string | undefined => (
    selection?.override === undefined ? resolved ?? undefined : resolveVariantFromSelection(selection)
);

const SELECTION_FIELDS = ["currentProviderId", "currentModelId", "currentAgentName", "selectionSource", "agentSelectionSource"] as const;
type SelectionField = typeof SELECTION_FIELDS[number];

export const isUnchangedSelection = (
    state: Pick<ConfigStore, "activeDirectoryKey" | "directoryScoped" | SelectionField>,
    next: Partial<Pick<DirectoryScopedConfig, SelectionField>>,
): boolean => {
    const snapshot = state.directoryScoped[state.activeDirectoryKey];
    if (!snapshot) return false;
    return SELECTION_FIELDS.every((field) => !(field in next) || (next[field] === state[field] && next[field] === snapshot[field]));
};

export const variantResetForModelChange = (
    state: Pick<ConfigStore, "currentProviderId" | "currentModelId">,
    providerId: string,
    modelId: string,
): Partial<Pick<DirectoryScopedConfig, "currentVariant" | "currentVariantSelection">> => (
    state.currentProviderId === providerId && state.currentModelId === modelId
        ? {}
        : { currentVariant: undefined, currentVariantSelection: { override: undefined, inherited: undefined } }
);

export const parseModelString = (modelString: string): { providerId: string; modelId: string } | null => {
    return parseModelIdentifier(modelString);
};

export const normalizeOptionalString = (value: unknown): string | undefined => {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
};

export const findProviderModel = (
    providers: ProviderWithModelList[],
    providerId: string,
    modelId: string,
): Model | undefined => (
    findCatalogModel(providers.find((provider) => provider.id === providerId)?.models, modelId)
);

export const modelHasVariant = (model: Model | undefined, variant: string | null | undefined): boolean => (
    typeof variant === "string" && listModelVariantIds(model?.variants).includes(variant)
);


export const hasProviderModel = (
    providers: ProviderWithModelList[],
    providerId: string,
    modelId: string
): boolean => {
    if (isAutoModel(providerId, modelId)) {
        return selectAutoReady(useRoutingStore.getState());
    }
    const provider = providers.find((item) => item.id === providerId);
    if (!provider) {
        return false;
    }
    return findCatalogModel(provider.models, modelId) !== undefined;
};

export const isStaleAutoSelection = (settingsDefaultsLoaded: boolean, providerId?: string | null, modelId?: string | null): boolean => {
    if (!providerId || !modelId || !isAutoModel(providerId, modelId)) return false;
    if (!settingsDefaultsLoaded) return false;
    if (!useUIStore.getState().routingFeatureAvailable) return true;
    const routing = useRoutingStore.getState();
    return routing.loaded && !selectAutoReady(routing);
};


export const isMissingFromCatalog = (
    providers: ProviderWithModelList[],
    catalogLoaded: boolean,
    providerId: string,
    modelId: string,
): boolean => catalogLoaded
    && providers.length > 0
    && !isAutoModel(providerId, modelId)
    && !hasProviderModel(providers, providerId, modelId);

const isReplaceableChoice = (providers: ProviderWithModelList[], catalogLoaded: boolean, providerId: string, modelId: string): boolean => (
    isMissingFromCatalog(providers, catalogLoaded, providerId, modelId)
    && (providerId === FALLBACK_PROVIDER_ID || providers.some((provider) => provider.id !== FALLBACK_PROVIDER_ID))
);

type ConfiguredDefault = { model: string | undefined; variant: string | undefined; fallbackVariant?: string };

type ScopeAndSettingsDefaults = {
    projectDefaultModel?: string;
    projectDefaultVariant?: string;
    settingsDefaultModel?: string;
    settingsDefaultVariant?: string;
};

const isSameModel = (a: string | undefined, b: string | undefined): boolean => {
    const left = a ? parseModelString(a) : null;
    const right = b ? parseModelString(b) : null;
    return !!left && !!right && left.providerId === right.providerId && left.modelId === right.modelId;
};

export const scopeDefaultCandidates = (defaults: ScopeAndSettingsDefaults): ConfiguredDefault[] => [
    {
        model: defaults.projectDefaultModel,
        variant: defaults.projectDefaultVariant,
        fallbackVariant: !defaults.projectDefaultVariant && isSameModel(defaults.projectDefaultModel, defaults.settingsDefaultModel)
            ? defaults.settingsDefaultVariant
            : undefined,
    },
    { model: defaults.settingsDefaultModel, variant: defaults.settingsDefaultVariant },
];

export const inheritedDefaultsFor = (
    agents: Agent[],
    agentName: string | undefined,
    opencodeDefaultModel: string | undefined,
): ConfiguredDefault[] => {
    const pinned = agents.find((agent) => agent.name === agentName)?.model;
    const opencode = opencodeDefaultModel ? parseModelSelection(opencodeDefaultModel) : null;
    return [
        { model: pinned?.providerID && pinned.id ? `${pinned.providerID}/${pinned.id}` : undefined, variant: pinned?.variant },
        { model: opencode ? `${opencode.providerID}/${opencode.modelID}` : undefined, variant: opencode?.variant },
    ];
};

const pickConfiguredDefault = (
    providers: ProviderWithModelList[],
    catalogLoaded: boolean,
    candidates: ConfiguredDefault[],
    settingsDefaultsLoaded: boolean,
): { providerId: string; modelId: string; variant: string | undefined; fallbackVariant?: string } | null => {
    for (const candidate of candidates) {
        const parsed = candidate.model ? parseModelString(candidate.model) : null;
        if (!parsed || isStaleAutoSelection(settingsDefaultsLoaded, parsed.providerId, parsed.modelId)) continue;
        if (isReplaceableChoice(providers, catalogLoaded, parsed.providerId, parsed.modelId)) continue;
        return { ...parsed, variant: candidate.variant, fallbackVariant: candidate.fallbackVariant };
    }
    return null;
};

export const resolveProviderModelSelection = ({
    providers,
    catalogLoaded,
    currentProviderId,
    currentModelId,
    currentVariant,
    preserveCurrent = false,
    defaultCombinationMain,
    configuredDefaults,
    inheritedDefaults,
    allowFallback,
    fallbackPrefs,
}: {
    providers: ProviderWithModelList[];
    catalogLoaded: boolean;
    currentProviderId?: string;
    currentModelId?: string;
    currentVariant?: string;
    preserveCurrent?: boolean;
    defaultCombinationMain?: NativeAgentModel;
    configuredDefaults: ConfiguredDefault[];
    inheritedDefaults: ConfiguredDefault[];
    allowFallback: boolean;
    fallbackPrefs: FallbackModelPrefs;
}): ProviderModelSelection => {
    const resolveVariant = (providerId: string, modelId: string, variant?: string): string | undefined => {
        if (!variant) {
            return undefined;
        }

        return modelHasVariant(findProviderModel(providers, providerId, modelId), variant) ? variant : undefined;
    };

    const pickVariant = (selection: { providerId: string; modelId: string; variant?: string | null; fallbackVariant?: string }) => {
        const model = findProviderModel(providers, selection.providerId, selection.modelId);
        if (selection.variant === null) return null;
        if (selection.variant === undefined) {
            if (!model) return undefined;
            const variants = listModelVariantIds(model.variants);
            return resolveEffortChoice([
                nativeModelAliasVariant(model, selection.modelId),
                readRememberedEffort(model.providerID, model.modelID),
                selection.fallbackVariant,
                preferredModelVariant(variants, model.providerID),
            ], variants);
        }
        return model ? resolveVariant(selection.providerId, selection.modelId, selection.variant) : selection.variant;
    };

    const preserveManual = preserveCurrent && !isStaleAutoSelection(fallbackPrefs.settingsDefaultsLoaded, currentProviderId, currentModelId);
    if (!preserveManual && defaultCombinationMain) {
        return { providerId: defaultCombinationMain.model.providerID, modelId: defaultCombinationMain.model.modelID, variant: defaultCombinationMain.variant ?? null };
    }
    if (currentProviderId && currentModelId && (preserveManual || hasProviderModel(providers, currentProviderId, currentModelId))) {
        const model = findProviderModel(providers, currentProviderId, currentModelId);
        return {
            providerId: currentProviderId,
            modelId: currentModelId,
            variant: preserveCurrent
                ? currentVariant
                : currentVariant !== undefined
                    ? resolveVariant(currentProviderId, currentModelId, currentVariant)
                    : defaultModelVariant(model, currentModelId),
        };
    }

    const configured = pickConfiguredDefault(providers, catalogLoaded, configuredDefaults, fallbackPrefs.settingsDefaultsLoaded);
    if (configured) {
        if (!hasProviderModel(providers, configured.providerId, configured.modelId)) {
            return { providerId: configured.providerId, modelId: configured.modelId, variant: configured.variant };
        }
        return {
            providerId: configured.providerId,
            modelId: configured.modelId,
            variant: pickVariant(configured),
        };
    }

    if (!allowFallback) return null;
    const inherited = pickConfiguredDefault(providers, catalogLoaded, inheritedDefaults, fallbackPrefs.settingsDefaultsLoaded);
    if (inherited) {
        return {
            providerId: inherited.providerId,
            modelId: inherited.modelId,
            variant: pickVariant(inherited),
        };
    }
    const fallback = resolveLastSelectedModel(fallbackPrefs, providers, catalogLoaded)
        ?? firstNamedChoice([...configuredDefaults, ...inheritedDefaults], fallbackPrefs)
        ?? resolveFallbackModel(providers, fallbackPrefs.hiddenModels);
    if (!fallback) return null;
    return {
        ...fallback,
        variant: defaultModelVariant(findProviderModel(providers, fallback.providerId, fallback.modelId), fallback.modelId),
    };
};

type FallbackModelPrefs = {
    hiddenModels: readonly ModelRef[];
    lastSelectedModel: string | undefined;
    lastPickedHere: boolean;
    settingsDefaultsLoaded: boolean;
};

export const readFallbackModelPrefs = (settingsDefaultsLoaded: boolean, directory: string | null): FallbackModelPrefs => {
    const { hiddenModels, lastSelectedModel, lastSelectedModelOrigin: origin } = useUIStore.getState();
    const pickedOn = origin && origin.model === lastSelectedModel && isUpstreamKey(origin.upstream) ? origin.upstream : 'host';
    return {
        hiddenModels,
        lastSelectedModel,
        lastPickedHere: sharesModelCatalog(upstreamRootDirectory(pickedOn), directory),
        settingsDefaultsLoaded,
    };
};

const isModelHidden = (hiddenModels: readonly ModelRef[], providerId: string, modelId: string): boolean => hiddenModels.some(
    (hidden) => hidden.providerID === providerId && hidden.modelID === modelId,
);

const resolveLastSelectedModel = (
    { hiddenModels, lastSelectedModel, lastPickedHere, settingsDefaultsLoaded }: FallbackModelPrefs,
    providers: ProviderWithModelList[],
    catalogLoaded: boolean,
): { providerId: string; modelId: string } | null => {
    const parsed = lastSelectedModel ? parseModelString(lastSelectedModel) : null;
    if (!parsed) return null;
    if (isModelHidden(hiddenModels, parsed.providerId, parsed.modelId)) return null;
    if (isStaleAutoSelection(settingsDefaultsLoaded, parsed.providerId, parsed.modelId)) return null;
    if (isReplaceableChoice(providers, catalogLoaded, parsed.providerId, parsed.modelId)) return null;
    if (!lastPickedHere && !hasProviderModel(providers, parsed.providerId, parsed.modelId)) return null;
    return parsed;
};

const firstNamedChoice = (
    candidates: ConfiguredDefault[],
    { hiddenModels, lastSelectedModel, lastPickedHere, settingsDefaultsLoaded }: FallbackModelPrefs,
): { providerId: string; modelId: string } | null => {
    for (const { model } of candidates) {
        const parsed = model ? parseModelString(model) : null;
        if (parsed && !isStaleAutoSelection(settingsDefaultsLoaded, parsed.providerId, parsed.modelId)) return parsed;
    }
    const lastPick = lastSelectedModel && lastPickedHere ? parseModelString(lastSelectedModel) : null;
    const standing = lastPick && !isModelHidden(hiddenModels, lastPick.providerId, lastPick.modelId)
        && !isStaleAutoSelection(settingsDefaultsLoaded, lastPick.providerId, lastPick.modelId);
    return standing ? lastPick : null;
};

const resolveFallbackModel = (
    providers: ProviderWithModelList[],
    hiddenModels: readonly ModelRef[],
): { providerId: string; modelId: string } | null => {
    const isVisible = (providerId: string, modelId: string) => !isModelHidden(hiddenModels, providerId, modelId);

    const hasBigPickle = hasProviderModel(providers, FALLBACK_PROVIDER_ID, FALLBACK_MODEL_ID);
    if (hasBigPickle && isVisible(FALLBACK_PROVIDER_ID, FALLBACK_MODEL_ID)) {
        return { providerId: FALLBACK_PROVIDER_ID, modelId: FALLBACK_MODEL_ID };
    }
    for (const provider of providers) {
        const visibleModel = provider.models.find((model) => isVisible(provider.id, model.modelID));
        if (visibleModel) {
            return { providerId: provider.id, modelId: visibleModel.modelID };
        }
    }

    if (hasBigPickle) {
        return { providerId: FALLBACK_PROVIDER_ID, modelId: FALLBACK_MODEL_ID };
    }
    const firstProvider = providers[0];
    const firstModel = firstProvider?.models[0];
    if (firstProvider && firstModel) {
        return { providerId: firstProvider.id, modelId: firstModel.modelID };
    }
    return null;
};


export const resolveDefaultAgentModelSelection = ({
    directory,
    agents,
    providers,
    catalogLoaded,
    projectDefaultAgent,
    projectDefaultModel,
    projectDefaultAgentCombinationId,
    projectDefaultCombinationMain,
    projectDefaultVariant,
    settingsDefaultAgent,
    settingsDefaultModel,
    settingsDefaultAgentCombinationId,
    settingsDefaultCombinationMain,
    settingsDefaultVariant,
    opencodeDefaultAgent,
    opencodeDefaultModel,
    allowFallback = true,
    fallbackPrefs,
}: {
    directory?: string | null;
    agents: Agent[];
    providers: ProviderWithModelList[];
    catalogLoaded: boolean;
    projectDefaultAgent?: string;
    projectDefaultModel?: string;
    projectDefaultAgentCombinationId?: string;
    projectDefaultCombinationMain?: NativeAgentModel;
    projectDefaultVariant?: string;
    settingsDefaultAgent?: string;
    settingsDefaultModel?: string;
    settingsDefaultAgentCombinationId?: string;
    settingsDefaultCombinationMain?: NativeAgentModel;
    settingsDefaultVariant?: string;
    opencodeDefaultAgent?: string;
    opencodeDefaultModel?: string;
    allowFallback?: boolean;
    fallbackPrefs: FallbackModelPrefs;
}): DefaultAgentModelSelection => {
    const resolveVariant = (providerId: string, modelId: string, variant?: string): string | undefined => {
        if (!variant) {
            return undefined;
        }
        return modelHasVariant(findProviderModel(providers, providerId, modelId), variant) ? variant : undefined;
    };
    const primaryAgents = agents.filter((agent) => isPrimaryMode(agent.mode) && !isAgentHidden(agent));

    let resolvedAgent: Agent | undefined;
    if (projectDefaultAgent) {
        resolvedAgent = agents.find((agent) => agent.name === projectDefaultAgent);
    }
    if (!resolvedAgent && settingsDefaultAgent) {
        resolvedAgent = agents.find((agent) => agent.name === settingsDefaultAgent);
    }
    if (!resolvedAgent && opencodeDefaultAgent) {
        const candidate = agents.find((agent) => agent.name === opencodeDefaultAgent);
        if (candidate && isPrimaryMode(candidate.mode) && !isAgentHidden(candidate)) {
            resolvedAgent = candidate;
        }
    }
    if (!resolvedAgent) {
        const preferred = nodeIdOfLocation(directory) ? primaryAgents[0] : primaryAgents.find((agent) => agent.name === "build");
        resolvedAgent = preferred ?? primaryAgents[0] ?? agents[0];
    }

    const resolveAgentOrRememberedVariant = (includeModelDefault = false): EffortChoice => {
        if (!providerId || !modelId) return undefined;
        const model = findProviderModel(providers, providerId, modelId);
        if (!model) return undefined;
        const variants = modelVariantNames(model);
        if (variants.length === 0) return undefined;
        const agentVariant = resolvedAgent?.model?.providerID === providerId && resolvedAgent.model.id === modelId
            ? resolvedAgent.model.variant
            : undefined;
        return resolveEffortChoice([
            agentVariant,
            includeModelDefault && agentVariant === undefined
                ? defaultModelVariant(model, modelId)
                : readRememberedEffort(providerId, model.modelID),
        ], variants);
    };

    let providerId: string | undefined;
    let modelId: string | undefined;
    let variant: string | null | undefined;

    const combinationId = projectDefaultAgentCombinationId || (projectDefaultModel ? undefined : settingsDefaultAgentCombinationId);
    if (combinationId) {
        const main = projectDefaultAgentCombinationId ? projectDefaultCombinationMain : settingsDefaultCombinationMain;
        return { agentName: resolvedAgent?.name ?? projectDefaultAgent ?? settingsDefaultAgent,
            providerId: main?.model.providerID, modelId: main?.model.modelID, variant: main?.variant ?? null };
    }

    const configured = pickConfiguredDefault(providers, catalogLoaded, scopeDefaultCandidates({
        projectDefaultModel, projectDefaultVariant, settingsDefaultModel, settingsDefaultVariant,
    }), fallbackPrefs.settingsDefaultsLoaded);
    if (configured) {
        providerId = configured.providerId;
        modelId = configured.modelId;
        const model = findProviderModel(providers, configured.providerId, configured.modelId);
        variant = configured.variant !== undefined
            ? (model ? resolveVariant(configured.providerId, configured.modelId, configured.variant) : configured.variant)
            : resolveAgentOrRememberedVariant(false);
    }

    if (providerId || !allowFallback) {
        if (variant === undefined) {
            variant = resolveAgentOrRememberedVariant();
        }
        if (variant === undefined && providerId && modelId) {
            variant = resolveVariant(providerId, modelId, configured?.fallbackVariant);
        }
        if (variant === undefined) {
            variant = resolveAgentOrRememberedVariant(true);
        }
        return { agentName: resolvedAgent?.name ?? projectDefaultAgent ?? settingsDefaultAgent, providerId, modelId, variant };
    }

    const agentModel = resolvedAgent?.model;
    if (agentModel?.providerID && agentModel.id
        && !isReplaceableChoice(providers, catalogLoaded, agentModel.providerID, agentModel.id)) {
        providerId = agentModel.providerID;
        modelId = agentModel.id;
        const model = findProviderModel(providers, providerId, modelId);
        variant = agentModel.variant !== undefined
            ? (model ? resolveVariant(providerId, modelId, agentModel.variant) : agentModel.variant)
            : resolveAgentOrRememberedVariant(true);
    }

    if (!providerId && opencodeDefaultModel) {
        const parsed = parseModelSelection(opencodeDefaultModel);
        if (parsed && !isReplaceableChoice(providers, catalogLoaded, parsed.providerID, parsed.modelID)) {
            providerId = parsed.providerID;
            modelId = parsed.modelID;
            variant = parsed.variant !== undefined
                ? (hasProviderModel(providers, providerId, modelId)
                    ? resolveVariant(providerId, modelId, parsed.variant)
                    : parsed.variant)
                : resolveAgentOrRememberedVariant(true);
        }
    }

    if (!providerId) {
        const fallback = resolveLastSelectedModel(fallbackPrefs, providers, catalogLoaded)
            ?? firstNamedChoice([
                ...scopeDefaultCandidates({ projectDefaultModel, projectDefaultVariant, settingsDefaultModel, settingsDefaultVariant }),
                ...inheritedDefaultsFor(resolvedAgent ? [resolvedAgent] : [], resolvedAgent?.name, opencodeDefaultModel),
            ], fallbackPrefs)
            ?? resolveFallbackModel(providers, fallbackPrefs.hiddenModels);
        providerId = fallback?.providerId;
        modelId = fallback?.modelId;
        variant = resolveAgentOrRememberedVariant(true);
    }

    if (variant === undefined) {
        variant = resolveAgentOrRememberedVariant();
    }

    return { agentName: resolvedAgent?.name, providerId, modelId, variant };
};

export const resolveConfiguredDefaultVariant = (
    defaults: {
        projectDefaultModel?: string;
        projectDefaultVariant?: string;
        settingsDefaultModel?: string;
        settingsDefaultVariant?: string;
    },
    providerId: string,
    modelId: string,
): string | undefined => {
    const isThisModel = (model: string | undefined) => {
        const parsed = model ? parseModelString(model) : null;
        return parsed?.providerId === providerId && parsed.modelId === modelId;
    };
    if (isThisModel(defaults.projectDefaultModel)) return defaults.projectDefaultVariant;
    if (isThisModel(defaults.settingsDefaultModel)) return defaults.settingsDefaultVariant;
    return undefined;
};

export const resolveInheritedDefaultVariant = (
    defaults: ScopeAndSettingsDefaults,
    providerId: string,
    modelId: string,
): string | undefined => {
    const [scope] = scopeDefaultCandidates(defaults);
    const parsed = scope.model ? parseModelString(scope.model) : null;
    return parsed?.providerId === providerId && parsed.modelId === modelId ? scope.fallbackVariant : undefined;
};

export const resolveSelectionWithManualGuard = ({
    currentAgentName,
    currentProviderId,
    currentModelId,
    currentVariant,
    selectionSource,
    agentSelectionSource,
    resolvedAgentName,
    resolvedProviderId,
    resolvedModelId,
    resolvedVariant,
}: {
    currentAgentName: string | undefined;
    currentProviderId: string;
    currentModelId: string;
    currentVariant: string | undefined;
    selectionSource: "auto" | "manual";
    agentSelectionSource: "auto" | "manual";
    resolvedAgentName: string | undefined;
    resolvedProviderId: string | undefined;
    resolvedModelId: string | undefined;
    resolvedVariant: string | null | undefined;
}) => {
    const manualAgentName = currentAgentName;
    const manualModelValid = !!currentProviderId
        && !!currentModelId;
    const userOwnsSelection = selectionSource === "manual" || (agentSelectionSource === "manual" && !!manualAgentName);
    const preserveManual = userOwnsSelection && (!!manualAgentName || manualModelValid);

    return {
        agentName: preserveManual ? (manualAgentName ?? resolvedAgentName) : resolvedAgentName,
        providerId: preserveManual && manualModelValid ? currentProviderId : resolvedProviderId,
        modelId: preserveManual && manualModelValid ? currentModelId : resolvedModelId,
        variant: preserveManual && manualModelValid ? currentVariant : resolvedVariant,
        selectionSource: preserveManual && selectionSource === "manual" ? "manual" as const : "auto" as const,
    };
};
