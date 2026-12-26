import { z } from 'zod';
import { carryShownSurfaces, contextPanelsSchema } from '@/lib/contextWindow/layoutState';
import { CONTEXT_SURFACES } from '@/lib/surfaces/registry';
import { isContextPanelMode, isPluginContextPanelMode, type ContextPanelMode } from '@/lib/surfaces/modes';
import {
  getDefaultContextZone, CONTEXT_ZONES,
  getZoneView,
  resolveZoneActiveTab,
  shownContextModes,
  withZoneView,
  zoneOfMode,
  zonePlacementSchema,
  type ContextZone, type DefaultContextZone,
  type ContextZonePlacement,
} from '@/lib/workspace/zones';
import type { ContextPanelDirectoryState, UIStore } from './types';
import { closeContextPanelTabs, upsertContextPanelTab, withoutForeignComparisons } from './contextPanelState';

type ContextPanels = Record<string, ContextPanelDirectoryState>;

export type SharedContextPanels = {
  open: ContextPanelMode[];
  remembered: { byDirectory: ContextPanels; placement: ContextZonePlacement };
};

type SharedState = Pick<UIStore, 'sharedContextPanels' | 'contextSurfaceZones' | 'workspaceLayout'>;
type ShownPatch = Partial<Pick<UIStore, 'sharedContextPanels' | 'sharedPanelsFollowedChat'>>;

export const canShareContextPanel = (mode: ContextPanelMode): boolean => (
  isPluginContextPanelMode(mode) || (mode !== 'chat' && CONTEXT_SURFACES.some((surface) => surface.mode === mode))
);

export const sharedContextPanelsSchema = z.object({
  open: z.array(z.string().catch('')).catch([]).transform((modes) => modes.filter(isContextPanelMode).filter(canShareContextPanel)),
  remembered: z.object({
    byDirectory: contextPanelsSchema,
    placement: zonePlacementSchema,
  }),
}).nullable().catch(null);

const lastOpenedPerZone = (open: readonly ContextPanelMode[], placement: ContextZonePlacement, defaultZone: DefaultContextZone): ContextPanelMode[] => (
  open.filter((mode, index) => !open.slice(index + 1).some((later) => zoneOfMode(placement, later, defaultZone) === zoneOfMode(placement, mode, defaultZone)))
);

export const sharedPanelInZone = (
  shared: SharedContextPanels,
  placement: ContextZonePlacement,
  zone: ContextZone, defaultZone: DefaultContextZone,
): ContextPanelMode | undefined => shared.open.filter((mode) => zoneOfMode(placement, mode, defaultZone) === zone).at(-1);

export const startSharingPanels = (
  byDirectory: ContextPanels,
  placement: ContextZonePlacement,
  directory: string, defaultZone: DefaultContextZone,
): SharedContextPanels => ({
  open: [...shownContextModes(byDirectory[directory], placement, defaultZone)].filter(canShareContextPanel),
  remembered: { byDirectory: withoutForeignComparisons(byDirectory), placement },
});

export const sharedPanelShown = (state: SharedState, mode: ContextPanelMode): ShownPatch => {
  const { sharedContextPanels: shared, contextSurfaceZones: placement } = state;
  if (!shared) return {};
  if (shared.open.includes(mode) || !canShareContextPanel(mode)) return { sharedPanelsFollowedChat: false };
  return { sharedPanelsFollowedChat: false, sharedContextPanels: { ...shared, open: lastOpenedPerZone([...shared.open, mode], placement, getDefaultContextZone(state.workspaceLayout)) } };
};

export const sharedPanelClosed = (state: SharedState, mode: ContextPanelMode): Partial<SharedState> => {
  const { sharedContextPanels: shared } = state;
  if (!shared?.open.includes(mode)) return {};
  return { sharedContextPanels: { ...shared, open: shared.open.filter((other) => other !== mode) } };
};

