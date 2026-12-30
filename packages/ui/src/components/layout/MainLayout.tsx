import React from 'react';
import { createPortal } from 'react-dom';
import { Header } from './Header';
import { EditorWorkspaceFit } from './EditorWorkspaceFit';
import { useWorkspaceOverlay } from './editorWorkspaceSizing';
import { EditorWorkspaceColumns } from './EditorWorkspaceColumns';
import { setChatHeaderHost, useWorkspaceHosts } from './workspaceHosts';
import { GuestFullscreenOverlay } from './GuestFullscreenOverlay';
import { GuestHeaderControls } from './GuestHeaderControls';
import { useGuestFullscreen } from '@/hooks/useGuestFullscreen';
import { MovablePane } from './MovablePane';
import type { GuestStatusControlBinding } from '@/lib/guests/status-controls';
import { Sidebar } from './Sidebar';
import { SidebarTopBar } from './SidebarTopBar';
import { useSidebarPeek } from './useSidebarPeek';
import { useLayoutAnimationMs } from '@/hooks/useLayoutAnimationMs';
import { usePinWidthThroughLayoutAnimation } from '@/hooks/usePinWidthThroughLayoutAnimation';
import { TitlebarLeftControls } from './TitlebarLeftControls';
import { ContextPanel } from './ContextPanel';
import { ContextSurfacePanes } from './ContextSurfacePanes';
import { useKeepAllProjectPanels } from '@/hooks/useKeepAllProjectPanels';
import { ZoneDropOverlay } from './ZoneDropOverlay';
import { ZoneFitArbiter } from './ZoneFitArbiter';
import { followZonePlacementOfOtherWindows } from './zoneSync';
import { useContextWindowOwner } from '@/hooks/useContextWindowOwner';
import { useContextWindowStore } from '@/lib/contextWindow/store';
import { ContextPanelRail } from './ContextPanelRail';
import { DetachedPanelRail } from './DetachedPanelRail';
import { GuestHosts } from './GuestHosts';
import { PluginPane } from './PluginPane';
import { useOpenGuestPage } from '@/hooks/useGuestSurfaces';
import { resetGuestPageDirtyForRuntimeSwitch } from '@/lib/guests/page-dirty';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { SessionSidebar } from '@/components/session/SessionSidebar';
import { SessionDialogs } from '@/components/session/SessionDialogs';
import { LeadAppearanceHost } from '@/components/session/LeadAppearance';
import { SpaceActionsSheet, SpaceDeleteDialog } from '@/components/session/spaces/SpaceActions';
import { DiffWorkerProvider } from '@/contexts/DiffWorkerProvider';
import { ProjectActionsProvider } from './ProjectActionsProvider';
import { RunAutoFusion } from '@/lib/multirun/autoFusion';

import { useUIStore } from '@/stores/useUIStore';
import { railDockOf } from '@/lib/workspace/zones';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSpacesStore } from '@/lib/spaces/spaces-store';
import { useUpdatePolling } from '@/hooks/useUpdatePolling';
import { useGuestUpdateNotice } from '@/hooks/useGuestUpdateNotice';
import { useTerminalSessionKeepalive } from '@/hooks/useTerminalSessionKeepalive';
import { useDeviceInfo } from '@/lib/device';
import { WorkspaceFrame } from './WorkspaceFrame';
import { cn } from '@/lib/utils';
import { useOnDemandComponent } from '@/hooks/useOnDemandComponent';
import { usePaletteShortcuts } from '@/hooks/usePaletteShortcuts';
import { useSessionListSync } from '@/components/session/sidebar/list/useSessionListSync';
import { setChatCovered } from './chatCoverage';
import { useHideEditorTopHeader, useIsEditorWorkspaceLayout } from './workspaceLayout';

import { ChatView } from '@/components/views/ChatView';
import { DiagnosticDialogAvailableContext } from '@/lib/diagnostics/dialog-availability';
import { registerCloseTabTarget } from '@/lib/closeTabTarget';

const loadSettingsWindow = () => import('@/components/views/SettingsWindow').then(m => m.SettingsWindow);

