import { closeZoneOnEscape } from './zoneEscape';
import { createPortal } from 'react-dom';
import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDefaultContextZone, useIsEditorWorkspaceLayout } from './workspaceLayout';
import { FileEditorPane } from './FileEditorPane';

import { TerminalView } from '@/components/views/TerminalView';
import { PullRequestView } from '@/components/views/PullRequestView';
import { ProjectIssueView } from '@/components/views/git/ProjectIssueView';
import { CiRunsView } from '@/components/views/CiRunsView';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { BrowserPane } from '@/components/browser/BrowserPane';
import { ChatView } from '@/components/views/ChatView';
import { SideChatSessionLine } from './SideChatSessionLine';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useGuestFullscreen } from '@/hooks/useGuestFullscreen';
import { useGuestTabsInScope } from '@/hooks/useGuestSurfaces';
import { isSameUpstream } from '@/lib/locations/location';
import { useDraftRemoteTarget } from '@/lib/locations/useDraftRemoteTarget';
import { panelContentDirectory } from '@/lib/spaces/space-creation-requests';
import { SpacePreparing } from '@/components/session/spaces/SpacePreparing';
import { FolderGonePane } from '@/components/session/FolderGonePane';
import { useWatchedFolderGone } from '@/lib/locations/folderPresence';
import { resolvePlanRequestOwner, useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { useViewedNodePlan } from '@/lib/viewedNodePlan';
import { browserPanelKey, useFieldDictationStore, useFieldPanelOpen } from '@/lib/dictation/fieldDictation';
import { knowledgePanelKey } from '@/hooks/useKnowledgeDraft';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useI18n } from '@/lib/i18n';
import { resolveProjectContextId } from '@/lib/projectContextApi';
import { cn } from '@/lib/utils';
import { registerBrowserCloser, registerBrowserOpener, registerBrowserTabActivity, registerSleepingBrowserTab, setShownBrowserTab } from '@/lib/browser/controlClient';
import { AGENT_TAB_IDLE_MS, dropIdleAgentTabs, pickLiveBrowserTabs, touchRecentBrowserTab } from '@/lib/browser/liveTabs';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { useGuestsStore } from '@/lib/guests/store';
import { guestHasSharedSurface, guestSurfaceDocking, type GuestSurfaceDocking } from '@/lib/guests/surfaces';
import { isPluginContextPanelMode, isRepositoryContextPanelMode, pluginIdFromMode } from '@/lib/surfaces/modes';
import {
  getZoneView,
  resolveZoneActiveTab,
  zoneOfMode,
  type ContextZone,
} from '@/lib/workspace/zones';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { DESKTOP_GUEST_ID, DESKTOP_PANEL_MODE, getEditorDesktopTabState, getEditorDiffTabState } from '@/lib/workspace/editorTabs';
import { normalizeContextPanelDirectoryKey, useUIStore, type PendingDiffScope } from '@/stores/useUIStore';
import type { ContextPanelTab } from '@/stores/ui/types';
import { markSessionViewed } from '@/sync/notification-store';
import { setExternallyViewedSession } from '@/sync/sync-context';
import { ContextPanelHeaderSlotProvider, ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { GuestHeaderControls } from './GuestHeaderControls';
import { useWorkspaceHosts } from './workspaceHosts';
import type { GuestStatusControlBinding } from '@/lib/guests/status-controls';
import { getSessionIDFromDedupeKey } from './contextPanelSessionTitles';
import { ReceivedPagePanel } from '@/components/chat/sharePages/received/ReceivedPagePanel';
import { MovablePane } from './MovablePane';
import { EditorTreeColumn } from './EditorTreeColumn';
import { startZoneDragGesture } from './zoneDrag';
import { ZoneSurfaceDragContext } from './zoneSurfaceDragContext';
import { useZoneHostsStore } from './zoneHosts';
import { useChatCoverageStore } from './chatCoverage';
import { useOpenUntilSettled, useOpenWhenSettled } from '@/hooks/useOpenUntilSettled';
import { useClosingZoneTab } from './useClosingZoneTab';
import { isZoneDisplaced } from './zoneFitWatch';
import { isZoneExposed, ZoneClosingContext, ZoneInteractiveContext } from './zoneInteractiveContext';
import { guestPaneVisibility } from './guestPaneVisibility';
import { PauseClock } from '@/components/ui/pause-clock';
import { DockedPanelSurfaceContext } from '@/hooks/usePageColors';

const GitView = lazyWithChunkRecovery(() => import('@/components/views/GitView').then((m) => ({ default: m.GitView })));
const WalkthroughView = lazyWithChunkRecovery(() => import('@/components/views/walkthrough/WalkthroughView').then((m) => ({ default: m.WalkthroughView })));
const DiffView = lazyWithChunkRecovery(() => import('@/components/views/DiffView').then((m) => ({ default: m.DiffView })));
const GuestPanelContent = lazyWithChunkRecovery(() => import('./GuestPanelContent').then((module) => ({ default: module.GuestPanelContent })));

const PluginPane = React.lazy(() => import('./PluginPane').then((module) => ({ default: module.PluginPane })));

const RemoteDesktopPane: React.FC<{
  headerSlot: HTMLElement | null;
  active: boolean;
  showDockedFullscreen?: boolean;
  onDismiss: () => void;
}> = ({ headerSlot, active, showDockedFullscreen = true, onDismiss }) => {
  const fullscreenHeader = useWorkspaceHosts((state) => state.fullscreenHeader);
  const { isFullscreen, toggleFullscreen } = useGuestFullscreen(DESKTOP_GUEST_ID, 'panel', active);
  const [controls, setControls] = React.useState<GuestStatusControlBinding | null>(null);
  const fullscreenToggle = isFullscreen || showDockedFullscreen ? toggleFullscreen : undefined;

  const toolbarContent = (
    <GuestHeaderControls
      controls={controls}
      fullscreen={isFullscreen}
      onToggleFullscreen={fullscreenToggle}
      onClose={onDismiss}
      className={isFullscreen ? undefined : 'py-1 pe-1'}
    />
  );

  return (
    <>
      {isFullscreen ? (
        fullscreenHeader ? createPortal(toolbarContent, fullscreenHeader) : null
      ) : headerSlot && (controls || fullscreenToggle) ? (
        <ContextPanelHeaderSlotProvider value={headerSlot}>
          <ContextPanelHeaderToolbar preserveTitle>
            {toolbarContent}
          </ContextPanelHeaderToolbar>
        </ContextPanelHeaderSlotProvider>
      ) : null}
      <PluginPane mode={DESKTOP_PANEL_MODE} onStatusControls={setControls} onDismiss={onDismiss} />
    </>
  );
};

/** A browser tab with the project it belongs to, which may not be the one on screen. */
type PanelBrowserTab = {
  directory: string;
  id: string;
  targetPath: string | null;
  ownerSessionId: string | null;
  usesUserLogins: boolean;
};

const browserTabRenderKey = (directory: string, tabId: string): string => `${directory}\u0000${tabId}`;
const AGENT_TAB_IDLE_SWEEP_MS = 60_000;

const ZonePane: React.FC<{
  zone: ContextZone;
  host?: HTMLElement | null;
  isOpen: boolean;
  directoryKey?: string | null;
  interactive?: boolean;
  hidden?: boolean;
  active?: boolean;
  inert?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ zone, host, isOpen, directoryKey, interactive = isOpen, hidden = !isOpen, active = true, inert, className, children }) => {
  const closeContextZone = useUIStore((state) => state.closeContextZone);
  const handleKeyDownCapture = React.useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (host !== undefined) return;
    closeZoneOnEscape(event, isOpen, () => {
      if (directoryKey) closeContextZone(directoryKey, zone);
    }, event.currentTarget.closest('[data-context-zone]'));
  }, [closeContextZone, directoryKey, host, isOpen, zone]);
  return (
    <MovablePane zone={host === undefined ? zone : undefined} host={host}>
      <div className={className} inert={inert} onKeyDownCapture={handleKeyDownCapture}>
        <DockedPanelSurfaceContext.Provider value>
          <ZoneInteractiveContext.Provider value={interactive}>
            <ZoneClosingContext.Provider value={active && !isOpen && !hidden}>
              <PauseClock paused={!isOpen || hidden}>{children}</PauseClock>
            </ZoneClosingContext.Provider>
          </ZoneInteractiveContext.Provider>
        </DockedPanelSurfaceContext.Provider>
      </div>
    </MovablePane>
  );
};

