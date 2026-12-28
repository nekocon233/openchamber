import React from 'react';
import { isSharedPagesSurfaceShown, useSharedPagesSurfaceShown } from '@/components/chat/sharePages/sharedPagesShown';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { usePhoneGuestPanelModes } from '@/hooks/useGuestSurfaces';
import { useLeadView } from '@/hooks/useLeadView';
import type { MobileWorkspaceTab } from './MobileWorkspaceDrawer';
import { defaultMobileWorkspaceTab, shownMobileWorkspaceTabs } from '@/lib/mobileWorkspaceTabs';
import { isPluginContextPanelMode } from '@/lib/surfaces/modes';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

function shownTabs(extensions: ReturnType<typeof usePhoneGuestPanelModes>, pagesShown: boolean) {
  const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
  return shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs, extensions, { pagesShown });
}

export function useMobileWorkspaceTab(setOpen: (open: boolean) => void) {
  const extensions = usePhoneGuestPanelModes();
  const pagesShown = useSharedPagesSurfaceShown();
  const hiddenTabs = useUIStore((state) => state.mobileWorkspaceHiddenTabs);
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const directory = useEffectiveDirectory();
  const { key } = useLeadView(sessionId, directory);
  const lead = Boolean(key && directory);
  const [workspaceTab, setWorkspaceTab] = React.useState<MobileWorkspaceTab>(() => (
    defaultMobileWorkspaceTab(shownTabs(extensions, isSharedPagesSurfaceShown()))
  ));
  const openWorkspace = React.useCallback(() => {
    const shown = shownTabs(extensions, isSharedPagesSurfaceShown());
    setWorkspaceTab((tab) => (
      shown.some((id) => id === tab) || tab === 'workflows' || (tab === 'lead' && lead)
        ? tab : defaultMobileWorkspaceTab(shown)
    ));
    setOpen(true);
  }, [extensions, lead, setOpen]);
  const previousHiddenTabsRef = React.useRef(hiddenTabs);
  React.useEffect(() => {
    const previousHiddenTabs = previousHiddenTabsRef.current;
    previousHiddenTabsRef.current = hiddenTabs;
    const shown = shownTabs(extensions, pagesShown);
    const newlyHidden = !previousHiddenTabs.includes(workspaceTab)
      && hiddenTabs.includes(workspaceTab)
      && !shown.some((id) => id === workspaceTab);
    if (
      (workspaceTab === 'lead' && !lead)
      || (workspaceTab === 'pages' && !pagesShown)
      || (isPluginContextPanelMode(workspaceTab) && !extensions.includes(workspaceTab))
      || newlyHidden
    ) {
      setWorkspaceTab(defaultMobileWorkspaceTab(shown));
    }
  }, [extensions, hiddenTabs, lead, pagesShown, workspaceTab]);
  return { workspaceTab, setWorkspaceTab, openWorkspace, lead };
}