const GuestPagePane: React.FC<{ guestId: string }> = ({ guestId }) => {
    const headerHost = useWorkspaceHosts((state) => state.guestPageHeader);
    const fullscreenHeader = useWorkspaceHosts((state) => state.fullscreenHeader);
    const fullscreenBody = useWorkspaceHosts((state) => state.fullscreenBody);
    const [pageBodyHost, setPageBodyHost] = React.useState<HTMLDivElement | null>(null);
    const { isFullscreen, toggleFullscreen } = useGuestFullscreen(guestId, 'page');
    const [controls, setControls] = React.useState<GuestStatusControlBinding | null>(null);
    const toolbarHost = isFullscreen ? fullscreenHeader : headerHost;
    const dismiss = () => useUIStore.getState().setOpenGuestPage(null);

    return (
        <>
            {toolbarHost && (controls || toggleFullscreen) ? createPortal(
                <GuestHeaderControls
                    controls={controls}
                    fullscreen={isFullscreen}
                    onToggleFullscreen={toggleFullscreen}
                    onClose={dismiss}
                />,
                toolbarHost,
            ) : null}
            <div ref={setPageBodyHost} className="absolute inset-0" />
            <MovablePane host={isFullscreen && fullscreenBody ? fullscreenBody : pageBodyHost}>
                <div className="absolute inset-0">
                    <PluginPane
                        mode={`plugin:${guestId}`}
                        surface="page"
                        item={null}
                        onStatusControls={setControls}
                        onDismiss={dismiss}
                    />
                </div>
            </MovablePane>
        </>
    );
};

// Live motion knobs, development builds only: the import is dropped from
// production bundles.
const MotionTuningPanel = import.meta.env.DEV ? React.lazy(() => import('@/components/dev/MotionTuningPanel')) : null;

const loadCommandPalette = () => import('../ui/CommandPalette').then((m) => m.CommandPalette);
const loadHelpDialog = () => import('../ui/HelpDialog').then((m) => m.HelpDialog);
const loadProjectActionsDialog = () => import('./ProjectActionsDialog').then((m) => m.ProjectActionsDialog);
const loadOpenCodeStatusDialog = () => import('../ui/OpenCodeStatusDialog').then((m) => m.OpenCodeStatusDialog);
const loadRunOverview = () => import('@/components/multirun/RunOverview').then((m) => m.RunOverview);
const loadScheduledTasksDialog = () => import('@/components/session/ScheduledTasksDialog').then((m) => m.ScheduledTasksDialog);
const loadArchiveView = () => import('@/components/views/ArchiveView').then((m) => m.ArchiveView);
const loadIntegrationsCatalogView = () => import('@/components/views/IntegrationsCatalogView').then((m) => m.IntegrationsCatalogView);
const loadUsageStatsView = () => import('@/components/views/usage/UsageStatsView').then((m) => m.UsageStatsView);
const loadSourceBoardView = () => import('@/components/sourceBoard/SourceBoardView').then((m) => m.SourceBoardView);
const loadOverviewView = () => import('@/components/overview/OverviewView').then((m) => m.OverviewView);
const loadWorktreesView = () => import('@/components/views/WorktreesView').then((m) => m.WorktreesView);
const loadSpacesView = () => import('@/components/views/SpacesView').then((m) => m.SpacesView);
const loadSpaceAccessDialog = () => import('@/components/session/spaces/SpaceAccessDialog').then((m) => m.SpaceAccessDialog);
const loadSpaceApplyDialog = () => import('@/components/session/spaces/SpaceApplyDialog').then((m) => m.SpaceApplyDialog);
const loadSpaceSetupOutputDialog = () => import('@/components/session/spaces/SpaceSetupOutput').then((m) => m.SpaceSetupOutputDialog);

const closeMainSurfaces = () => useUIStore.getState().closeMainSurfaces();

const OnDemand: React.FC<{
    needed: boolean;
    load: () => Promise<React.ComponentType>;
    onFailure: () => void;
}> = ({ needed, load, onFailure }) => {
    const Component = useOnDemandComponent(needed, load, onFailure);
    return Component ? <Component /> : null;
};

/**
 * The session sidebar follows its own visibility. Toggling it keeps
 * MainLayout and the chat mounted; editor layout's panel width limits
 * subscribe to the sidebar's occupied width separately.
 */