function useVisitedRepositoryTabs<Tab extends { key: string }>(
  tabs: readonly Tab[], runtimeKey: string, pullKey: string | null, issueKey: string | null, ciKey: string | null,
) {
  const isActive = (key: string) => key === pullKey || key === issueKey || key === ciKey;
  const [visited, setVisited] = React.useState(() => ({ runtimeKey, keys: new Set<string>() }));
  React.useEffect(() => {
    setVisited(previous => {
      const keys = new Set(tabs.filter(({ key }) => key === pullKey || key === issueKey || key === ciKey
        || (previous.runtimeKey === runtimeKey && previous.keys.has(key))).map(tab => tab.key));
      if (previous.runtimeKey === runtimeKey && previous.keys.size === keys.size && [...keys].every(key => previous.keys.has(key))) return previous;
      return { runtimeKey, keys };
    });
  }, [ciKey, issueKey, pullKey, runtimeKey, tabs]);
  return tabs.filter(({ key }) => isActive(key) || (visited.runtimeKey === runtimeKey && visited.keys.has(key)));
}
export const ContextSurfacePanes: React.FC = () => {
  const editorLayout = useIsEditorWorkspaceLayout();
  const editorStatsOpen = useUIStore((state) => editorLayout && state.isEditorUsageStatsOpen);
  const [classicEditorHost, setClassicEditorHost] = React.useState<HTMLDivElement | null>(null);
  const [editorDiffHost, setEditorDiffHost] = React.useState<HTMLDivElement | null>(null);
  const [editorDesktopHost, setEditorDesktopHost] = React.useState<HTMLDivElement | null>(null);
  const [editorDesktopHeaderSlot, setEditorDesktopHeaderSlot] = React.useState<HTMLDivElement | null>(null);
  const { t } = useI18n();
  const effectiveDirectory = useEffectiveDirectory() ?? '';
  const directoryKey = React.useMemo(
    () => (effectiveDirectory ? normalizeContextPanelDirectoryKey(effectiveDirectory) : ''),
    [effectiveDirectory],
  );
  const panelState = useGuestTabsInScope(useUIStore((state) => (directoryKey ? state.contextPanelByDirectory[directoryKey] : undefined)));
  const draftSpace = useDraftRemoteTarget();
  const spacePreparing = draftSpace?.kind === 'preparing';
  const folderGone = useWatchedFolderGone(draftSpace ? null : effectiveDirectory || null);
  const folderGonePane = folderGone ? <FolderGonePane directory={effectiveDirectory} /> : null;
  const draftSpaceDirectory = draftSpace?.kind === 'ready' ? draftSpace.directory : null;
  const contentDirectory = panelContentDirectory(draftSpace, effectiveDirectory) ?? '';
  const placement = useUIStore((state) => state.contextSurfaceZones);
  const defaultZone = useDefaultContextZone();
  const contextPanelByDirectory = useUIStore((state) => state.contextPanelByDirectory);
  const showAllProjects = useUIStore((state) => state.showAllWorkspaceProjects);
  const { sourceControl } = useRuntimeAPIs();
  const supportsAcrossReferences = Boolean(sourceControl.referencesAcross);
  const closeContextPanelTab = useUIStore((state) => state.closeContextPanelTab);
  const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
  const openAgentBrowserTab = useUIStore((state) => state.openAgentBrowserTab);
  const openContextFile = useUIStore((state) => state.openContextFile);
  const contextEditorTreeVisible = useUIStore((state) => state.contextEditorTreeVisible);
  const contextEditorVisible = useUIStore((state) => state.contextEditorVisible);
  const fileTreeSide = useUIStore((state) => state.fileTreeSide);
  const setSelectedFilePath = useFilesViewTabsStore((state) => state.setSelectedPath);
  const headerSlots = useZoneHostsStore((state) => state.headerSlot);
  const guestFullscreen = useUIStore((state) => state.guestFullscreen);
  const fullscreenBody = useWorkspaceHosts((state) => state.fullscreenBody);

  const tabs = React.useMemo(() => panelState?.tabs ?? [], [panelState?.tabs]);

  // A page covering the chat covers the bottom zone
  // under it too; its frame closes then (ContextPanel), and so must its panes.
  const chatCovered = useChatCoverageStore((state) => state.covered);

  const storedZones = React.useMemo(() => {
    const viewOf = (zone: ContextZone) => {
      const activeTab = panelState ? resolveZoneActiveTab(panelState, placement, zone, defaultZone) : null;
      const covered = zone === 'bottom' && chatCovered;
      return { activeTab, isOpen: Boolean(panelState && getZoneView(panelState, zone).isOpen && activeTab) && !covered };
    };
    return { left: viewOf('left'), right: viewOf('right'), bottom: viewOf('bottom') };
  }, [chatCovered, defaultZone, panelState, placement]);

  const zones = {
    left: { ...storedZones.left, activeTab: useClosingZoneTab(storedZones.left.activeTab, storedZones.left.isOpen) },
    right: { ...storedZones.right, activeTab: useClosingZoneTab(storedZones.right.activeTab, storedZones.right.isOpen) },
    bottom: { ...storedZones.bottom, activeTab: useClosingZoneTab(storedZones.bottom.activeTab, storedZones.bottom.isOpen) },
  };

  const settledShown = {
    left: useOpenUntilSettled(zones.left.isOpen),
    right: useOpenUntilSettled(zones.right.isOpen),
    bottom: useOpenUntilSettled(zones.bottom.isOpen),
  };
  const contentHidden = (zone: ContextZone): boolean => !settledShown[zone];
  const settledOpen = {
    left: useOpenWhenSettled(zones.left.isOpen),
    right: useOpenWhenSettled(zones.right.isOpen),
    bottom: useOpenWhenSettled(zones.bottom.isOpen),
  };
  const interactive = {
    left: isZoneExposed(zones.left.isOpen, settledOpen.left, zones.left.activeTab?.mode),
    right: isZoneExposed(zones.right.isOpen, settledOpen.right, zones.right.activeTab?.mode),
    bottom: isZoneExposed(zones.bottom.isOpen, settledOpen.bottom, zones.bottom.activeTab?.mode),
  };

  const zoneFor = (mode: Parameters<typeof zoneOfMode>[1]) => {
    const zone = zoneOfMode(placement, mode, defaultZone);
    return { zone, ...zones[zone] };
  };
  const fileZone = zoneFor('file');
  const chatZone = zoneFor('chat');
  const browserZone = zoneFor('browser');
  const gitZone = zoneFor('git');
  const diffZone = zoneFor('diff');
  const diffListHost = useZoneHostsStore((state) => state.body[diffZone.zone]);
  const editorDiffState = getEditorDiffTabState(panelState, placement, defaultZone);
  const revealEditorDiff = React.useCallback(() => {
    useUIStore.getState().setEditorDiffTabState(directoryKey, 'active');
  }, [directoryKey]);
  const closeEditorDiff = React.useCallback(() => {
    useUIStore.getState().setEditorDiffTabState(directoryKey, 'closed');
  }, [directoryKey]);
  const terminalZone = zoneFor('terminal');
  const walkthroughZone = zoneFor('walkthrough');
  const pullRequestZone = zoneFor('pr');
  const issueZone = zoneFor('issues');
  const ciRunsZone = zoneFor('ci');
  const runtimeKey = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey, getRuntimeKey);
  const repositoryTab = React.useCallback((directory: string, tab: ContextPanelTab) => {
    const ownsScope = showAllProjects && (tab.mode === 'ci' || supportsAcrossReferences);
    const source = ownsScope ? tab.targetDirectory ?? directory : directory;
    return { directory: source, mode: tab.mode, key: JSON.stringify([source, tab.id]) };
  }, [showAllProjects, supportsAcrossReferences]);
  const repositoryTabs = React.useMemo(() => {
    const unique = new Map<string, ReturnType<typeof repositoryTab>>();
    for (const [directory, panel] of Object.entries(contextPanelByDirectory)) {
      for (const tab of panel.tabs) {
        if (!isRepositoryContextPanelMode(tab.mode)) continue;
        const pane = repositoryTab(directory, tab);
        unique.set(pane.key, pane);
      }
    }
    return [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [contextPanelByDirectory, repositoryTab]);
  const activeRepositoryKey = (zone: typeof pullRequestZone, mode: 'pr' | 'issues' | 'ci') =>
    zone.isOpen && zone.activeTab?.mode === mode ? repositoryTab(directoryKey, zone.activeTab).key : null;
  const activePullRequestKey = activeRepositoryKey(pullRequestZone, 'pr');
  const activeIssueKey = activeRepositoryKey(issueZone, 'issues');
  const activeCiRunsKey = activeRepositoryKey(ciRunsZone, 'ci');
  const retainedRepositoryTabs = useVisitedRepositoryTabs(
    repositoryTabs, runtimeKey, activePullRequestKey, activeIssueKey, activeCiRunsKey,
  );

  const [recentBrowserTabs, setRecentBrowserTabs] = React.useState<readonly string[]>([]);
  const browserTabLastUsed = React.useRef(new Map<string, number>());
  const wakeBrowserTab = React.useCallback((directory: string, tabId: string) => {
    const key = browserTabRenderKey(directory, tabId);
    browserTabLastUsed.current.set(key, Date.now());
    setRecentBrowserTabs((current) => touchRecentBrowserTab(current, key));
  }, []);
  React.useEffect(() => registerBrowserTabActivity((directory, tabId) => {
    browserTabLastUsed.current.set(browserTabRenderKey(directory, tabId), Date.now());
  }), []);
  const liveBrowserTabLimit = useUIStore((state) => state.liveBrowserTabLimit);
  const agentBrowserSharesLogins = useUIStore((state) => state.agentBrowserSharesLogins);

  React.useEffect(() => registerBrowserOpener((url, context, options) => {
    const directory = context.directory ? normalizeContextPanelDirectoryKey(context.directory) : directoryKey;
    if (!directory) return null;
    const tabId = openAgentBrowserTab(directory, url, context.sessionId, options);
    if (tabId) wakeBrowserTab(directory, tabId);
    return tabId;
  }), [directoryKey, openAgentBrowserTab, wakeBrowserTab]);
  React.useEffect(() => registerBrowserCloser((directory, tabId) => {
    const tabs = useUIStore.getState().contextPanelByDirectory[directory]?.tabs;
    if (!tabs?.some((tab) => tab.id === tabId && tab.mode === 'browser')) return false;
    closeContextPanelTab(directory, tabId);
    return true;
  }), [closeContextPanelTab]);
  React.useEffect(() => subscribeOpenchamberEvents((event) => {
    if (event.type !== 'file-open-request') return;
    const directory = event.directory ?? effectiveDirectory;
    if (!directory) return;
    openContextFile(directory, event.path);
  }), [effectiveDirectory, openContextFile]);
  React.useEffect(() => subscribeOpenchamberEvents((event) => {
    if (event.type !== 'plan-open-request') return;
    if (event.nodePlan && event.sessionId && event.directory) {
      useViewedNodePlan.setState({ plan: { ...event.nodePlan, directory: event.directory, sessionId: event.sessionId, title: event.title } });
      useUIStore.getState().openContextPanelTab(event.directory, { mode: 'notes' });
      return;
    }
    const directory = event.directory ?? effectiveDirectory;
    const projectRef = resolvePlanRequestOwner(directory, event.projectId);
    if (!directory || !projectRef) return;
    useUIStore.getState().openProjectKnowledgePlan(directory, resolveProjectContextId(projectRef), event.planId);
  }), [effectiveDirectory]);

  const storedBrowserTab = storedZones[browserZone.zone].activeTab;
  const shownBrowserTabId = storedBrowserTab?.mode === 'browser' ? storedBrowserTab.id : null;
  React.useEffect(() => {
    setShownBrowserTab(directoryKey, shownBrowserTabId);
  }, [directoryKey, shownBrowserTabId]);

  const fileActiveTab = storedZones[fileZone.zone].activeTab;
  React.useEffect(() => {
    if (editorLayout || !contentDirectory || fileActiveTab?.mode !== 'file' || !fileActiveTab.targetPath) {
      return;
    }
    const sameUpstream = isSameUpstream(fileActiveTab.targetPath, contentDirectory);
    setSelectedFilePath(normalizeContextPanelDirectoryKey(contentDirectory), fileActiveTab.targetPath, { allowOutsideRoot: !draftSpace && sameUpstream });
  }, [contentDirectory, draftSpace, editorLayout, fileActiveTab, setSelectedFilePath]);

  const hasOpenEditorFile = React.useMemo(
    () => tabs.some((tab) => tab.mode === 'file' && tab.targetPath),
    [tabs],
  );
  const hasFileTabs = React.useMemo(() => tabs.some((tab) => tab.mode === 'file'), [tabs]);
  // The editor column is shown for an open file unless the user hid it; the
  // tree never hides alongside it, so a hidden tree forces the editor back.
  const showsEditor = !editorLayout && hasOpenEditorFile && (contextEditorVisible || !contextEditorTreeVisible);
  const isFileTabActive = fileZone.activeTab?.mode === 'file';

  const chatActiveTab = chatZone.isOpen && chatZone.activeTab?.mode === 'chat' ? chatZone.activeTab : null;
  const activeChatSessionID = chatActiveTab ? getSessionIDFromDedupeKey(chatActiveTab.dedupeKey) : null;
  const activeChatDirectory = React.useMemo(() => {
    const own = chatActiveTab?.targetDirectory ? normalizeContextPanelDirectoryKey(chatActiveTab.targetDirectory) : '';
    return own || directoryKey || null;
  }, [chatActiveTab?.targetDirectory, directoryKey]);
  const activeChatPinnedSession = React.useMemo(
    () => (activeChatSessionID ? { sessionId: activeChatSessionID, directory: activeChatDirectory } : null),
    [activeChatSessionID, activeChatDirectory],
  );

  React.useEffect(() => {
    if (!activeChatDirectory || !activeChatSessionID || typeof window === 'undefined') {
      return;
    }

    const markActiveChatViewed = () => {
      if (document.visibilityState === 'hidden' || !document.hasFocus()) {
        setExternallyViewedSession(activeChatDirectory, activeChatSessionID, false);
        return;
      }

      markSessionViewed(activeChatSessionID);
      setExternallyViewedSession(activeChatDirectory, activeChatSessionID, true);
    };

    markActiveChatViewed();
    const interval = window.setInterval(markActiveChatViewed, 10_000);
    window.addEventListener('focus', markActiveChatViewed);
    window.addEventListener('blur', markActiveChatViewed);
    document.addEventListener('visibilitychange', markActiveChatViewed);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', markActiveChatViewed);
      window.removeEventListener('blur', markActiveChatViewed);
      document.removeEventListener('visibilitychange', markActiveChatViewed);
      setExternallyViewedSession(activeChatDirectory, activeChatSessionID, false);
    };
  }, [activeChatDirectory, activeChatSessionID]);


  const diffActiveTab = diffZone.activeTab?.mode === 'diff' ? diffZone.activeTab : tabs.find((tab) => tab.mode === 'diff');
  const handleDiffScopeChange = React.useCallback((nextScope: PendingDiffScope) => {
    if (!directoryKey || diffActiveTab?.mode !== 'diff') {
      return;
    }

    openContextPanelTab(directoryKey, {
      mode: 'diff',
      targetPath: diffActiveTab.targetPath,
      targetDirectory: diffActiveTab.targetDirectory,
      stagedDiff: nextScope === 'staged',
      diffScope: nextScope,
    }, { reveal: false });
  }, [diffActiveTab, directoryKey, openContextPanelTab]);

  const recordingPanels = useFieldDictationStore(useShallow((state) => state.recordings.map((recording) => recording.panelKey)));
  const notesZone = zoneFor('notes');
  const knowledgeProject = useProjectContextOwner(useSessionUIStore((state) => state.currentSessionDirectory));
  useFieldPanelOpen(
    knowledgeProject ? knowledgePanelKey(knowledgeProject.path) : null,
    notesZone.isOpen && tabs.some((tab) => tab.mode === 'notes'),
  );

  const visibleBrowserTabId = browserZone.isOpen && browserZone.activeTab?.mode === 'browser' ? browserZone.activeTab.id : null;
  React.useEffect(() => {
    if (visibleBrowserTabId && directoryKey) wakeBrowserTab(directoryKey, visibleBrowserTabId);
  }, [directoryKey, visibleBrowserTabId, wakeBrowserTab]);
  const shownBrowserTabKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    shownBrowserTabKey.current = visibleBrowserTabId && directoryKey ? browserTabRenderKey(directoryKey, visibleBrowserTabId) : null;
  }, [directoryKey, visibleBrowserTabId]);
  React.useEffect(() => {
    const sweep = () => {
      const now = Date.now();
      const lastUsed = browserTabLastUsed.current;
      if (shownBrowserTabKey.current) lastUsed.set(shownBrowserTabKey.current, now);
      const agentTabs = new Set<string>();
      for (const [directory, directoryState] of Object.entries(useUIStore.getState().contextPanelByDirectory)) {
        for (const tab of directoryState.tabs) {
          if (tab.mode === 'browser' && tab.ownerSessionId !== null) agentTabs.add(browserTabRenderKey(directory, tab.id));
        }
      }
      setRecentBrowserTabs((current) => dropIdleAgentTabs(current, agentTabs, lastUsed, now - AGENT_TAB_IDLE_MS));
    };
    const interval = window.setInterval(sweep, AGENT_TAB_IDLE_SWEEP_MS);
    return () => window.clearInterval(interval);
  }, []);
  const { loadedBrowserTabs, sleepingBrowserTabs } = React.useMemo(() => {
    const recent = new Set(recentBrowserTabs);
    const openUserTabs = new Set<string>();
    for (const [directory, directoryState] of Object.entries(contextPanelByDirectory)) {
      for (const tab of directoryState.tabs) {
        if (tab.mode === 'browser' && tab.ownerSessionId === null) openUserTabs.add(browserTabRenderKey(directory, tab.id));
      }
    }
    const liveUserTabs = pickLiveBrowserTabs(recentBrowserTabs, openUserTabs, liveBrowserTabLimit);
    const loaded: PanelBrowserTab[] = [];
    const sleeping: PanelBrowserTab[] = [];
    for (const [directory, directoryState] of Object.entries(contextPanelByDirectory)) {
      const isShownDirectory = directory === directoryKey;
      for (const tab of directoryState.tabs) {
        if (tab.mode !== 'browser') continue;
        const key = browserTabRenderKey(directory, tab.id);
        const isUserTab = tab.ownerSessionId === null;
        const isLoaded = (isShownDirectory && tab.id === visibleBrowserTabId)
          || (isUserTab ? liveUserTabs.has(key) : recent.has(key))
          || recordingPanels.includes(browserPanelKey(directory, tab.id));
        if (!isLoaded && !isShownDirectory && isUserTab) continue;
        const entry = { directory, id: tab.id, targetPath: tab.targetPath, ownerSessionId: tab.ownerSessionId, usesUserLogins: tab.usesUserLogins === true };
        (isLoaded ? loaded : sleeping).push(entry);
      }
    }
    loaded.sort((a, b) => (browserTabRenderKey(a.directory, a.id) < browserTabRenderKey(b.directory, b.id) ? -1 : 1));
    return { loadedBrowserTabs: loaded, sleepingBrowserTabs: sleeping };
  }, [contextPanelByDirectory, directoryKey, liveBrowserTabLimit, recentBrowserTabs, recordingPanels, visibleBrowserTabId]);
  React.useEffect(() => {
    if (!window.__OPENCHAMBER_ELECTRON__) return;
    const unregister = sleepingBrowserTabs.map((tab) => registerSleepingBrowserTab({
      tabId: tab.id,
      directory: tab.directory,
      ownerSessionId: tab.ownerSessionId,
      describe: () => ({ title: '', url: tab.targetPath ?? '' }),
      wake: () => wakeBrowserTab(tab.directory, tab.id),
    }));
    return () => unregister.forEach((release) => release());
  }, [sleepingBrowserTabs, wakeBrowserTab]);

  const gitTab = React.useMemo(() => tabs.find((tab) => tab.mode === 'git') ?? null, [tabs]);
  const diffTabs = React.useMemo(() => tabs.filter((tab) => tab.mode === 'diff'), [tabs]);
  const terminalTab = React.useMemo(
    () => tabs.find((tab) => tab.mode === 'terminal') ?? null,
    [tabs],
  );
  const walkthroughTab = React.useMemo(() => tabs.find((tab) => tab.mode === 'walkthrough') ?? null, [tabs]);
  const pluginTabs = React.useMemo(() => tabs.filter((tab) => isPluginContextPanelMode(tab.mode)), [tabs]);
  const pageTabs = React.useMemo(() => tabs.filter((tab) => tab.mode === 'pages' && tab.targetPath), [tabs]);
  const guests = useGuestsStore((state) => state.guests);
  const surfaceGuestIds = React.useMemo(
    () => new Set(guests.filter(guestHasSharedSurface).map((guest) => guest.id)),
    [guests],
  );
  const surfaceDockings = React.useMemo(() => {
    const dockings = new Map<string, GuestSurfaceDocking>();
    for (const guest of guests) {
      const docking = guestSurfaceDocking(guest);
      if (docking) dockings.set(guest.id, docking);
    }
    return dockings;
  }, [guests]);

  const terminalZoneOfPlacement = terminalZone.zone;
  const terminalDragOut = React.useCallback((isOutside: (point: { x: number; y: number }) => boolean) => {
    const gesture = startZoneDragGesture({ mode: 'terminal', label: t('layout.mainTab.terminal'), from: terminalZoneOfPlacement }, isOutside);
    return { finish: () => gesture.finish(directoryKey), cancel: gesture.cancel };
  }, [directoryKey, t, terminalZoneOfPlacement]);

  const headerSlotFor = (zone: ContextZone, active: boolean): HTMLElement | null => (active ? headerSlots[zone] : null);

  const [seenPluginTabs, setSeenPluginTabs] = React.useState<ReadonlySet<string>>(() => new Set());
  const newlyShownPluginTabs = [...pluginTabs, ...pageTabs].filter((tab) => {
    if (seenPluginTabs.has(tab.id)) return false;
    const zone = zoneFor(tab.mode);
    return zone.isOpen && zone.activeTab?.id === tab.id;
  });
  if (newlyShownPluginTabs.length > 0) {
    setSeenPluginTabs(new Set([...seenPluginTabs, ...newlyShownPluginTabs.map((tab) => tab.id)]));
  }

  return (
    <>
      {hasFileTabs ? (
        <ZonePane
          zone={fileZone.zone}
          interactive={interactive[fileZone.zone]}
          isOpen={fileZone.isOpen}
          hidden={contentHidden(fileZone.zone)}
          className={cn('absolute inset-0 flex', fileTreeSide === 'left' && 'flex-row-reverse', isFileTabActive ? 'flex' : 'hidden')}
        >
          {spacePreparing || folderGonePane ? (
            <div className="h-full min-w-0 flex-1">{folderGonePane ?? <SpacePreparing />}</div>
          ) : (
            <>
              <div ref={setClassicEditorHost} className={cn('h-full min-w-0 flex-1', (editorLayout || (hasOpenEditorFile && !showsEditor) || (!hasOpenEditorFile && contextEditorTreeVisible)) && 'hidden')} />
              <ContextPanelHeaderSlotProvider value={editorLayout ? headerSlotFor(fileZone.zone, isFileTabActive) : null}>
                <EditorTreeColumn
                  visible={editorLayout || contextEditorTreeVisible}
                  active={fileZone.isOpen && isFileTabActive}
                  fill={!showsEditor}
                  stretch={!editorLayout && fileZone.zone === 'bottom'}
                  side={editorLayout ? 'left' : fileTreeSide}
                />
              </ContextPanelHeaderSlotProvider>
            </>
          )}
        </ZonePane>
      ) : null}
      <FileEditorPane
        directoryKey={directoryKey}
        classicHost={classicEditorHost}
        classicVisible={!contentHidden(fileZone.zone) && isFileTabActive && showsEditor}
        classicSearchSlot={!editorLayout && fileZone.isOpen && isFileTabActive ? headerSlotFor(fileZone.zone, true) : null}
        searchDirectory={spacePreparing || folderGone ? '' : draftSpaceDirectory ?? directoryKey}
        onDiffHostChange={setEditorDiffHost}
        onDesktopHostChange={setEditorDesktopHost}
        onDesktopHeaderSlotChange={setEditorDesktopHeaderSlot}
      />
      {chatActiveTab && activeChatSessionID && activeChatPinnedSession ? (
        <ZonePane key={chatActiveTab.id} zone={chatZone.zone} interactive={interactive[chatZone.zone]} isOpen={chatZone.isOpen} hidden={contentHidden(chatZone.zone)} className="absolute inset-0 bg-background">
          <section
            aria-label={t('contextPanel.iframe.sessionChatTitle', { sessionID: activeChatSessionID })}
            className="flex h-full flex-col"
          >
            <SideChatSessionLine sessionId={activeChatSessionID} directory={activeChatDirectory} />
            <div className="min-h-0 flex-1">
              <ChatView
                pinnedSession={activeChatPinnedSession}
                readOnly={chatActiveTab.readOnly}
              />
            </div>
          </section>
        </ZonePane>
      ) : null}
      {loadedBrowserTabs.map((tab) => {
        const shown = tab.directory === directoryKey && browserZone.activeTab?.id === tab.id;
        const siteDirectory = tab.directory === directoryKey ? draftSpaceDirectory ?? tab.directory : tab.directory;
        return (
          <ZonePane
            key={browserTabRenderKey(tab.directory, tab.id)}
            zone={browserZone.zone}
            interactive={interactive[browserZone.zone]}
            isOpen={browserZone.isOpen}
            hidden={contentHidden(browserZone.zone)}
            className={cn('absolute inset-0', !shown && 'invisible pointer-events-none')}
          >
            <div className="h-full" aria-hidden={!shown || undefined}>
              <PauseClock paused={!shown}>
              {tab.directory === directoryKey && folderGonePane ? folderGonePane : tab.directory === directoryKey && spacePreparing ? <SpacePreparing /> : (
                <BrowserPane
                  key={tab.ownerSessionId !== null && !tab.usesUserLogins && !agentBrowserSharesLogins ? `${siteDirectory}\u0000agent` : siteDirectory}
                  initialUrl={tab.targetPath ?? ''}
                  directory={tab.directory}
                  siteDirectory={siteDirectory}
                  tabID={tab.id}
                  ownerSessionId={tab.ownerSessionId}
                  usesUserLogins={tab.usesUserLogins}
                  visible={shown && browserZone.isOpen}
                  panelOpen={tab.directory === directoryKey && browserZone.isOpen}
                />
              )}
              </PauseClock>
            </div>
          </ZonePane>
        );
      })}
      {gitTab ? (
        <ZonePane
          key={gitTab.id}
          zone={gitZone.zone}
          active={gitZone.activeTab?.id === gitTab.id}
          interactive={interactive[gitZone.zone]}
          isOpen={gitZone.isOpen}
          hidden={contentHidden(gitZone.zone)}
          className={cn('absolute inset-0', gitZone.activeTab?.id !== gitTab.id && 'hidden')}
        >
          <React.Suspense fallback={null}>
            <ContextPanelHeaderSlotProvider value={headerSlotFor(gitZone.zone, gitZone.activeTab?.id === gitTab.id)}>
              {folderGonePane ?? <GitView isActive={gitZone.isOpen && gitZone.activeTab?.id === gitTab.id} />}
            </ContextPanelHeaderSlotProvider>
          </React.Suspense>
        </ZonePane>
      ) : null}
      {diffTabs.map((tab) => {
        const active = diffZone.activeTab?.id === tab.id;
        const detailVisible = editorLayout ? !editorStatsOpen && editorDiffState === 'active' : diffZone.isOpen && active;
        return (
          <ZonePane
            key={tab.id}
            zone={diffZone.zone}
            active={active}
            interactive={interactive[diffZone.zone]}
            host={editorLayout ? editorDiffHost : undefined}
            isOpen={diffZone.isOpen}
            directoryKey={directoryKey}
            className={cn('absolute inset-0', !(editorLayout ? detailVisible : active) && 'hidden')}
          >
            <React.Suspense fallback={null}>
              <ContextPanelHeaderSlotProvider value={editorLayout ? null : headerSlotFor(diffZone.zone, active)}>
                {folderGonePane && !tab.targetDirectory ? folderGonePane : spacePreparing && !tab.targetDirectory ? <SpacePreparing /> : <DiffView
                  directory={tab.targetDirectory ?? draftSpaceDirectory}
                  visible={detailVisible}
                  fileListHost={editorLayout ? {
                    host: diffListHost,
                    headerSlot: headerSlotFor(diffZone.zone, active),
                    isZoneOpen: diffZone.isOpen,
                    visible: diffZone.isOpen && active,
                    onSelect: revealEditorDiff,
                  } : undefined}
                  onLeaveChanges={editorLayout ? closeEditorDiff : undefined}
                  hideStackedFileSidebar
                  stackedDefaultCollapsedAll
                  pinSelectedFileHeaderToTopOnNavigate
                  showOpenInEditorAction
                  diffScope={tab.diffScope ?? (tab.stagedDiff ? 'staged' : null)}
                  onDiffScopeChange={handleDiffScopeChange}
                  targetFilePath={tab.targetPath}
                  flushContent
                />}
              </ContextPanelHeaderSlotProvider>
            </React.Suspense>
          </ZonePane>
        );
      })}
      {terminalTab ? (
        <ZonePane
          zone={terminalZone.zone}
          interactive={interactive[terminalZone.zone]}
          isOpen={terminalZone.isOpen}
          hidden={contentHidden(terminalZone.zone)}
          className={cn('absolute inset-0', terminalZone.activeTab?.mode === 'terminal' ? 'block' : 'hidden')}
        >
          <ContextPanelHeaderSlotProvider value={headerSlotFor(terminalZone.zone, terminalZone.activeTab?.mode === 'terminal')}>
            <ZoneSurfaceDragContext.Provider value={terminalDragOut}>
              {folderGonePane && !terminalTab.targetDirectory ? folderGonePane : <TerminalView
                visible={terminalZone.isOpen && terminalZone.activeTab?.mode === 'terminal'}
                directory={terminalTab.targetDirectory}
                onLastTabClosed={() => { if (directoryKey) closeContextPanelTab(directoryKey, terminalTab.id); }}
              />}
            </ZoneSurfaceDragContext.Provider>
          </ContextPanelHeaderSlotProvider>
        </ZonePane>
      ) : null}
      {retainedRepositoryTabs.map(tab => {
        const activeKey = tab.mode === 'pr' ? activePullRequestKey : tab.mode === 'issues' ? activeIssueKey : activeCiRunsKey;
        const zone = tab.mode === 'pr' ? pullRequestZone.zone : tab.mode === 'issues' ? issueZone.zone : ciRunsZone.zone;
        const View = tab.mode === 'pr' ? PullRequestView : tab.mode === 'issues' ? ProjectIssueView : CiRunsView;
        const shown = tab.key === activeKey;
        return (
          <ZonePane key={`${runtimeKey}\u0000${tab.key}`} zone={zone} isOpen={shown} directoryKey={directoryKey}
            className={cn('absolute inset-0', !shown && 'hidden')}>
            <View directory={tab.directory} workspaceDirectory={shown ? directoryKey : tab.directory} visible={shown} />
          </ZonePane>
        );
      })}
      {walkthroughTab ? (
        <ZonePane
          zone={walkthroughZone.zone}
          interactive={interactive[walkthroughZone.zone]}
          isOpen={walkthroughZone.isOpen}
          hidden={contentHidden(walkthroughZone.zone)}
          className={cn('absolute inset-0', walkthroughZone.activeTab?.mode === 'walkthrough' ? 'block' : 'hidden')}
        >
          <React.Suspense fallback={null}>
            <ContextPanelHeaderSlotProvider value={headerSlotFor(walkthroughZone.zone, walkthroughZone.activeTab?.mode === 'walkthrough')}>
              {folderGonePane && !walkthroughTab.targetDirectory ? folderGonePane : <WalkthroughView directory={walkthroughTab.targetDirectory ?? effectiveDirectory} visible={walkthroughZone.isOpen && walkthroughZone.activeTab?.mode === 'walkthrough'} />}
            </ContextPanelHeaderSlotProvider>
          </React.Suspense>
        </ZonePane>
      ) : null}
      {pageTabs.map((tab) => {
        const pageZone = zoneFor(tab.mode);
        if (!seenPluginTabs.has(tab.id) || !tab.targetPath) return null;
        return (
          <ZonePane
            key={tab.id}
            zone={pageZone.zone}
            interactive={interactive[pageZone.zone]}
            isOpen={pageZone.isOpen}
            hidden={contentHidden(pageZone.zone)}
            className={cn('absolute inset-0', pageZone.activeTab?.id === tab.id ? 'block' : 'hidden')}
          >
            <ReceivedPagePanel receivedId={tab.targetPath} />
          </ZonePane>
        );
      })}
      {pluginTabs.map((tab) => {
        if (!isPluginContextPanelMode(tab.mode)) return null;
        if (editorLayout && tab.mode === DESKTOP_PANEL_MODE) {
          const desktopState = getEditorDesktopTabState(panelState, placement, defaultZone);
          if (desktopState === 'closed') return null;
          const isFullscreen = desktopState === 'active' && guestFullscreen?.id === DESKTOP_GUEST_ID && guestFullscreen.surface === 'panel';
          const active = desktopState === 'active' && (isFullscreen || !editorStatsOpen);
          return (
            <ZonePane
              key={tab.id}
              zone={zoneFor(tab.mode).zone}
              host={isFullscreen && fullscreenBody ? fullscreenBody : editorDesktopHost}
              isOpen={active}
              directoryKey={directoryKey}
              className={cn('absolute inset-0', !active && 'hidden')}
            >
              <React.Suspense fallback={null}>
                <RemoteDesktopPane
                  active={active}
                  headerSlot={active ? editorDesktopHeaderSlot : null}
                  onDismiss={() => {
                    if (directoryKey) useUIStore.getState().setEditorDesktopTabState(directoryKey, 'closed');
                  }}
                />
              </React.Suspense>
            </ZonePane>
          );
        }
        const pluginZone = zoneFor(tab.mode);
        if (!seenPluginTabs.has(tab.id)) return null;
        const guestId = pluginIdFromMode(tab.mode);
        const sharedSurface = surfaceGuestIds.has(guestId);
        const docking = surfaceDockings.get(guestId);
        const shown = pluginZone.activeTab?.id === tab.id;
        const surfaceMounted = shown && pluginZone.isOpen;
        const isRemoteDesktop = tab.mode === DESKTOP_PANEL_MODE;
        const isFullscreen = isRemoteDesktop && surfaceMounted && guestFullscreen?.id === guestId && guestFullscreen.surface === 'panel';
        if (sharedSurface && !docking && !surfaceMounted) return null;
        const paneVisibility = guestPaneVisibility(shown);
        return (
          <ZonePane
            key={tab.id}
            zone={pluginZone.zone}
            interactive={isFullscreen || interactive[pluginZone.zone]}
            host={isFullscreen && fullscreenBody ? fullscreenBody : undefined}
            isOpen={pluginZone.isOpen}
            hidden={!isFullscreen && contentHidden(pluginZone.zone)}
            className={cn('absolute inset-0', paneVisibility.className)}
            inert={paneVisibility.inert}
          >
            <React.Suspense fallback={null}>
              {isRemoteDesktop ? (
                <RemoteDesktopPane
                  active={surfaceMounted}
                  headerSlot={headerSlotFor(pluginZone.zone, surfaceMounted)}
                  showDockedFullscreen={false}
                  onDismiss={() => closeContextPanelTab(directoryKey, tab.id)}
                />
              ) : (
                <GuestPanelContent
                  mode={tab.mode}
                  sharedSurface={sharedSurface}
                  docking={docking ?? null}
                  surfaceMounted={surfaceMounted}
                  machinePageShown={shown && !contentHidden(pluginZone.zone)}
                  panelOpen={Boolean(panelState && getZoneView(panelState, pluginZone.zone).isOpen) || isZoneDisplaced(directoryKey, pluginZone.zone)}
                />
              )}
            </React.Suspense>
          </ZonePane>
        );
      })}
    </>
  );
};
