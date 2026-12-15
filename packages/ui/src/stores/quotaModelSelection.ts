import type { StoreApi } from 'zustand';
import type { QuotaProviderId } from '@/types';
import { getDefaultModels } from '@/lib/quota/model-families';
import { updateDesktopSettings } from '@/lib/persistence';
import type { QuotaStore } from './quotaStoreState';

export const createQuotaModelSelectionActions = (
  set: StoreApi<QuotaStore>['setState'],
  get: StoreApi<QuotaStore>['getState'],
): Pick<QuotaStore, 'setSelectedModels' | 'toggleModelSelected' | 'setExpandedFamilies' | 'toggleFamilyExpanded' | 'applyDefaultSelections'> => ({
  setSelectedModels: (providerId, modelNames) => {
    set((state) => ({
      selectedModels: { ...state.selectedModels, [providerId]: modelNames }
    }));
  },

  toggleModelSelected: (providerId, modelName) => {
    set((state) => {
      const currentSelected = state.selectedModels[providerId] ?? [];
      const isSelected = currentSelected.includes(modelName);
      const nextSelected = isSelected
        ? currentSelected.filter((m) => m !== modelName)
        : [...currentSelected, modelName];
      return {
        selectedModels: { ...state.selectedModels, [providerId]: nextSelected }
      };
    });
  },

  setExpandedFamilies: (providerId, familyIds) => {
    set((state) => ({
      expandedFamilies: { ...state.expandedFamilies, [providerId]: familyIds }
    }));
    void updateDesktopSettings({ usageExpandedFamilies: get().expandedFamilies });
  },

  toggleFamilyExpanded: (providerId, familyId) => {
    set((state) => {
      const currentExpanded = state.expandedFamilies[providerId] ?? [];
      const isExpanded = currentExpanded.includes(familyId);
      const nextExpanded = isExpanded
        ? currentExpanded.filter((id) => id !== familyId)
        : [...currentExpanded, familyId];
      return {
        expandedFamilies: { ...state.expandedFamilies, [providerId]: nextExpanded }
      };
    });
    void updateDesktopSettings({ usageExpandedFamilies: get().expandedFamilies });
  },

  applyDefaultSelections: (providerId, availableModels) => {
    const state = get();
    if ((state.selectedModels[providerId]?.length ?? 0) > 0) return;

    const defaults = getDefaultModels(providerId as QuotaProviderId, availableModels);
    if (defaults.length === 0) return;

    set((s) => ({
      selectedModels: { ...s.selectedModels, [providerId]: defaults },
    }));
    void updateDesktopSettings({ usageSelectedModels: get().selectedModels });
  },
});
