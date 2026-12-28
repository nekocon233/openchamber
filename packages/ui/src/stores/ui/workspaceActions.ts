import { selectMobileWorkStatusHiddenSections } from './preferences';
import { isContextPanelMode } from '@/lib/surfaces/modes';
import { validEditorSplitRatio } from '@/lib/workspace/editorSplit';
import { shownMobileWorkspaceTabs, storedMobileWorkspaceTabOrder } from '@/lib/mobileWorkspaceTabs';
import { carrySurfaceToZone, CONTEXT_ZONES, getZoneView, railDockOf, resolveZoneActiveTab, resolveZoneActiveTabId, withRailDock, withZoneView, zoneOfMode, getDefaultContextZone } from '@/lib/workspace/zones';
import { carryShownSurfaces } from '@/lib/contextWindow/layoutState';
import type { ContextZonePlacement } from '@/lib/workspace/zones';
import { sanitizeWorkStatusSectionOrder } from '@/components/chat/work-status/sections';
import { clampContextEditorTreeWidth, clampGitSidebarWidth, clampWorkflowsSidebarWidth } from './preferences';
import type { ContextPanelDirectoryState, UIStoreSlice } from './types';
import { normalizeDirectoryPath, clampContextZoneSize, clampContextPanelWidth, clampContextPanelHeight, nextTabTouchAt } from './contextTabs';
import {
  touchContextPanelState,
  clampContextPanelRoots,
  reconcileContextPanelPlacement,
  clearContextZoneReturnStack,
  pruneContextZoneReturnStacks,
  setContextZoneReturnStack,
  resolveContextZoneReturnTarget,
} from './contextPanelState';
import {
  canShareContextPanel,
  restoreRememberedPanels,
  sharedPanelClosed,
  sharedPanelInZone,
  sharedPanelMoved,
  sharedPanelsAfterRailMove,
  sharedPanelShown,
  startSharingPanels,
} from './sharedPanels';

export const createWorkspaceActions: UIStoreSlice<
  | 'setContextPanelWidth'
  | 'setContextPanelHeight'
  | 'setContextSurfaceZones'
  | 'setEditorChatSplitRatio'
  | 'setEditorToolPanelWidth'
  | 'setWorkspaceLayout'
  | 'toggleSidebar'
  | 'setSidebarOpen'
  | 'setSidebarFoldedForExpandedZone'
  | 'setSidebarFoldedForSide'
  | 'setSidebarWidth'
  | 'setContextRailOrder'
  | 'toggleContextEditorTree'
  | 'toggleContextEditor'
  | 'setContextEditorTreeWidth'
  | 'setGitSidebarWidth'
  | 'setWorkflowsSidebarWidth'
  | 'closeContextPanel'
  | 'toggleContextPanel'
  | 'closeContextZone'
  | 'toggleContextPanelExpanded'
  | 'setContextZoneSize'
  | 'setContextZoneExpandedChatSize'
  | 'moveContextSurfaceToZone'
  | 'setContextRailDock'
  | 'setPanelsRememberedPerFolder'
  | 'showSharedContextPanels'
  | 'setWorkStatusSectionExpanded'
  | 'setMessageQueueExpanded'
  | 'setWorkStatusScrollTop'
  | 'setWorkStatusOverlayOpen'
  | 'setWorkStatusSectionVisible'
  | 'setWorkStatusHiddenSections'
  | 'setMobileWorkStatusSectionVisible'
  | 'setMobileWorkStatusHiddenSections'
  | 'setWorkStatusSectionOrder'
  | 'setContextRailSurfaceVisible'
  | 'setContextRailHiddenSurfaces'
  | 'setMobileWorkspaceTabOrder'
  | 'setMobileWorkspaceTabVisible'