const SessionsSidebar = React.memo<{ isMobile: boolean; editor?: boolean }>(({ isMobile, editor = false }) => {
    const isSidebarOpen = useUIStore((state) => state.isSidebarOpen);
    const floating = useWorkspaceOverlay((state) => state.panel === 'sessions');
    const sidebarEdgePeekEnabled = useUIStore((state) => state.sidebarEdgePeekEnabled);
    const peek = useSidebarPeek({ enabled: sidebarEdgePeekEnabled && !isSidebarOpen && !isMobile && !editor, layoutAnimationMs: useLayoutAnimationMs() });
    const [listControlsSlot, setListControlsSlot] = React.useState<HTMLDivElement | null>(null);
    return (
        <Sidebar
            isOpen={isSidebarOpen}
            isMobile={isMobile}
            overlay={editor && floating}
            framed={editor}
            topBar={editor ? undefined : <SidebarTopBar actionsSlotRef={setListControlsSlot} />}
            peek={peek}
        >
            <SessionSidebar isVisible={isSidebarOpen || floating || peek.state !== false} listControlsSlot={listControlsSlot} />
        </Sidebar>
    );
});
SessionsSidebar.displayName = 'SessionsSidebar';

/**
 * Desktop-surface layout: the chat owns the main area, and every other
 * surface (git, diff, files, terminal, ...) opens via the rail in one of the
 * zones around it (`lib/workspace/zones.ts`). Classic keeps sessions at the
 * window start and the rail at its end. Editor puts sessions first, then the
 * rail, left zone, resident editor, framed chat and right zone under a
 * full-width header. The editor and chat keep their own columns while tools
 * and sessions fold into overlays when the window is narrow.
 * Phone-sized viewports run the separate MobileApp shell; a viewport
 * crossing the threshold reloads into it (see watchHostedSurfaceViewport).
 */
