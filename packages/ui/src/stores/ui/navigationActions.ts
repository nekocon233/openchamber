import { clearGuestPageDirtyForGuest, guardGuestPageLeave } from '@/lib/guests/page-dirty';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import type { UIStore, UIStoreSlice, GuestFullscreenTarget } from './types';

const clearPageFullscreen = (
  state: { guestFullscreen: GuestFullscreenTarget | null },
  keepGuestPageId: string | null = null,
) => (
  state.guestFullscreen?.surface === 'page' && state.guestFullscreen.id !== keepGuestPageId
    ? { guestFullscreen: null }
    : {}
);

export const isChatCoveredByPage = (state: UIStore): boolean => state.runOverviewKey !== null || (!isMobileSurfaceRuntime() && (
  state.isScheduledTasksDialogOpen
  || state.isArchivePageOpen
  || state.isIntegrationsCatalogOpen
  || state.isUsageStatsPageOpen
  || state.isSourceBoardOpen
  || state.isOverviewOpen
  || state.worktreesPageProjectId !== null
  || (state.isolatedSpacesEnabled && state.spacesPageProjectId !== null)
  || state.openGuestPageId !== null
));

export const createNavigationActions: UIStoreSlice<
  | 'setGuestFullscreen'
  | 'toggleExpandedInput'
  | 'setExpandedInput'
  | 'setSessionSwitcherOpen'
  | 'setSessionDropdownOpen'
  | 'setPendingDiffFile'
  | 'setPendingCommentLocation'
  | 'setPendingTurnDiffFile'
  | 'setPendingFileNavigation'
  | 'setPendingFileFocusPath'
  | 'navigateToDiff'
  | 'consumePendingDiffFile'
  | 'setIsMobile'
  | 'toggleCommandPalette'
  | 'setCommandPaletteOpen'
  | 'toggleHelpDialog'
  | 'setHelpDialogOpen'
  | 'setProjectActionsDialogOpen'
  | 'setAboutDialogOpen'
  | 'setOpenCodeStatusDialogOpen'
  | 'setOpenCodeStatusText'
  | 'setSessionCreateDialogOpen'
  | 'setScheduledTasksDialogOpen'
  | 'setArchivePageOpen'
  | 'setIntegrationsCatalogOpen'
  | 'setUsageStatsPageOpen'
  | 'setSourceBoardOpen'
  | 'setOverviewOpen'
  | 'setWorktreesPageProjectId'
  | 'setSpacesPageProjectId'
  | 'setOpenGuestPage'
  | 'forceCloseGuestPage'
  | 'closeMainSurfaces'
  | 'setSettingsDialogOpen'
  | 'setNewWorktreeDialogOpen'
  | 'setModelSelectorOpen'
  | 'setSidebarSection'
  | 'setSettingsPage'
  | 'setSettingsProvidersClassificationRequested'
  | 'setSettingsProvidersOpenRequested'
  | 'requestSettingsJump'
  | 'openSettingsAt'
  | 'clearSettingsJumpRequest'
  | 'setSettingsProvidersConnectRequested'
  | 'setSettingsProjectPath'
  | 'setSettingsProjectsSelectedId'
  | 'setSettingsRemoteInstancesSelectedId'
  | 'setEventStreamStatus'
  | 'setRunOverviewKey'
  | 'requestParallelComposer'
  | 'consumeParallelComposerRequest'
  | 'setTimelineDialogOpen'
  | 'setPromptNavigatorPanelOpen'
  | 'togglePromptNavigatorPanel'
  | 'setImagePreviewOpen'
  | 'viewPagerPage'
  | 'setViewPagerPage'