> = (set, get) => ({
  setContextPanelWidth: (directory, mode, width) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    if (!normalizedDirectory) {
      return;
    }

    set((state) => {
      const prev = state.contextPanelByDirectory[normalizedDirectory];
      const current = touchContextPanelState(prev, state.contextSurfaceZones, getDefaultContextZone(state.workspaceLayout));
      const clampedWidth = clampContextPanelWidth(width);
      const byDirectory = {
        ...state.contextPanelByDirectory,
        [normalizedDirectory]: {
          ...current,
          widthByMode: {
            ...current.widthByMode,
            [mode]: clampedWidth,
          },
        },
      };

      return { contextPanelByDirectory: clampContextPanelRoots(byDirectory, 20) };
    });
  },
  setContextPanelHeight: (directory, mode, height) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    if (!normalizedDirectory) {
      return;
    }

    set((state) => {
      const prev = state.contextPanelByDirectory[normalizedDirectory];
      const current = touchContextPanelState(prev, state.contextSurfaceZones, getDefaultContextZone(state.workspaceLayout));
      const byDirectory = {
        ...state.contextPanelByDirectory,
        [normalizedDirectory]: {
          ...current,
          heightByMode: {
            ...current.heightByMode,
            [mode]: clampContextPanelHeight(height),
          },
        },
      };

      return { contextPanelByDirectory: clampContextPanelRoots(byDirectory, 20) };
    });
  },
  setContextSurfaceZones: (placement) => {
    set((state) => {
      const current = state.contextSurfaceZones;
      if (Object.keys(current).length === Object.keys(placement).length
        && Object.entries(placement).every(([mode, zone]) => isContextPanelMode(mode) && current[mode] === zone)) return state;
      return {
        contextSurfaceZones: placement,
        contextPanelByDirectory: reconcileContextPanelPlacement(state.contextPanelByDirectory, placement, getDefaultContextZone(state.workspaceLayout)),
      };
    });
  },
  setEditorChatSplitRatio: (ratio) => {
    if (validEditorSplitRatio(ratio)) set({ editorChatSplitRatio: ratio });
  },
  setEditorToolPanelWidth: (width) => {
    if (Number.isFinite(width)) set({ editorToolPanelWidth: clampContextPanelWidth(width) });
  },
  setWorkspaceLayout: (layout) => {
    set((state) => state.workspaceLayout === layout ? state : {
      workspaceLayout: layout,
      isUsageStatsPageOpen: false,
      isEditorUsageStatsOpen: false,
      contextPanelByDirectory: reconcileContextPanelPlacement(state.contextPanelByDirectory, state.contextSurfaceZones, getDefaultContextZone(layout)),
    });
  },
  toggleSidebar: () => {
    set((state) => ({ isSidebarOpen: !state.isSidebarOpen }));
  },

  setSidebarOpen: (open) => {
    set((state) => state.isSidebarOpen === open ? state : { isSidebarOpen: open });
  },

  setSidebarFoldedForExpandedZone: (folded) => {
    set((state) => state.sidebarFoldedForExpandedZone === folded ? state : { sidebarFoldedForExpandedZone: folded });
  },

  setSidebarFoldedForSide: (side) => {
    set((state) => state.sidebarFoldedForSide === side ? state : { sidebarFoldedForSide: side });
  },

  setSidebarWidth: (width) => {
    set({ sidebarWidth: width });
  },

  setContextRailOrder: (order) => {
    const sanitized = Array.isArray(order)
      ? order.filter((id, index) => typeof id === 'string' && id.trim() !== '' && order.indexOf(id) === index)
      : [];
    set({ contextRailOrder: sanitized });
  },

  toggleContextEditorTree: () => {
    set((state) => (state.contextEditorTreeVisible && !state.contextEditorVisible
      ? { contextEditorTreeVisible: false, contextEditorVisible: true }
      : { contextEditorTreeVisible: !state.contextEditorTreeVisible }));
  },

  toggleContextEditor: () => {
    set((state) => (state.contextEditorVisible && !state.contextEditorTreeVisible
      ? { contextEditorVisible: false, contextEditorTreeVisible: true }
      : { contextEditorVisible: !state.contextEditorVisible }));
  },

  setContextEditorTreeWidth: (width) => {
    if (!Number.isFinite(width)) {
      return;
    }
    set({ contextEditorTreeWidth: clampContextEditorTreeWidth(width) });
  },

  setGitSidebarWidth: (width) => {
    if (!Number.isFinite(width)) {
      return;
    }
    set({ gitSidebarWidth: clampGitSidebarWidth(width) });
  },

  setWorkflowsSidebarWidth: (width) => {
    if (!Number.isFinite(width)) {
      return;
    }
    set({ workflowsSidebarWidth: clampWorkflowsSidebarWidth(width) });
  },

  closeContextPanel: (directory) => {
    get().closeContextZone(directory, 'right');
  },

  toggleContextPanel: (directory) => {
    const state = get();
    const panel = state.contextPanelByDirectory[directory];
    const defaultZone = getDefaultContextZone(state.workspaceLayout);
    const zone = defaultZone === 'left' ? 'left' : railDockOf(state.contextSurfaceZones);
    const view = panel ? getZoneView(panel, zone) : null;
    const tabId = panel && view
      ? resolveZoneActiveTabId(panel.tabs, state.contextSurfaceZones, zone, view.activeTabId, defaultZone)
      : null;
    if (view?.isOpen) state.closeContextZone(directory, zone);
    else if (tabId) state.setActiveContextPanelTab(directory, tabId);
    else state.openContextSurface(directory, 'git');
  },

  closeContextZone: (directory, zone, options) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    if (!normalizedDirectory) {
      return;
    }

    set((state) => {
      const prev = state.contextPanelByDirectory[normalizedDirectory];
      if (!prev || !getZoneView(prev, zone).isOpen) {
        return state;
      }

      const defaultZone = getDefaultContextZone(state.workspaceLayout);
      const current = touchContextPanelState(prev, state.contextSurfaceZones, defaultZone);
      const closedMode = options?.onlyHere ? undefined : resolveZoneActiveTab(current, state.contextSurfaceZones, zone, defaultZone)?.mode;
      const closed = closedMode ? sharedPanelClosed(state, closedMode) : {};
      if (options?.returnToPrevious) {
        const target = resolveContextZoneReturnTarget(
          current,
          state.contextSurfaceZones,
          zone,
          state.contextZoneReturnStack[normalizedDirectory]?.[zone],
          options.eligibleTabIds,
          defaultZone,
        );
        if (target) {
          const now = Date.now();
          const showsFile = target.tab.mode === 'file' && Boolean(target.tab.targetPath);
          const next = withZoneView({
            ...current,
            touchedAt: now,
            tabs: current.tabs.map((tab) => (tab.id === target.tab.id ? { ...tab, touchedAt: nextTabTouchAt() } : tab)),
          }, zone, { isOpen: true, activeTabId: target.tab.id });
          const byDirectory = {
            ...state.contextPanelByDirectory,
            [normalizedDirectory]: next,
          };
          const clamped = clampContextPanelRoots(byDirectory, 20);
          return {
            contextPanelByDirectory: clamped,
            contextZoneReturnStack: pruneContextZoneReturnStacks(
              setContextZoneReturnStack(
                state.contextZoneReturnStack,
                normalizedDirectory,
                zone,
                target.remainingStack,
              ),
              clamped,
            ),
            ...closed,
            ...sharedPanelShown({ ...state, ...closed }, target.tab.mode),
            contextEditorVisible: showsFile || state.contextEditorVisible,
          };
        }
      }

      const byDirectory = {
        ...state.contextPanelByDirectory,
        [normalizedDirectory]: withZoneView(current, zone, { isOpen: false }),
      };

      const clamped = clampContextPanelRoots(byDirectory, 20);
      return {
        ...closed,
        contextPanelByDirectory: clamped,
        contextZoneReturnStack: pruneContextZoneReturnStacks(
          clearContextZoneReturnStack(state.contextZoneReturnStack, normalizedDirectory, zone),
          clamped,
        ),
      };
    });
  },

  toggleContextPanelExpanded: (directory, zone = 'right') => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    if (!normalizedDirectory) {
      return;
    }

    set((state) => {
      const prev = state.contextPanelByDirectory[normalizedDirectory];
      const current = touchContextPanelState(prev, state.contextSurfaceZones, getDefaultContextZone(state.workspaceLayout));
      if (state.workspaceLayout === 'classic') return { expandedContextZone: state.expandedContextZone === zone ? null : zone };
      const expanded = !getZoneView(current, zone).expanded;
      let next = current;
      for (const other of CONTEXT_ZONES) {
        next = withZoneView(next, other, { expanded: other === zone ? expanded : false });
      }
      const byDirectory = {
        ...state.contextPanelByDirectory,
        [normalizedDirectory]: next,
      };

      return { contextPanelByDirectory: clampContextPanelRoots(byDirectory, 20), expandedContextZone: expanded ? zone : null };
    });
  },

  setContextZoneSize: (zone, size) => {
    set((state) => ({ contextZoneSizes: { ...state.contextZoneSizes, [zone]: clampContextZoneSize(zone, size) } }));
  },

  setContextZoneExpandedChatSize: (zone, size) => {
    if (!Number.isFinite(size)) return;
    set((state) => ({ contextZoneExpandedChatSizes: { ...state.contextZoneExpandedChatSizes, [zone]: Math.max(0, Math.round(size)) } }));
  },

  moveContextSurfaceToZone: (mode, zone) => {
    const initial = get();
    if (zoneOfMode(initial.contextSurfaceZones, mode, getDefaultContextZone(initial.workspaceLayout)) === zone) {
      return;
    }
    set((state) => {
      const defaultZone = getDefaultContextZone(state.workspaceLayout);
      const from = zoneOfMode(state.contextSurfaceZones, mode, defaultZone);
      if (from === zone && state.contextSurfaceZones[mode] === zone) {
        return state;
      }

      const placement: ContextZonePlacement = { ...state.contextSurfaceZones };
      if (state.workspaceLayout === 'classic' && railDockOf(placement) === zone && (zone === 'bottom' || state.sharedContextPanels)) {
        delete placement[mode];
      } else {
        placement[mode] = zone;
      }

      // Every project's panel follows, so the surface is where the user
      // put it whichever project they switch to.
      const byDirectory: Record<string, ContextPanelDirectoryState> = {};
      let contextZoneReturnStack = state.contextZoneReturnStack;
      for (const [directory, panel] of Object.entries(state.contextPanelByDirectory)) {
        const prevDest = getZoneView(panel, zone);
        const nextPanel = carrySurfaceToZone(panel, mode, from, zone, placement, defaultZone);
        const nextDest = getZoneView(nextPanel, zone);
        byDirectory[directory] = nextPanel;
        if (!getZoneView(nextPanel, from).isOpen) {
          contextZoneReturnStack = clearContextZoneReturnStack(contextZoneReturnStack, directory, from);
        }
        if (nextDest.isOpen && (nextDest.activeTabId !== prevDest.activeTabId || !prevDest.isOpen)) {
          contextZoneReturnStack = clearContextZoneReturnStack(contextZoneReturnStack, directory, zone);
        }
        const fromStack = contextZoneReturnStack[directory]?.[from];
        if (fromStack && fromStack.some((entry) => entry.mode === mode)) {
          contextZoneReturnStack = setContextZoneReturnStack(
            contextZoneReturnStack,
            directory,
            from,
            fromStack.filter((entry) => entry.mode !== mode),
          );
        }
      }

      return {
        contextSurfaceZones: placement,
        contextPanelByDirectory: byDirectory,
        ...sharedPanelMoved(state, mode, placement),
        contextZoneReturnStack,
        expandedContextZone: state.expandedContextZone === from ? null : state.expandedContextZone,
      };
    });
  },

  setContextRailDock: (dock) => {
    // Bottom rail docking only applies in classic layout; editor layout keeps left-rail behavior.
    if (get().workspaceLayout !== 'classic') {
      return;
    }
    if (railDockOf(get().contextSurfaceZones) === dock) {
      return;
    }
    set((state) => {
      if (state.workspaceLayout !== 'classic' || railDockOf(state.contextSurfaceZones) === dock) {
        return state;
      }
      const placement = withRailDock(state.contextSurfaceZones, dock);
      return {
        contextSurfaceZones: placement,
        contextPanelByDirectory: carryShownSurfaces(state.contextPanelByDirectory, state.contextSurfaceZones, placement),
        ...sharedPanelsAfterRailMove(state, placement),
        expandedContextZone: null,
        contextZoneReturnStack: {},
      };
    });
  },

  setPanelsRememberedPerFolder: (directory, remembered) => {
    set((state) => {
      const shared = state.sharedContextPanels;
      if (remembered === (shared === null)) return state;
      if (shared) {
        return {
          sharedContextPanels: null,
          sharedPanelsFollowedChat: false,
          contextPanelByDirectory: restoreRememberedPanels(state, shared),
          contextZoneReturnStack: {},
        };
      }
      return {
        sharedContextPanels: startSharingPanels(
          state.contextPanelByDirectory,
          state.contextSurfaceZones,
          normalizeDirectoryPath((directory || '').trim()),
          getDefaultContextZone(state.workspaceLayout),
        ),
      };
    });
  },

  showSharedContextPanels: (directory, available, arrived) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    if (!normalizedDirectory) return;
    for (const zone of CONTEXT_ZONES) {
      const state = get();
      if (!state.sharedContextPanels) return;
      const placement = state.contextSurfaceZones;
      const wanted = sharedPanelInZone(state.sharedContextPanels, placement, zone, getDefaultContextZone(state.workspaceLayout));
      if (arrived && !(wanted && arrived.includes(wanted))) continue;
      const panel = state.contextPanelByDirectory[normalizedDirectory];
      const tab = panel && getZoneView(panel, zone).isOpen ? resolveZoneActiveTab(panel, placement, zone, getDefaultContextZone(state.workspaceLayout)) : null;
      const shown = tab?.mode;
      if (shown && shown === wanted) {
        const showsOtherChat = shown !== 'pr' && Boolean(tab.targetDirectory || tab.targetSessionId);
        if (!showsOtherChat || arrived) continue;
        state.closeContextZone(normalizedDirectory, zone, { onlyHere: true });
        state.openContextSurface(normalizedDirectory, shown);
        continue;
      }
      if (shown === wanted || (shown && !canShareContextPanel(shown))) continue;
      if (wanted && available.includes(wanted)) state.openContextSurface(normalizedDirectory, wanted);
      else if (shown) state.closeContextZone(normalizedDirectory, zone, { onlyHere: true });
    }
    if (!get().sharedPanelsFollowedChat) set({ sharedPanelsFollowedChat: true });
  },

  setWorkStatusSectionExpanded: (sectionId, expanded) => {
    set((state) => (
      state.workStatusExpandedSections[sectionId] === expanded
        ? state
        : {
          workStatusExpandedSections: {
            ...state.workStatusExpandedSections,
            [sectionId]: expanded,
          },
        }
    ));
  },

  setMessageQueueExpanded: (expanded) => {
    set((state) => (state.messageQueueExpanded === expanded ? state : { messageQueueExpanded: expanded }));
  },

  setWorkStatusScrollTop: (scrollTop) => {
    const workStatusScrollTop = Math.max(0, scrollTop);
    set((state) => (state.workStatusScrollTop === workStatusScrollTop ? state : { workStatusScrollTop }));
  },




  setWorkStatusOverlayOpen: (open) => {
    set((state) => (state.workStatusOverlayOpen === open ? state : { workStatusOverlayOpen: open }));
  },

  setWorkStatusSectionVisible: (sectionId, visible) => {
    set((state) => {
      const hidden = state.workStatusHiddenSections;
      const isHidden = hidden.includes(sectionId);
      if (visible === !isHidden) return state;
      return {
        workStatusHiddenSectionsExplicit: true,
        workStatusHiddenSections: visible
          ? hidden.filter((entry) => entry !== sectionId)
          : [...hidden, sectionId],
      };
    });
  },

  setWorkStatusHiddenSections: (sectionIds) => {
    set({ workStatusHiddenSections: [...new Set(sectionIds)], workStatusHiddenSectionsExplicit: true });
  },

  setMobileWorkStatusSectionVisible: (sectionId, visible) => {
    set((state) => {
      const hidden = selectMobileWorkStatusHiddenSections(state);
      if (visible === !hidden.includes(sectionId)) return state;
      return {
        mobileWorkStatusHiddenSections: visible
          ? hidden.filter((entry) => entry !== sectionId)
          : [...hidden, sectionId],
      };
    });
  },

  setMobileWorkStatusHiddenSections: (sectionIds) => {
    set({ mobileWorkStatusHiddenSections: [...new Set(sectionIds)] });
  },

  setWorkStatusSectionOrder: (sectionIds) => {
    set({ workStatusSectionOrder: sanitizeWorkStatusSectionOrder(sectionIds), workStatusSectionOrderExplicit: true });
  },

  setContextRailSurfaceVisible: (surfaceId, visible) => {
    set((state) => {
      const hidden = state.contextRailHiddenSurfaces;
      const isHidden = hidden.includes(surfaceId);
      if (visible === !isHidden) return state;
      return {
        contextRailHiddenSurfaces: visible
          ? hidden.filter((entry) => entry !== surfaceId)
          : [...hidden, surfaceId],
      };
    });
  },

  setContextRailHiddenSurfaces: (surfaceIds) => {
    set({ contextRailHiddenSurfaces: [...new Set(surfaceIds)] });
  },

  setMobileWorkspaceTabOrder: (order, options) => {
    set((state) => ({ mobileWorkspaceTabOrder: storedMobileWorkspaceTabOrder(order, state.mobileWorkspaceTabOrder, options) }));
  },

  setMobileWorkspaceTabVisible: (tab, visible, extensions, options) => {
    set((state) => {
      const hidden = state.mobileWorkspaceHiddenTabs;
      const shown = new Set<string>(shownMobileWorkspaceTabs(state.mobileWorkspaceTabOrder, hidden, extensions, options));
      if (visible === shown.has(tab)) return state;
      if (visible) {
        return hidden.includes(tab) ? { mobileWorkspaceHiddenTabs: hidden.filter((entry) => entry !== tab) } : state;
      }
      if (shown.size <= 1) return state;
      // The all-hidden fallback can show tabs that are still in the saved hidden list.
      return { mobileWorkspaceHiddenTabs: [...hidden.filter((id) => !shown.has(id)), tab] };
    });
  },
});