export const MainLayout: React.FC = () => {
    const editorLayout = useIsEditorWorkspaceLayout();
    const hideEditorTopHeader = useHideEditorTopHeader();
    useSessionListSync({ isVSCode: false });
    usePaletteShortcuts();
    useTerminalSessionKeepalive();
    useKeepAllProjectPanels();
    const isolatedSpacesEnabled = useUIStore((state) => state.isolatedSpacesEnabled);
    const setIsMobile = useUIStore((state) => state.setIsMobile);
    const isSettingsDialogOpen = useUIStore((state) => state.isSettingsDialogOpen);
    const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
    const SettingsWindow = useOnDemandComponent(isSettingsDialogOpen, loadSettingsWindow, () => setSettingsDialogOpen(false));
    const isRunOverviewOpen = useUIStore((state) => state.runOverviewKey !== null);
    const isScheduledTasksPageOpen = useUIStore((state) => state.isScheduledTasksDialogOpen);
    const isArchivePageOpen = useUIStore((state) => state.isArchivePageOpen);
    const isIntegrationsCatalogOpen = useUIStore((state) => state.isIntegrationsCatalogOpen);
    const isUsageStatsPageOpen = useUIStore((state) => state.isUsageStatsPageOpen);
    const isSourceBoardOpen = useUIStore((state) => state.isSourceBoardOpen);
    const isOverviewOpen = useUIStore((state) => state.isOverviewOpen);
    const worktreesPageProjectId = useUIStore((state) => state.worktreesPageProjectId);
    const isSpacesPageOpen = useUIStore((state) => state.isolatedSpacesEnabled && state.spacesPageProjectId !== null);
    const isCommandPaletteOpen = useUIStore((state) => state.isCommandPaletteOpen);
    const isHelpDialogOpen = useUIStore((state) => state.isHelpDialogOpen);
    const isProjectActionsDialogOpen = useUIStore((state) => state.isProjectActionsDialogOpen);
    const isOpenCodeStatusDialogOpen = useUIStore((state) => state.isOpenCodeStatusDialogOpen);
    const isSpaceAccessDialogOpen = useSpacesStore((state) => state.accessDialog !== null);
    const isSpaceApplyDialogOpen = useSpacesStore((state) => state.applyDialog !== null);
    const isSpaceSetupOutputDialogOpen = useSpacesStore((state) => state.setupOutputDialog !== null);
    const openGuestPageId = useUIStore((state) => state.openGuestPageId);
    const guestPage = useOpenGuestPage(openGuestPageId);
    React.useEffect(() => {
        if (openGuestPageId && !guestPage) useUIStore.getState().forceCloseGuestPage(openGuestPageId);
    }, [openGuestPageId, guestPage]);
    React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
        resetGuestPageDirtyForRuntimeSwitch();
        useUIStore.getState().forceCloseGuestPage();
    }), []);
    React.useEffect(() => followZonePlacementOfOtherWindows(), []);
    useContextWindowOwner();
    const rawContextPanelDetached = useContextWindowStore((state) => state.detached);
    const contextPanelDetached = !editorLayout && rawContextPanelDetached;
    const railAtBottom = useUIStore((state) => !editorLayout && railDockOf(state.contextSurfaceZones) === 'bottom');
    const isSurfacePageOpen = isScheduledTasksPageOpen || isArchivePageOpen || isIntegrationsCatalogOpen || isUsageStatsPageOpen || isSourceBoardOpen || isOverviewOpen || Boolean(worktreesPageProjectId) || isSpacesPageOpen || isRunOverviewOpen || Boolean(guestPage);
    const mainRef = React.useRef<HTMLElement | null>(null);
    const pinChatWidth = usePinWidthThroughLayoutAnimation();
    React.useEffect(() => {
        if (!isSurfacePageOpen) return;
        return registerCloseTabTarget(() => useUIStore.getState().closeMainSurfaces(), mainRef, 1);
    }, [isSurfacePageOpen]);
    React.useLayoutEffect(() => {
        setChatCovered(isSurfacePageOpen);
    }, [isSurfacePageOpen]);
    React.useEffect(() => () => setChatCovered(false), []);

    React.useEffect(() => {
        const closeSurfacePages = () => useUIStore.getState().closeMainSurfaces();
        const unsubscribeSession = useSessionUIStore.subscribe((state, prev) => {
            const sessionSelected = Boolean(state.currentSessionId) && state.currentSessionId !== prev.currentSessionId;
            const draftOpened = Boolean(state.newSessionDraft?.open) && state.newSessionDraft !== prev.newSessionDraft;
            if (sessionSelected || draftOpened) closeSurfacePages();
        });
        return () => {
            unsubscribeSession();
        };
    }, []);
    const { isMobile } = useDeviceInfo();

    useUpdatePolling();
    useGuestUpdateNotice();


    React.useEffect(() => {
        const previous = useUIStore.getState().isMobile;
        if (previous !== isMobile) {
            setIsMobile(isMobile);
        }
    }, [isMobile, setIsMobile]);

    return (
        <DiagnosticDialogAvailableContext.Provider value><DiffWorkerProvider>
            <ProjectActionsProvider>
            <WorkspaceFrame>
                <OnDemand needed={isCommandPaletteOpen} load={loadCommandPalette} onFailure={() => useUIStore.getState().setCommandPaletteOpen(false)} />
                <OnDemand needed={isHelpDialogOpen} load={loadHelpDialog} onFailure={() => useUIStore.getState().setHelpDialogOpen(false)} />
                <OnDemand needed={isProjectActionsDialogOpen} load={loadProjectActionsDialog} onFailure={() => useUIStore.getState().setProjectActionsDialogOpen(false)} />
                <OnDemand needed={isOpenCodeStatusDialogOpen} load={loadOpenCodeStatusDialog} onFailure={() => useUIStore.getState().setOpenCodeStatusDialogOpen(false)} />
                <RunAutoFusion />
                <SessionDialogs />
                <LeadAppearanceHost />
                {isolatedSpacesEnabled ? (
                    <>
                        <OnDemand needed={isSpaceAccessDialogOpen} load={loadSpaceAccessDialog} onFailure={() => useSpacesStore.getState().closeAccessDialog()} />
                        <SpaceActionsSheet />
                        <OnDemand needed={isSpaceApplyDialogOpen} load={loadSpaceApplyDialog} onFailure={() => useSpacesStore.getState().closeApplyDialog()} />
                        <SpaceDeleteDialog />
                        <OnDemand needed={isSpaceSetupOutputDialogOpen} load={loadSpaceSetupOutputDialog} onFailure={() => useSpacesStore.getState().closeSetupOutputDialog()} />
                    </>
                ) : null}

                {/* Native start-side controls and the session entry points. */}
                <TitlebarLeftControls />
                {/* Classic's session column spans the header; editor's sits below it. */}
                <div className="oc-workspace flex flex-1 overflow-hidden" data-page-scroll-lock="true">
                    {!editorLayout && <SessionsSidebar isMobile={isMobile} />}
                    <div className="relative flex flex-1 min-w-0 flex-col overflow-y-clip" data-page-scroll-lock="true">
                        <Header />
                        <div className={cn('relative flex flex-1 min-h-0 overflow-hidden', railAtBottom && 'flex-col', hideEditorTopHeader && 'mt-1')} data-page-scroll-lock="true" data-workspace-frame="true">
                            {editorLayout && <SessionsSidebar isMobile={isMobile} editor />}
                            {editorLayout && <div data-page-scroll-lock="true" data-workspace-rail="true" className="shrink-0">
                                <ErrorBoundary><ContextPanelRail atStart /></ErrorBoundary>
                            </div>}
                            <div className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden" data-page-scroll-lock="true">
                                <div className="relative flex flex-1 min-h-0 overflow-hidden" data-page-scroll-lock="true" data-workspace-row="true">
                                    {/* The left zone takes no width while closed. */}
                                    {contextPanelDetached ? null : <ContextPanel zone="left" />}
                                    <EditorWorkspaceColumns enabled={editorLayout}>
                                    {/* The chat and right tool zone share the remaining width. */}
                                    <div className="relative flex flex-1 min-h-0 min-w-0 overflow-hidden" data-page-scroll-lock="true" data-chat-area="true">
                                        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-workspace-chat="true">
                                        <div className={cn('relative flex min-h-0 flex-1 flex-col overflow-hidden', editorLayout && 'oc-panel-edge mx-0.5 mb-1 rounded-[10px] bg-background')} data-chat-frame={editorLayout || undefined}>
                                        <div ref={setChatHeaderHost} className={cn('flex min-h-10 shrink-0 items-center border-b border-border px-2', !editorLayout && 'hidden')} />
                                        <main ref={mainRef} className={cn('min-h-0 flex-1 overflow-hidden relative', editorLayout && 'bg-background')} data-page-scroll-lock="true">
                                            <div ref={pinChatWidth} className={cn('absolute inset-0', isSurfacePageOpen && 'invisible')}>
                                                <ErrorBoundary><ChatView active={!isSettingsDialogOpen && !isSurfacePageOpen} /></ErrorBoundary>
                                            </div>
                                            <ErrorBoundary><OnDemand needed={isRunOverviewOpen} load={loadRunOverview} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            <ErrorBoundary><OnDemand needed={isScheduledTasksPageOpen} load={loadScheduledTasksDialog} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            <ErrorBoundary><OnDemand needed={isArchivePageOpen} load={loadArchiveView} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            <ErrorBoundary><OnDemand needed={isIntegrationsCatalogOpen} load={loadIntegrationsCatalogView} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            {isUsageStatsPageOpen && (
                                                <div className="absolute inset-0 z-10 bg-background">
                                                    <ErrorBoundary><OnDemand needed load={loadUsageStatsView} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                                </div>
                                            )}
                                            <OnDemand needed={isSourceBoardOpen} load={loadSourceBoardView} onFailure={closeMainSurfaces} />
                                            <ErrorBoundary><OnDemand needed={isOverviewOpen} load={loadOverviewView} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            <ErrorBoundary><OnDemand needed={Boolean(worktreesPageProjectId)} load={loadWorktreesView} onFailure={closeMainSurfaces} /></ErrorBoundary>
                                            {isSpacesPageOpen ? <ErrorBoundary><OnDemand needed load={loadSpacesView} onFailure={closeMainSurfaces} /></ErrorBoundary> : null}
                                            {guestPage && <div className="absolute inset-0 z-10 bg-background">
                                                <ErrorBoundary><GuestPagePane key={guestPage.id} guestId={guestPage.id} /></ErrorBoundary>
                                            </div>}
                                        </main>
                                        </div>
                                        {contextPanelDetached ? null : <ContextPanel zone="bottom" />}
                                        </div>
                                        <ContextPanel zone="right" />
                                        {contextPanelDetached ? null : (
                                            <>
                                                <ContextSurfacePanes />
                                                <ZoneDropOverlay />
                                                {!editorLayout && <ZoneFitArbiter />}
                                            </>
                                        )}
                                    </div>
                                    </EditorWorkspaceColumns>
                                    {editorLayout && <EditorWorkspaceFit />}
                                </div>
                            </div>
                            {!editorLayout && <div data-page-scroll-lock="true">
                                <ErrorBoundary>{contextPanelDetached ? <DetachedPanelRail horizontal={railAtBottom} /> : <ContextPanelRail />}</ErrorBoundary>
                            </div>}
                            <ErrorBoundary><GuestHosts /></ErrorBoundary>
                        </div>
                    </div>
                </div>

                {/* Settings: windowed dialog with blur */}
                <GuestFullscreenOverlay />
                {SettingsWindow ? (
                    <SettingsWindow
                        open={isSettingsDialogOpen}
                        onOpenChange={setSettingsDialogOpen}
                    />
                ) : null}
                {MotionTuningPanel ? (
                    <React.Suspense fallback={null}><MotionTuningPanel /></React.Suspense>
                ) : null}
            </WorkspaceFrame>
            </ProjectActionsProvider>
        </DiffWorkerProvider></DiagnosticDialogAvailableContext.Provider>
    );
};
