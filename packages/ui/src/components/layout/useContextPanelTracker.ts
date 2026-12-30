import React from 'react';

import { useRepositoryReferenceProvider } from '@/components/references/referenceSources';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useI18n } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useChangeRequestTerm } from '@/lib/source-control/providers/registry';
import type { ContextPanelTab } from '@/stores/ui/types';
import { useUIStore } from '@/stores/useUIStore';
import type { TranslateFn } from './contextPanelTabs';

export function useContextPanelTracker(directory: string, activeTab: ContextPanelTab | null): TranslateFn {
  const { t } = useI18n();
  const { sourceControl } = useRuntimeAPIs();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects);
  const trackerDirectory = showAllProjects && sourceControl.referencesAcross && activeTab?.mode === 'pr'
    ? activeTab.targetDirectory ?? directory
    : directory;
  const term = useChangeRequestTerm(useRepositoryReferenceProvider(trackerDirectory || null));
  return React.useCallback<TranslateFn>((key, params) => t(changeRequestCopy(key, term), params), [t, term]);
}
