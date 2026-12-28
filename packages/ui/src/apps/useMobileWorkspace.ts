import React from 'react';

import { isSharedPagesSurfaceShown, useSharedPagesSurfaceShown } from '@/components/chat/sharePages/sharedPagesShown';
import { useLeadView } from '@/hooks/useLeadView';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { usePhoneGuestPanelModes } from '@/hooks/useGuestSurfaces';
import { phoneGuestPanelModes } from '@/lib/guests/phone';
import { useGuestsStore } from '@/lib/guests/store';
import { defaultMobileWorkspaceTab, shownMobileWorkspaceTabs } from '@/lib/mobileWorkspaceTabs';
import { readBackGuardWorkspaceTab } from '@/lib/router/backGuard';
import { isPluginContextPanelMode } from '@/lib/surfaces/modes';
import { selectWorkflowsShown } from '@/lib/workflows/availability';
import { useUIStore } from '@/stores/useUIStore';
import { isCapacitorMobileApp } from './mobileNativeChrome';
import type { MobileWorkspaceTab } from './MobileWorkspaceDrawer';

export const useMobileWorkspace = () => {
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const directory = useEffectiveDirectory();
  const { key } = useLeadView(sessionId, directory);
  const lead = Boolean(key && directory);
  const [restoredTab] = React.useState(() => isCapacitorMobileApp() ? null : readBackGuardWorkspaceTab());
  const [workspaceOpen, setWorkspaceOpen] = React.useState(restoredTab !== null);
  const [workspaceTab, setWorkspaceTab] = React.useState<MobileWorkspaceTab>(() => {
    const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
    return restoredTab ?? defaultMobileWorkspaceTab(
      shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs, undefined, { pagesShown: isSharedPagesSurfaceShown() }),
    );
  });
  const openWorkspace = React.useCallback(() => {
    const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
    const extensions = phoneGuestPanelModes(useGuestsStore.getState().guests);
    const pagesShown = isSharedPagesSurfaceShown();
    const shown = shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs, extensions, { pagesShown });
    const workflowsShown = selectWorkflowsShown(useUIStore.getState());
    setWorkspaceTab((current) => (
      shown.some((id) => id === current) || (current === 'workflows' && workflowsShown)
        ? current
        : defaultMobileWorkspaceTab(shown)
    ));
    setWorkspaceOpen(true);
  }, []);
  const closeWorkspace = React.useCallback(() => setWorkspaceOpen(false), []);
  const extensionTabs = usePhoneGuestPanelModes();
  const pagesShown = useSharedPagesSurfaceShown();
  const workflowsShown = useUIStore(selectWorkflowsShown);
  const hiddenTabs = useUIStore((state) => state.mobileWorkspaceHiddenTabs);
  const previousHiddenTabsRef = React.useRef(hiddenTabs);
  React.useEffect(() => {
    const previousHiddenTabs = previousHiddenTabsRef.current;
    previousHiddenTabsRef.current = hiddenTabs;
    const { mobileWorkspaceTabOrder } = useUIStore.getState();
    const shown = shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, hiddenTabs, extensionTabs, { pagesShown });
    const pluginGone = isPluginContextPanelMode(workspaceTab) && !extensionTabs.includes(workspaceTab);
    const pagesUnavailable = workspaceTab === 'pages' && !pagesShown;
    const workflowsHidden = workspaceTab === 'workflows' && !workflowsShown;
    const newlyHidden = !previousHiddenTabs.includes(workspaceTab)
      && hiddenTabs.includes(workspaceTab)
      && !shown.some((id) => id === workspaceTab);
    if (!pluginGone && !pagesUnavailable && !workflowsHidden && !newlyHidden) return;
    setWorkspaceTab(defaultMobileWorkspaceTab(shown));
  }, [extensionTabs, hiddenTabs, pagesShown, workflowsShown, workspaceTab]);

  return { workspaceOpen, setWorkspaceOpen, workspaceTab, setWorkspaceTab, openWorkspace, closeWorkspace, lead };
};
