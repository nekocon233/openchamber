import { preloadableComponent } from '@/hooks/useOnDemandComponent';
import { isPluginContextPanelMode } from '@/lib/surfaces/modes';
import type { ContextPanelMode } from '@/stores/useUIStore';

const GitView = preloadableComponent(() => import('@/components/views/GitView'), (m) => m.GitView);
const WalkthroughView = preloadableComponent(() => import('@/components/views/walkthrough/WalkthroughView'), (m) => m.WalkthroughView);
const DiffView = preloadableComponent(() => import('@/components/views/DiffView'), (m) => m.DiffView);
const FilesView = preloadableComponent(() => import('@/components/views/FilesView'), (m) => m.FilesView);
const GuestPanelContent = preloadableComponent(() => import('./GuestPanelContent'), (m) => m.GuestPanelContent);

const SURFACES: Partial<Record<ContextPanelMode, { preload: () => void }>> = {
  git: GitView,
  walkthrough: WalkthroughView,
  diff: DiffView,
  file: FilesView,
};

export const preloadContextSurface = (mode: ContextPanelMode): void => {
  (isPluginContextPanelMode(mode) ? GuestPanelContent : SURFACES[mode])?.preload();
};
