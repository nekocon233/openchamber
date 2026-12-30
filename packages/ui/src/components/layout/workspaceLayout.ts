import { useDesktopWindowControlsLayout } from '@/hooks/useDesktopWindowControlsLayout';
import { useIsWindowControlsOverlayActive } from '@/hooks/useWindowControlsOverlayLayout';
import { isDesktopShell, isVSCodeRuntime } from '@/lib/desktop';
import { useTabletStandalonePwaRuntime } from '@/lib/device';
import { getDefaultContextZone } from '@/lib/workspace/zones';
import { useUIStore } from '@/stores/useUIStore';

type EditorTopTitlebarContext = {
  isDesktopApp: boolean;
  usesFramelessChrome: boolean;
  isWindowControlsOverlayActive: boolean;
  isTabletStandalonePwa: boolean;
  isVSCode?: boolean;
};

export const shouldShowEditorTopTitlebar = ({
  isDesktopApp,
  usesFramelessChrome,
  isWindowControlsOverlayActive,
  isTabletStandalonePwa,
  isVSCode = false,
}: EditorTopTitlebarContext): boolean => (
  isDesktopApp
  || usesFramelessChrome
  || isWindowControlsOverlayActive
  || isTabletStandalonePwa
  || isVSCode
);

export const useIsEditorWorkspaceLayout = () => useUIStore((state) => state.workspaceLayout === 'editor');

export const useDefaultContextZone = () => useUIStore((state) => getDefaultContextZone(state.workspaceLayout));

export const useTitlebarControlsOverSidebar = () => useUIStore((state) => state.isSidebarOpen && state.workspaceLayout !== 'editor');

export const useHideEditorTopHeader = (): boolean => {
  const editorLayout = useIsEditorWorkspaceLayout();
  const isDesktopApp = isDesktopShell();
  const isVSCode = isVSCodeRuntime();
  const { usesFramelessChrome } = useDesktopWindowControlsLayout();
  const isWindowControlsOverlayActive = useIsWindowControlsOverlayActive();
  const isTabletStandalonePwa = useTabletStandalonePwaRuntime();

  return editorLayout && !shouldShowEditorTopTitlebar({
    isDesktopApp,
    usesFramelessChrome,
    isWindowControlsOverlayActive,
    isTabletStandalonePwa,
    isVSCode,
  });
};
