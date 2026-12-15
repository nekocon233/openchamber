import { type ConfigSlice, type DirectoryScopedConfig, type CurrentVariantSelection, type SetAgentOptions } from './types';
import {
    isUnchangedSelection,
    resolveVariantFromSelection,
    defaultModelVariant,
    findProviderModel,
    modelHasVariant,
    parseModelString,
    resolveInheritedDefaultVariant,
} from './selectionResolution';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSelectionStore } from '@/sync/selection-store';
import { useUIStore } from '@/stores/useUIStore';
import { modelVariantNames, configuredVariantForModel } from '@/lib/modelVariants';
import { resolveEffortChoice, readRememberedEffort } from '@/lib/modelEfforts';
import { findCatalogModel } from '@/lib/opencode/model';
import { fromDirectoryKey } from './directories';
import { getProjectDefaultsForConfigDirectory } from './projectDefaults';

export const createAgentSelection: ConfigSlice<'setAgent'> = (set, get) => ({
    setAgent: (agentName: string | undefined, options?: SetAgentOptions) => {
        const {
            agents,
            providers,
            settingsDefaultModel,
            currentProviderId,
            currentModelId,
            currentAgentName,
        } = get();
        const hadManualSelection = get().selectionSource === "manual";
        // The agent is a choice even when its model is inherited, so
        // it is recorded apart from `selectionSource`. Without it a
        // config reload resolves the default agent over this one.
        const agentSelectionSource = agentName ? "manual" as const : "auto" as const;

        // Only the write is skipped: the session memory and model
        // resolution below still run for an unchanged agent.
        if (!isUnchangedSelection(get(), { currentAgentName: agentName, agentSelectionSource })) {
            set((state) => {
                const directoryKey = state.activeDirectoryKey;
                const baseSnapshot: DirectoryScopedConfig = state.directoryScoped[directoryKey] ?? {
                    providers: state.providers,
                    agents: state.agents,
                    currentProviderId: state.currentProviderId,
                    currentModelId: state.currentModelId,
                    currentAgentName: state.currentAgentName,
                    selectedProviderId: state.selectedProviderId,
                    agentModelSelections: state.agentModelSelections,
                    defaultProviders: state.defaultProviders,
                };

                const nextSnapshot: DirectoryScopedConfig = {
                    ...baseSnapshot,
                    currentAgentName: agentName,
                    agentSelectionSource,
                };

                return {
                    currentAgentName: agentName,
                    agentSelectionSource,
                    directoryScoped: {
                        ...state.directoryScoped,
                        [directoryKey]: nextSnapshot,
                    },
                };
            });
        }

        if (agentName) {
            const { currentSessionId } = useSessionUIStore.getState();
            const selState = useSelectionStore.getState();

            if (currentSessionId) {
                selState.saveSessionAgentSelection(currentSessionId, agentName);
            }

            if (currentSessionId && useSessionUIStore.getState().isOpenChamberCreatedSession(currentSessionId)) {
                const existingAgentModel = selState.getAgentModelForSession(currentSessionId, agentName);
                if (!existingAgentModel) {
                    useSessionUIStore.getState().initializeNewOpenChamberSession(currentSessionId, agents);
                }
            }
        }

        if (agentName && !options?.keepModel) {
            const { currentSessionId } = useSessionUIStore.getState();

            // Writes the effort alongside the model, because the two are one
            // selection: leaving `currentVariantSelection` behind would let the
            // picker show one effort while sends carry another.
            const applyResolvedModelSelection = (
                providerId: string,
                modelId: string,
                variantSelection: CurrentVariantSelection,
                source: "auto" | "manual" = "manual",
            ) => {
                const variant = resolveVariantFromSelection(variantSelection);
                // Checked before `set()`: persist writes after every
                // `set()`, even one that returns the same state.
                const current = get();
                if (
                    current.currentProviderId === providerId
                    && current.currentModelId === modelId
                    && current.currentVariant === variant
                    && current.currentVariantSelection.override === variantSelection.override
                    && current.currentVariantSelection.inherited === variantSelection.inherited
                    && current.selectionSource === source
                ) {
                    return;
                }

                set((state) => {
                    const directoryKey = state.activeDirectoryKey;
                    const baseSnapshot: DirectoryScopedConfig = state.directoryScoped[directoryKey] ?? {
                        providers: state.providers,
                        agents: state.agents,
                        currentProviderId: state.currentProviderId,
                        currentModelId: state.currentModelId,
                        currentVariant: state.currentVariant,
                        currentAgentName: state.currentAgentName,
                        selectedProviderId: state.selectedProviderId,
                        agentModelSelections: state.agentModelSelections,
                        defaultProviders: state.defaultProviders,
                    };

                    const nextSnapshot: DirectoryScopedConfig = {
                        ...baseSnapshot,
                        currentProviderId: providerId,
                        currentModelId: modelId,
                        currentVariant: variant,
                        currentVariantSelection: variantSelection,
                        selectionSource: source,
                    };

                    return {
                        currentProviderId: providerId,
                        currentModelId: modelId,
                        currentVariant: variant,
                        currentVariantSelection: variantSelection,
                        selectionSource: source,
                        directoryScoped: {
                            ...state.directoryScoped,
                            [directoryKey]: nextSnapshot,
                        },
                    };
                });
            };

            const agent = agents.find((candidate) => candidate.name === agentName);

            const resolveVariantSelectionForModel = (
                providerId: string,
                modelId: string,
                includeSaved = true,
            ): CurrentVariantSelection => {
                const model = findProviderModel(providers, providerId, modelId);
                const variantOptions = model ? modelVariantNames(model) : undefined;
                if (variantOptions && variantOptions.length === 0) return { override: undefined, inherited: undefined };

                // A model the catalog does not list (Auto, or a stale
                // selection) cannot rule a variant out, so inherited
                // choices stand until a real model contradicts them.
                const isAvailable = (candidate: string | null | undefined): candidate is string => (
                    candidate !== null
                    && candidate !== undefined
                    && (!model || modelHasVariant(model, candidate))
                );

                // With neither the agent nor the settings naming a
                // level, the model uses its preferred default.
                const agentVariant = agent?.model?.providerID === providerId && agent.model.id === modelId
                    ? agent.model.variant
                    : undefined;
                const configuredVariant = get().getDefaultVariantForModel(providerId, modelId)
                    ?? configuredVariantForModel({ defaultModel: settingsDefaultModel, defaultVariant: get().settingsDefaultVariant, providerId, modelId, model });
                const inheritedDefault = resolveInheritedDefaultVariant({
                    ...getProjectDefaultsForConfigDirectory(fromDirectoryKey(get().activeDirectoryKey)),
                    settingsDefaultModel: get().settingsDefaultModel,
                    settingsDefaultVariant: get().settingsDefaultVariant,
                }, providerId, modelId);
                const configured = [agentVariant, configuredVariant];
                const remembered = readRememberedEffort(providerId, model?.modelID ?? modelId);
                const inherited = variantOptions
                    ? resolveEffortChoice(
                        [
                            ...configured,
                            remembered,
                            inheritedDefault,
                            model && configured.every((value) => value === undefined) && inheritedDefault === undefined
                                ? defaultModelVariant(model, modelId)
                                : undefined,
                        ],
                        variantOptions,
                    )
                    : [...configured, inheritedDefault].find(isAvailable) ?? remembered;
                if (!includeSaved) return { override: undefined, inherited };

                const savedVariant = currentSessionId
                    ? useSelectionStore.getState().getAgentModelVariantForSession(
                        currentSessionId,
                        agentName,
                        providerId,
                        modelId,
                    )
                    : undefined;
                // `null` is this session's explicit "Default"; it outranks
                // the agent and settings defaults just like a named effort.
                if (savedVariant === null || isAvailable(savedVariant)) {
                    return { override: savedVariant, inherited };
                }

                // While drafting there is no session record to read the choice
                // back from, and switching agent is not a change of effort:
                // keep the picker's choice for this same model, "Default"
                // (an explicit `null`) included.
                const liveSelection = get().currentVariantSelection;
                const sameModel = get().currentProviderId === providerId && get().currentModelId === modelId;
                if (!currentSessionId && sameModel && (liveSelection.override === null || isAvailable(liveSelection.override))) {
                    return { override: liveSelection.override, inherited };
                }

                return { override: undefined, inherited };
            };

            const livePick = currentSessionId ? useSelectionStore.getState().getSessionModelPick(currentSessionId) : null;
            const hasLiveSessionPick = Boolean(
                currentSessionId
                && livePick?.providerId === currentProviderId
                && livePick.modelId === currentModelId
            );
            if (hasLiveSessionPick && currentSessionId && currentAgentName && livePick) {
                useSelectionStore.getState().saveAgentModelForSession(currentSessionId, currentAgentName, livePick.providerId, livePick.modelId);
            }

            const targetPin = agent?.model?.providerID && agent.model.id ? agent.model : undefined;
            const targetPinListed = Boolean(targetPin && findCatalogModel(
                providers.find((provider) => provider.id === targetPin.providerID)?.models,
                targetPin.id,
            ));
            const pickKeepsModel = Boolean(options?.pick && useUIStore.getState().keepModelOnAgentSwitch);
            const keepsShownModel = pickKeepsModel && !targetPinListed && Boolean(currentProviderId && currentModelId);
            const appliesPinFirst = pickKeepsModel && targetPinListed;

            const keepShownModel = (): void => {
                const live = get();
                const { inherited } = resolveVariantSelectionForModel(currentProviderId, currentModelId, false);
                const liveOverride = live.currentVariantSelection.override;
                const override = liveOverride !== undefined
                    ? liveOverride
                    : resolveVariantFromSelection({ override: undefined, inherited }) === live.currentVariant
                        ? undefined
                        : live.currentVariant ?? null;
                applyResolvedModelSelection(currentProviderId, currentModelId, { override, inherited }, live.selectionSource);
                if (!currentSessionId) return;
                const selection = useSelectionStore.getState();
                selection.pickSessionModel(currentSessionId, currentProviderId, currentModelId);
                selection.saveSessionModelSelection(currentSessionId, currentProviderId, currentModelId);
                selection.saveAgentModelForSession(currentSessionId, agentName, currentProviderId, currentModelId);
                selection.saveAgentModelVariantForSession(currentSessionId, agentName, currentProviderId, currentModelId, override);
            };

            const resolveAgentModel = (): void => {
                if (keepsShownModel) {
                    keepShownModel();
                    return;
                }

                // A live unsent session model pick carries into an unpinned target agent,
                // along with its chosen effort override.
                if (hasLiveSessionPick && currentSessionId && !targetPinListed) {
                    const selection = useSelectionStore.getState();
                    selection.saveSessionModelSelection(currentSessionId, currentProviderId, currentModelId);
                    selection.saveAgentModelForSession(currentSessionId, agentName, currentProviderId, currentModelId);
                    const { override } = get().currentVariantSelection;
                    if (override !== undefined && agentName !== currentAgentName) {
                        const model = findProviderModel(providers, currentProviderId, currentModelId);
                        if (!model || override === null || modelHasVariant(model, override)) {
                            selection.saveAgentModelVariantForSession(currentSessionId, agentName, currentProviderId, currentModelId, override);
                        }
                    }
                    return;
                }

                if (currentSessionId && !appliesPinFirst) {
                    const existingAgentModel = useSelectionStore.getState().getAgentModelForSession(currentSessionId, agentName);
                    if (existingAgentModel) {
                        applyResolvedModelSelection(
                            existingAgentModel.providerId,
                            existingAgentModel.modelId,
                            resolveVariantSelectionForModel(existingAgentModel.providerId, existingAgentModel.modelId),
                            "manual",
                        );
                        return;
                    }
                }

                const agentModelSelection = agent?.model;
                if (agentModelSelection?.providerID && agentModelSelection?.id) {
                    const { providerID, id: modelID } = agentModelSelection;
                    const agentProvider = providers.find((provider) => provider.id === providerID);
                    const agentModel = findCatalogModel(agentProvider?.models, modelID);

                    if (agentModel) {
                        applyResolvedModelSelection(
                            providerID,
                            modelID,
                            resolveVariantSelectionForModel(providerID, modelID),
                            "auto",
                        );
                        if (appliesPinFirst && currentSessionId) {
                            useSelectionStore.getState().saveAgentModelForSession(currentSessionId, agentName, providerID, modelID);
                        }
                        return;
                    }
                }

                const prevAgent = agents.find((candidate) => candidate.name === currentAgentName);
                const prevAgentHasPinnedModel = Boolean(
                    prevAgent?.model?.providerID
                    && prevAgent?.model?.id
                    && prevAgent.model.providerID === currentProviderId
                    && prevAgent.model.id === currentModelId
                );
                const targetHasPinnedModel = Boolean(agent?.model?.providerID && agent?.model?.id);

                if (
                    !targetHasPinnedModel
                    && !prevAgentHasPinnedModel
                    && hadManualSelection
                    && currentProviderId
                    && currentModelId
                ) {
                    if (currentSessionId) {
                        const selection = useSelectionStore.getState();
                        selection.saveSessionModelSelection(currentSessionId, currentProviderId, currentModelId);
                        selection.saveAgentModelForSession(currentSessionId, agentName, currentProviderId, currentModelId);
                    }
                    return;
                }

                const scopeDefaultModel = currentSessionId
                    ? undefined
                    : getProjectDefaultsForConfigDirectory(fromDirectoryKey(get().activeDirectoryKey)).projectDefaultModel;
                for (const configuredModel of [scopeDefaultModel, settingsDefaultModel]) {
                    const parsed = configuredModel ? parseModelString(configuredModel) : null;
                    if (parsed) {
                        const settingsProvider = providers.find((p) => p.id === parsed.providerId);
                        if (findCatalogModel(settingsProvider?.models, parsed.modelId)) {
                            applyResolvedModelSelection(
                                parsed.providerId,
                                parsed.modelId,
                                resolveVariantSelectionForModel(parsed.providerId, parsed.modelId),
                                "auto",
                            );
                            return;
                        }
                    }
                }
            };

            resolveAgentModel();

            const { currentProviderId: nextProviderId, currentModelId: nextModelId } = get();
            if (currentSessionId && livePick && nextProviderId && nextModelId
                && (livePick.providerId !== nextProviderId || livePick.modelId !== nextModelId)) {
                const selection = useSelectionStore.getState();
                selection.captureSessionModelPickSettlement(currentSessionId, livePick.providerId, livePick.modelId)();
                selection.saveSessionModelSelection(currentSessionId, nextProviderId, nextModelId);
            }
        }
    },
});
