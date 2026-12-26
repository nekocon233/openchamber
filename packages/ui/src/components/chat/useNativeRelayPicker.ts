import React from 'react';

import { useNativeRelayCapabilities } from '@/hooks/useNativeRelayCapabilities';
import { useIsVSCodeRuntime, useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import {
  isUnifiedNativeSessionId,
  nativeBackendOfProviderId,
} from '@/lib/native-agents/ids';
import {
  isNativeRelayProviderId,
  isNativeRelayRunning,
  nativeRelayScopeKey,
  readNativeRelaySnapshot,
  selectRelayParticipants,
  useNativeRelaySelectionStore,
  type NativeRelayParticipant,
} from '@/lib/native-agents/relay';
import type { Session } from '@/lib/opencode/model';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionSelector } from '@/sync/sync-context';

const selectMetadata = (session: Session | undefined) => session?.metadata;

export interface RelaySingleModelCandidate {
  providerID: string;
  modelID: string;
  variant?: string;
  label?: string;
}

interface UseNativeRelayPickerOptions {
  enabled: boolean;
  sessionId: string | null;
  directory: string | null;
  blockedBySpace?: boolean;
  currentSingleModel?: RelaySingleModelCandidate | null;
}

export const useNativeRelayPicker = ({
  enabled,
  sessionId,
  directory,
  blockedBySpace = false,
  currentSingleModel = null,
}: UseNativeRelayPickerOptions) => {
  const { nativeAgents } = useRuntimeAPIs();
  const enterprise = useEnterpriseMode();
  const isVSCode = useIsVSCodeRuntime();
  const runtimeKey = getRuntimeKey();
  const draftId = useSessionUIStore((state) => (
    enabled && !sessionId && state.newSessionDraft.open ? state.newSessionDraft.draftId : undefined
  ));
  const scopeKey = enabled ? nativeRelayScopeKey(runtimeKey, sessionId, draftId, directory) : null;
  const participants = useNativeRelaySelectionStore(
    React.useMemo(() => selectRelayParticipants(scopeKey), [scopeKey]),
  );
  const metadata = useSessionSelector(
    enabled && sessionId && isUnifiedNativeSessionId(sessionId) ? sessionId : undefined,
    directory ?? undefined,
    selectMetadata,
  );
  const serverSnapshot = readNativeRelaySnapshot(metadata);

  const eligibleScope = enabled
    && nativeAgents.supported
    && !enterprise
    && !isVSCode
    && !blockedBySpace
    && (!sessionId || isUnifiedNativeSessionId(sessionId));

  const relayBackends = useNativeRelayCapabilities(eligibleScope);
  const canMultiSelect = eligibleScope && relayBackends.length > 0 && scopeKey !== null;

  const isEligibleProvider = React.useCallback((providerID: string): boolean => {
    if (!canMultiSelect || !isNativeRelayProviderId(providerID)) return false;
    const backend = nativeBackendOfProviderId(providerID);
    return backend !== null && relayBackends.includes(backend);
  }, [canMultiSelect, relayBackends]);

  const findIndex = React.useCallback((providerID: string, modelID: string): number => (
    participants.findIndex((entry) => entry.model.providerID === providerID && entry.model.modelID === modelID)
  ), [participants]);

  const toggleModel = React.useCallback((input: RelaySingleModelCandidate) => {
    if (!scopeKey || !isEligibleProvider(input.providerID) || !isNativeRelayProviderId(input.providerID)) return;
    const store = useNativeRelaySelectionStore.getState();
    const current = store.byScope[scopeKey] ?? [];
    const existingIndex = current.findIndex((entry) => (
      entry.model.providerID === input.providerID && entry.model.modelID === input.modelID
    ));
    if (existingIndex >= 0) {
      store.removeParticipant(scopeKey, existingIndex);
      return;
    }
    const nextItem: NativeRelayParticipant = {
      model: { providerID: input.providerID, modelID: input.modelID },
    };
    if (input.variant) nextItem.variant = input.variant;
    if (input.label) nextItem.label = input.label;

    if (
      current.length === 0
      && currentSingleModel
      && isEligibleProvider(currentSingleModel.providerID)
      && isNativeRelayProviderId(currentSingleModel.providerID)
      && !(currentSingleModel.providerID === input.providerID && currentSingleModel.modelID === input.modelID)
    ) {
      const seed: NativeRelayParticipant = {
        model: { providerID: currentSingleModel.providerID, modelID: currentSingleModel.modelID },
      };
      if (currentSingleModel.variant) seed.variant = currentSingleModel.variant;
      if (currentSingleModel.label) seed.label = currentSingleModel.label;
      store.setParticipants(scopeKey, [seed, nextItem]);
      return;
    }
    store.toggleParticipant(scopeKey, nextItem);
  }, [currentSingleModel, isEligibleProvider, scopeKey]);

  const removeAt = React.useCallback((index: number) => {
    if (!scopeKey) return;
    useNativeRelaySelectionStore.getState().removeParticipant(scopeKey, index);
  }, [scopeKey]);

  const clear = React.useCallback(() => {
    if (!scopeKey) return;
    useNativeRelaySelectionStore.getState().clearScope(scopeKey);
  }, [scopeKey]);

  const updateVariant = React.useCallback((providerID: string, modelID: string, variant: string | undefined) => {
    if (!scopeKey) return;
    const index = findIndex(providerID, modelID);
    if (index >= 0) {
      useNativeRelaySelectionStore.getState().updateParticipantVariant(scopeKey, index, variant);
    }
  }, [findIndex, scopeKey]);

  const runningParticipants = serverSnapshot && isNativeRelayRunning(serverSnapshot.status)
    ? serverSnapshot.participants
    : [];
  const activeLineup = participants.length >= 2 ? participants : runningParticipants;

  return {
    scopeKey,
    canMultiSelect,
    isEligibleProvider,
    participants,
    activeLineup,
    isMultiSelectActive: participants.length >= 2,
    isPlanLocked: participants.length >= 2 || Boolean(serverSnapshot && isNativeRelayRunning(serverSnapshot.status)),
    serverSnapshot,
    findIndex,
    toggleModel,
    removeAt,
    clear,
    updateVariant,
  };
};
