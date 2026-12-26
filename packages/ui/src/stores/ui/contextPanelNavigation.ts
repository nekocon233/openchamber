import { useWorkflowPanelStore } from '@/lib/workflows/panel-selection';
import { openMobileWorkspaceAfterLeave } from '@/lib/mobileWorkspaceTabs';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { shownContextModes, CONTEXT_ZONES, getZoneView, resolveZoneActiveTab, withZoneView, getDefaultContextZone, type ContextZone } from '@/lib/workspace/zones';
import type { ContextPanelDirectoryState, UIStoreSlice } from './types';
import { normalizeDirectoryPath, isTrackerBranchTab } from './contextTabs';
import { touchContextPanelState, clampContextPanelRoots } from './contextPanelState';

export const createContextPanelNavigation: UIStoreSlice<'retainAllProjectPanels' | 'openWorkflowRunInPanel'> = (set, get) => ({
  retainAllProjectPanels: (from, to, supportsAcrossReferences) => {
    set((state) => {
      const source = state.contextPanelByDirectory[from];
      if (!source || !state.showAllWorkspaceProjects || !to || from === to) return state;
      const placement = state.contextSurfaceZones;
      const defaultZone = getDefaultContextZone(state.workspaceLayout);
      let destination: ContextPanelDirectoryState | undefined;
      let expanded: ContextZone | undefined;
      for (const zone of CONTEXT_ZONES) {
        const view = getZoneView(source, zone);
        const tab = view.isOpen ? resolveZoneActiveTab(source, placement, zone, defaultZone) : null;
        if (!tab || !(tab.mode === 'notes' || tab.mode === 'ci'
          || ((tab.mode === 'pr' || tab.mode === 'issues') && supportsAcrossReferences))) continue;

        const panel = destination ?? touchContextPanelState(state.contextPanelByDirectory[to], placement, defaultZone);
        const branch = tab.mode === 'pr' && tab.targetPath ? source.tabs.find(isTrackerBranchTab) : undefined;
        const incoming = (branch ? [branch, tab] : [tab]).map(entry => {
          const target = entry.targetDirectory ?? from;
          return entry.mode === 'notes' ? entry : { ...entry, targetDirectory: target === to ? null : target };
        });
        const tabs = panel.tabs.map(entry => incoming.find(moved => moved.id === entry.id) ?? entry);
        tabs.push(...incoming.filter(moved => !panel.tabs.some(entry => entry.id === moved.id)));
        destination = withZoneView({
          ...panel,
          tabs,
          widthByMode: { ...panel.widthByMode, [tab.mode]: source.widthByMode[tab.mode] },
          heightByMode: { ...panel.heightByMode, [tab.mode]: source.heightByMode[tab.mode] },
        }, zone, { ...view, activeTabId: tab.id });
        if (view.expanded) expanded = zone;
      }
      if (!destination) return state;
      if (expanded) {
        for (const zone of CONTEXT_ZONES) {
          if (zone !== expanded && getZoneView(destination, zone).expanded) {
            destination = withZoneView(destination, zone, { expanded: false });
          }
        }
      }
      return {
        contextPanelByDirectory: clampContextPanelRoots({ ...state.contextPanelByDirectory, [to]: destination }, 20),
      };
    });
  },

  openWorkflowRunInPanel: async (directory, selectionKey, runId, scope, revalidate) => {
    const key = normalizeDirectoryPath(directory.trim());
    if (!key) return false;
    const opening = get().isMobile ? openMobileWorkspaceAfterLeave({ tab: 'workflows' }, revalidate) : null;
    if (opening) {
      if (!await opening) return 'cancelled';
    } else {
      if (isMobileSurfaceRuntime()) return false;
      get().openContextPanelTab(directory, { mode: 'workflows' });
      const state = get();
      if (!shownContextModes(state.contextPanelByDirectory[key], state.contextSurfaceZones, getDefaultContextZone(state.workspaceLayout)).has('workflows')) return false;
    }
    const workflow = useWorkflowPanelStore.getState();
    workflow.select(selectionKey, runId);
    workflow.reveal(scope);
    return true;
  },
});
