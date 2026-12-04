import React from 'react';

import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { getRuntimeEndpointGeneration } from '@/lib/runtime-switch';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

export function useKeepAllProjectPanels() {
  const enabled = useUIStore(state => state.showAllWorkspaceProjects);
  const { sourceControl } = useRuntimeAPIs();
  const supportsAcrossReferences = Boolean(sourceControl.referencesAcross);

  React.useLayoutEffect(() => {
    if (!enabled) return;
    const directory = () => normalizeContextPanelDirectoryKey(resolveEffectiveDirectory() ?? '');
    let previousDirectory = directory();
    let previousGeneration = getRuntimeEndpointGeneration();
    const followDirectory = () => {
      const next = directory();
      const generation = getRuntimeEndpointGeneration();
      const from = previousDirectory;
      const sameRuntime = generation === previousGeneration;
      previousDirectory = next;
      previousGeneration = generation;
      if (sameRuntime && from && next && from !== next) {
        useUIStore.getState().retainAllProjectPanels(from, next, supportsAcrossReferences);
      }
    };
    const unsubscribeDirectory = useDirectoryStore.subscribe((state, previous) => {
      if (state.currentDirectory !== previous.currentDirectory) followDirectory();
    });
    const unsubscribeSession = useSessionUIStore.subscribe((state, previous) => {
      const draft = state.newSessionDraft;
      const prior = previous.newSessionDraft;
      if (state.currentSessionId !== previous.currentSessionId
        || state.currentSessionDirectory !== previous.currentSessionDirectory
        || draft.open !== prior.open || draft.target !== prior.target
        || draft.directoryOverride !== prior.directoryOverride
        || draft.bootstrapPendingDirectory !== prior.bootstrapPendingDirectory
        || draft.preparedChatDirectory !== prior.preparedChatDirectory) followDirectory();
    });
    return () => {
      unsubscribeDirectory();
      unsubscribeSession();
    };
  }, [enabled, supportsAcrossReferences]);
}