> = (set, get) => ({
  setGuestFullscreen: (target) => {
    set({ guestFullscreen: target });
  },
  toggleExpandedInput: () => {
    set((state) => ({ isExpandedInput: !state.isExpandedInput }));
  },

  setExpandedInput: (value) => {
    if (get().isExpandedInput === value) return;
    set({ isExpandedInput: value });
  },
  setSessionSwitcherOpen: (open) => {
    if (get().isSessionSwitcherOpen === open) {
      return;
    }
    set({ isSessionSwitcherOpen: open });
  },

  setSessionDropdownOpen: (open) => {
    if (get().isSessionDropdownOpen === open) {
      return;
    }
    set({ isSessionDropdownOpen: open });
  },

  setPendingDiffFile: (filePath, staged = false, scope = null) => {
    set({
      pendingDiffFile: filePath,
      pendingDiffStaged: filePath ? staged : false,
      pendingDiffScope: filePath ? scope : null,
    });
  },

  setPendingCommentLocation: (location) => {
    set({ pendingCommentLocation: location });
  },

  setPendingTurnDiffFile: (request) => {
    set({ pendingTurnDiffFile: request });
  },

  setPendingFileNavigation: (navigation) => {
    set({ pendingFileNavigation: navigation });
  },

  setPendingFileFocusPath: (path) => {
    set({ pendingFileFocusPath: path });
  },

  navigateToDiff: (filePath, staged = false, scope = null) => {
    set({ pendingDiffFile: filePath, pendingDiffStaged: staged, pendingDiffScope: scope });
  },

  consumePendingDiffFile: () => {
    const { pendingDiffFile } = get();
    if (pendingDiffFile) {
      set({ pendingDiffFile: null, pendingDiffStaged: false, pendingDiffScope: null });
    }
    return pendingDiffFile;
  },

  setIsMobile: (isMobile) => {
    set({ isMobile });
  },

  toggleCommandPalette: () => {
    set((state) => ({ isCommandPaletteOpen: !state.isCommandPaletteOpen }));
  },

  setCommandPaletteOpen: (open) => {
    set({ isCommandPaletteOpen: open });
  },

  toggleHelpDialog: () => {
    set((state) => ({ isHelpDialogOpen: !state.isHelpDialogOpen }));
  },

  setHelpDialogOpen: (open) => {
    set({ isHelpDialogOpen: open });
  },

  setProjectActionsDialogOpen: (open) => {
    set({ isProjectActionsDialogOpen: open });
  },

  setAboutDialogOpen: (open) => {
    set({ isAboutDialogOpen: open });
  },

  setOpenCodeStatusDialogOpen: (open) => {
    set({ isOpenCodeStatusDialogOpen: open });
  },

  setOpenCodeStatusText: (text) => {
    set({ openCodeStatusText: text });
  },

  setSessionCreateDialogOpen: (open) => {
    set({ isSessionCreateDialogOpen: open });
  },

  setScheduledTasksDialogOpen: (open) => {
    const apply = () => set((state) => (open
      ? { isScheduledTasksDialogOpen: true, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isScheduledTasksDialogOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setArchivePageOpen: (open) => {
    const apply = () => set((state) => (open
      ? { isArchivePageOpen: true, archivePageOpenCount: state.archivePageOpenCount + 1, isUsageStatsPageOpen: false, isIntegrationsCatalogOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isArchivePageOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setIntegrationsCatalogOpen: (open) => {
    const apply = () => set((state) => (open
      ? { isIntegrationsCatalogOpen: true, isArchivePageOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isIntegrationsCatalogOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setUsageStatsPageOpen: (open) => {
    if (get().workspaceLayout === 'editor') {
      set({ isEditorUsageStatsOpen: open });
      return;
    }
    const apply = () => set((state) => (open
      ? { isUsageStatsPageOpen: true, isSourceBoardOpen: false, isOverviewOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isUsageStatsPageOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setSourceBoardOpen: (open) => {
    const apply = () => set((state) => (open
      ? { isSourceBoardOpen: true, isOverviewOpen: false, isUsageStatsPageOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isSourceBoardOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setOverviewOpen: (open) => {
    // Without the feature there is no page to open, whatever asks for it.
    if (open && !get().overviewFeatureAvailable) return;
    const apply = () => set((state) => (open
      ? { isOverviewOpen: true, isSourceBoardOpen: false, isUsageStatsPageOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isScheduledTasksDialogOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { isOverviewOpen: false }));
    if (open && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setWorktreesPageProjectId: (projectId) => {
    const apply = () => set((state) => (projectId
      ? { worktreesPageProjectId: projectId, spacesPageProjectId: null, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { worktreesPageProjectId: null }));
    if (projectId && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setSpacesPageProjectId: (projectId) => {
    const apply = () => set((state) => (projectId
      ? { spacesPageProjectId: projectId, worktreesPageProjectId: null, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, runOverviewKey: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { spacesPageProjectId: null }));
    if (projectId && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  setOpenGuestPage: (id) => {
    const current = get().openGuestPageId;
    if (current === id) return;
    const apply = () => {
      set((state) => id ? { openGuestPageId: id, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, runOverviewKey: null, ...clearPageFullscreen(state, id) }
        : { openGuestPageId: null, ...clearPageFullscreen(state) });
    };
    if (current !== null) {
      guardGuestPageLeave(apply);
      return;
    }
    apply();
  },

  forceCloseGuestPage: (expectedId) => {
    const current = get().openGuestPageId;
    if (!current) return;
    if (expectedId !== undefined && current !== expectedId) return;
    clearGuestPageDirtyForGuest(current);
    set((state) => ({ openGuestPageId: null, ...clearPageFullscreen(state) }));
  },

  closeMainSurfaces: () => {
    const state = get();
    if (!state.isScheduledTasksDialogOpen && !state.isArchivePageOpen && !state.isIntegrationsCatalogOpen && !state.isUsageStatsPageOpen && !state.isSourceBoardOpen && !state.isOverviewOpen && !state.worktreesPageProjectId && !state.spacesPageProjectId && !state.runOverviewKey && !state.openGuestPageId && state.guestFullscreen?.surface !== 'page') {
      return;
    }
    const apply = () => {
      set((current) => ({
        isScheduledTasksDialogOpen: false,
        isArchivePageOpen: false,
        isIntegrationsCatalogOpen: false,
        isUsageStatsPageOpen: false,
        isSourceBoardOpen: false,
        isOverviewOpen: false,
        worktreesPageProjectId: null,
        spacesPageProjectId: null,
        runOverviewKey: null,
        openGuestPageId: null, ...clearPageFullscreen(current),
      }));
    };
    if (state.openGuestPageId !== null) {
      guardGuestPageLeave(apply);
      return;
    }
    apply();
  },

  setSettingsDialogOpen: (open) => {
    set((state) => {
      if (!open) {
        return { isSettingsDialogOpen: false };
      }
      if (state.settingsHasOpenedOnce) {
        return { isSettingsDialogOpen: true };
      }
      return { isSettingsDialogOpen: true, settingsHasOpenedOnce: true };
    });
  },

  setNewWorktreeDialogOpen: (open, project = null) => {
    set(open ? { isNewWorktreeDialogOpen: true, newWorktreeDialogProject: project } : { isNewWorktreeDialogOpen: false });
  },

  setModelSelectorOpen: (open) => {
    set({ isModelSelectorOpen: open });
  },

  setSidebarSection: (section) => {
    set({ sidebarSection: section });
  },

  setSettingsPage: (slug) => {
    set({ settingsPage: slug });
  },

  setSettingsProvidersClassificationRequested: (requested) => {
    set({ settingsProvidersClassificationRequested: requested });
  },

  setSettingsProvidersOpenRequested: (providerId) => {
    set({ settingsProvidersOpenRequested: providerId });
  },

  requestSettingsJump: (page, itemId = null) => {
    set({ settingsJumpRequest: { page, itemId } });
  },

  openSettingsAt: (page, itemId = null) => {
    get().requestSettingsJump(page, itemId);
    get().setSettingsDialogOpen(true);
  },

  clearSettingsJumpRequest: () => {
    set({ settingsJumpRequest: null });
  },

  setSettingsProvidersConnectRequested: (requested) => {
    set({ settingsProvidersConnectRequested: requested });
  },

  setSettingsProjectPath: (path) => {
    const trimmed = path?.trim();
    set({ settingsProjectPath: trimmed ? trimmed : null });
  },

  setSettingsProjectsSelectedId: (projectId) => {
    set({ settingsProjectsSelectedId: projectId });
  },

  setSettingsRemoteInstancesSelectedId: (instanceId) => {
    set({ settingsRemoteInstancesSelectedId: instanceId });
  },

  setEventStreamStatus: (status, hint) => {
    set({
      eventStreamStatus: status,
      eventStreamHint: hint ?? null,
    });
  },

  setRunOverviewKey: (runKey) => {
    const apply = () => set((state) => (runKey
      ? { runOverviewKey: runKey, isSessionSwitcherOpen: false, isScheduledTasksDialogOpen: false, isArchivePageOpen: false, isIntegrationsCatalogOpen: false, isUsageStatsPageOpen: false, isSourceBoardOpen: false, isOverviewOpen: false, worktreesPageProjectId: null, spacesPageProjectId: null, openGuestPageId: null, ...clearPageFullscreen(state) }
      : { runOverviewKey: null }));
    if (runKey && get().openGuestPageId) guardGuestPageLeave(apply);
    else apply();
  },

  requestParallelComposer: (prompt = '', options) => {
    set((state) => ({
      parallelComposerRequest: { id: (state.parallelComposerRequest?.id ?? 0) + 1, prompt, isolate: options?.isolate === true, plan: options?.plan ?? null },
      isSessionSwitcherOpen: false,
    }));
  },

  consumeParallelComposerRequest: (id) => {
    if (get().parallelComposerRequest?.id !== id) return;
    set({ parallelComposerRequest: null });
  },

  setTimelineDialogOpen: (open) => {
    set({ isTimelineDialogOpen: open });
  },

  setPromptNavigatorPanelOpen: (open) => {
    set({ isPromptNavigatorPanelOpen: open });
  },

  togglePromptNavigatorPanel: () => {
    set((state) => ({ isPromptNavigatorPanelOpen: !state.isPromptNavigatorPanelOpen }));
  },

  setImagePreviewOpen: (open) => {
    set({ isImagePreviewOpen: open });
  },

  viewPagerPage: 'center',

  setViewPagerPage: (page: 'left' | 'center' | 'right') => {
    set({ viewPagerPage: page });
    set({ isSessionSwitcherOpen: page === 'left' });
  },
});
