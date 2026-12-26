import React from 'react';

import { isSharedPagesSurfaceShown } from '@/components/chat/sharePages/sharedPagesShown';
import { useLeadView } from '@/hooks/useLeadView';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { usePhoneGuestPanelModes } from '@/hooks/useGuestSurfaces';
import { phoneGuestPanelModes } from '@/lib/guests/phone';
import { useGuestsStore } from '@/lib/guests/store';
import { shownMobileWorkspaceTabs } from '@/lib/mobileWorkspaceTabs';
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
    return restoredTab ?? shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs)[0];
  });
  const openWorkspace = React.useCallback(() => {
    const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
    const extensions = phoneGuestPanelModes(useGuestsStore.getState().guests);
    const shown = shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs, extensions);
    const pagesShown = isSharedPagesSurfaceShown();
    const workflowsShown = selectWorkflowsShown(useUIStore.getState());
    setWorkspaceTab((current) => (
      shown.some((id) => id === current) || (current === 'pages' && pagesShown) || (current === 'workflows' && workflowsShown)
        ? current
        : shown[0]
    ));
    setWorkspaceOpen(true);
  }, []);
  const closeWorkspace = React.useCallback(() => setWorkspaceOpen(false), []);
  const extensionTabs = usePhoneGuestPanelModes();
  const workflowsShown = useUIStore(selectWorkflowsShown);
  React.useEffect(() => {
    const pluginGone = isPluginContextPanelMode(workspaceTab) && !extensionTabs.includes(workspaceTab);
    const workflowsHidden = workspaceTab === 'workflows' && !workflowsShown;
    if (!pluginGone && !workflowsHidden) return;
    const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
    setWorkspaceTab(shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs, extensionTabs)[0]);
  }, [extensionTabs, workflowsShown, workspaceTab]);

  return { workspaceOpen, setWorkspaceOpen, workspaceTab, setWorkspaceTab, openWorkspace, closeWorkspace, lead };
};
