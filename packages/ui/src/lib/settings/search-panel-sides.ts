import { useUIStore } from '@/stores/useUIStore';
import type { SettingsSearchAvailabilityContext, SettingsSearchItem } from './search';

const isClassicDesktopLayout = (ctx: SettingsSearchAvailabilityContext): boolean => (
  !ctx.isMobile && !ctx.isVSCode && (ctx.workspaceLayout ?? useUIStore.getState().workspaceLayout) !== 'editor'
);

export const PANEL_SIDES_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'appearance.file-tree-side',
    page: 'general',
    titleKey: 'settings.openchamber.visual.field.fileTreeSide',
    keywords: ['files', 'tree', 'explorer', 'left', 'right', 'side', 'editor'],
    isAvailable: isClassicDesktopLayout,
  },
  {
    id: 'appearance.panel-rail-position',
    page: 'general',
    titleKey: 'settings.openchamber.visual.field.panelRailPosition',
    keywords: ['panel', 'panels', 'rail', 'dock', 'bottom', 'right', 'position', 'portrait', 'layout'],
    isAvailable: isClassicDesktopLayout,
  },
  {
    id: 'layout.panels-per-folder',
    page: 'general',
    titleKey: 'settings.layout.general.panels.perFolder',
    descriptionKey: 'settings.layout.general.panels.perFolderDescription',
    keywords: ['panel', 'panels', 'rail', 'extension', 'project', 'global', 'stay open', 'switch chat'],
    isAvailable: (ctx) => !ctx.isMobile && !ctx.isVSCode,
  },
  {
    id: 'appearance.sidebar-edge-peek',
    page: 'general',
    titleKey: 'settings.openchamber.visual.field.sidebarEdgePeek',
    descriptionKey: 'settings.openchamber.visual.field.sidebarEdgePeekInfo',
    keywords: ['sidebar', 'edge', 'hover', 'peek', 'reveal', 'mouse', 'collapsed'],
    isAvailable: (ctx) => !ctx.isMobile && !ctx.isVSCode,
  },
];