export const sharedPanelMoved = (state: SharedState, mode: ContextPanelMode, placement: ContextZonePlacement): Partial<SharedState> => {
  const { sharedContextPanels: shared } = state;
  if (!shared?.open.includes(mode)) return {};
  return { sharedContextPanels: { ...shared, open: lastOpenedPerZone([...shared.open.filter((other) => other !== mode), mode], placement, getDefaultContextZone(state.workspaceLayout)) } };
};

const showSurface = (
  panel: ContextPanelDirectoryState,
  mode: ContextPanelMode,
  placement: ContextZonePlacement,
  defaultZone: DefaultContextZone,
): ContextPanelDirectoryState => {
  const tabs = panel.tabs.filter((tab) => tab.mode === mode);
  if (tabs.length === 0) return upsertContextPanelTab(panel, { mode }, placement, defaultZone);
  const recent = tabs.reduce((best, tab) => (tab.touchedAt >= best.touchedAt ? tab : best));
  return withZoneView(panel, zoneOfMode(placement, mode, defaultZone), { isOpen: true, activeTabId: recent.id });
};

export const sharedPanelsAfterRailMove = (
  state: SharedState & Pick<UIStore, 'contextPanelByDirectory'>,
  placement: ContextZonePlacement,
): Partial<Pick<UIStore, 'sharedContextPanels' | 'contextPanelByDirectory'>> => {
  const { sharedContextPanels: shared, contextSurfaceZones: before } = state;
  if (!shared) return {};
  const defaultZone = getDefaultContextZone(state.workspaceLayout);
  const open = lastOpenedPerZone(shared.open, placement, defaultZone);
  const carried = carryShownSurfaces(state.contextPanelByDirectory, before, placement, defaultZone);
  return {
    sharedContextPanels: { ...shared, open },
    contextPanelByDirectory: Object.fromEntries(Object.entries(carried).map(([directory, panel]) => {
      const shown = shownContextModes(state.contextPanelByDirectory[directory], before, defaultZone);
      return [directory, open.filter((mode) => shown.has(mode)).reduce((next, mode) => showSurface(next, mode, placement, defaultZone), panel)];
    })),
  };
};

export const restoreRememberedPanels = (
  state: Pick<UIStore, 'contextPanelByDirectory' | 'contextSurfaceZones' | 'agentWorkflowToolEnabled' | 'workspaceLayout'>,
  { remembered }: SharedContextPanels,
): UIStore['contextPanelByDirectory'] => {
  const placement = state.contextSurfaceZones;
  const restored = { ...state.contextPanelByDirectory };
  const defaultZone = getDefaultContextZone(state.workspaceLayout);
  for (const [directory, saved] of Object.entries(carryShownSurfaces(remembered.byDirectory, remembered.placement, placement, defaultZone))) {
    const retired = state.agentWorkflowToolEnabled ? [] : saved.tabs.filter((tab) => tab.mode === 'workflows').map((tab) => tab.id);
    const was = closeContextPanelTabs(saved, retired, placement, getDefaultContextZone(state.workspaceLayout));
    const now = state.contextPanelByDirectory[directory];
    const touchedAt = Date.now();
    if (!now) {
      restored[directory] = { ...was, touchedAt };
      continue;
    }
    let next: ContextPanelDirectoryState = { ...now, touchedAt };
    for (const zone of CONTEXT_ZONES) {
      next = withZoneView(next, zone, { isOpen: false });
      const tab = getZoneView(was, zone).isOpen ? resolveZoneActiveTab(was, placement, zone, defaultZone) : null;
      if (!tab) continue;
      if (next.tabs.some((other) => other.id === tab.id)) next = withZoneView(next, zone, { isOpen: true, activeTabId: tab.id });
      else if (tab.id !== tab.mode) next = upsertContextPanelTab(next, { ...tab, preview: false }, placement, defaultZone);
      else if (canShareContextPanel(tab.mode)) next = showSurface(next, tab.mode, placement, defaultZone);
    }
    restored[directory] = next;
  }
  return restored;
};
