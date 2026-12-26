import React from 'react';
import { useStableCallback } from '@/hooks/useStableCallback';
import { WindowMouseSensor } from '@/lib/windowMouseSensor';
import { ScrollShadow, ScrollShadowBands } from '@/components/ui/ScrollShadow';
import { useSharedPagesSurfaceShown } from '@/components/chat/sharePages/sharedPagesShown';
import { countWaitingReceivedPages, useReceivedPagesStore } from '@/components/chat/sharePages/received/receivedPagesStore';
import { WaitingReceivedPagesBadge } from '@/components/chat/sharePages/received/WaitingReceivedPagesBadge';
import { TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { useDefaultContextZone, useIsEditorWorkspaceLayout } from './workspaceLayout';
import { DESKTOP_PANEL_MODE, getEditorDesktopTabState } from '@/lib/workspace/editorTabs';
import {
  DndContext,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  rectSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { Icon } from '@/components/icon/Icon';

const restrictToVerticalRail: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
  let y = transform.y;
  if (draggingNodeRect && containerNodeRect) {
    const minY = containerNodeRect.top - draggingNodeRect.top;
    const maxY = containerNodeRect.bottom - draggingNodeRect.bottom;
    y = Math.min(Math.max(y, minY), maxY);
  }
  return { ...transform, x: 0, y };
};
const restrictToHorizontalRail: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
  let x = transform.x;
  if (draggingNodeRect && containerNodeRect) {
    const minX = containerNodeRect.left - draggingNodeRect.left;
    const maxX = containerNodeRect.right - draggingNodeRect.right;
    x = Math.min(Math.max(x, minX), maxX);
  }
  return { ...transform, x, y: 0 };
};
const VERTICAL_RAIL_MODIFIERS: Modifier[] = [restrictToVerticalRail];
const HORIZONTAL_RAIL_MODIFIERS: Modifier[] = [restrictToHorizontalRail];
import type { IconName } from '@/components/icon/icons';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useDraftRemoteTarget } from '@/lib/locations/useDraftRemoteTarget';
import { panelContentDirectory } from '@/lib/spaces/space-creation-requests';
import { useDeviceInfo } from '@/lib/device';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import {
  getVisibleContextRailSurfaces,
  sortContextSurfaces,
  type ContextSurfaceDescriptor,
} from '@/lib/surfaces/registry';
import {
  formatShortcutForDisplay,
  getEffectiveShortcutCombo,
  getEffectiveShortcutPrefix,
  isShortcutPrefixHeld,
  UNASSIGNED_SHORTCUT,
} from '@/lib/shortcuts';
import { cn } from '@/lib/utils';
import { useGitStore } from '@/stores/useGitStore';
import { useProjectRepositories } from '@/hooks/useProjectRepositories';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { countChangedFiles } from '@/lib/projectRepositories';
import { sessionEvents } from '@/lib/sessionEvents';
import {
  areSourceControlAccountsDisconnected,
  hasConnectedProviderInAuthEntries,
  hasConnectedSourceControlAccount,
  useSourceControlAuthStore,
} from '@/stores/useSourceControlAuthStore';
import { useSourceControlProvider, useSourceControlProviders } from '@/lib/source-control/providers/registry';
import type { SourceControlProviderDescriptor } from '@/lib/source-control/providers/descriptor';
import { PROVIDER_FALLBACK_ICON, providerIconSrc, providerSpriteName } from '@/components/sourceControl/providerIconSprite';
import { useRepositoryHost, useRepositoryHostProvider } from '@/components/references/referenceSources';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { pullRequestNavigationKey, usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useGuestSurfaces } from '@/hooks/useGuestSurfaces';
import { useSharedContextPanels } from '@/hooks/useSharedContextPanels';
import { useGuestBadgeStore } from '@/lib/guests/badge-store';
import { useGuestListeningStore } from '@/lib/guests/microphone';
import { isPluginContextPanelMode, pluginIdFromMode } from '@/lib/surfaces/modes';
import { railDockOf, shownContextModes, zoneOfMode } from '@/lib/workspace/zones';
import { ContextRailSurfacesDialog } from './ContextRailSurfacesDialog';
import { useContextPanelDetach } from './useContextPanelDetach';
import { isContextWindow } from '@/lib/contextWindow/role';
import { returnPanelToOwner } from '@/lib/contextWindow/panel';
import { ContextRailTooltipDetails } from './ContextRailUsage';
import { preloadContextSurface } from './contextSurfaceLoaders';
import { ZoneMoveMenuItems } from './ZoneMoveMenuItems';
import { startZoneDragGesture, type ZoneDragGesture } from './zoneDrag';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useSubagentsSurfaceShown } from '@/components/chat/subagents/panel';
import { useLeadView } from '@/hooks/useLeadView';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useLeadSessionSelector } from '@/sync/live-session-hooks';
import { getLeadDigest } from '@/lib/sessionLead';
import { useWorkflowsSurfaceShown } from '@/lib/workflows/panel';
import { AppActions } from './AppActions';
import { SessionsRailToggle } from './SessionsRailToggle';

const RAIL_TOOLTIP_DELAY_MS = 150;
const RAIL_SCROLL_FADE_PX = 24;
const RAIL_DRAG_OUT_PX = 16;
const RAIL_NUMBER_HOLD_DELAY_MS = 500;
const EMPTY_TABS: never[] = [];
const countLeadQuestions = (session: Parameters<typeof getLeadDigest>[0]) => getLeadDigest(session)?.questions.length ?? 0;

type RailItemProps = {
  surface: ContextSurfaceDescriptor;
  isActive: boolean;
  showActivityDot: boolean;
  label: string;
  description: string;
  badgeCount?: number | null;
  badgeAriaLabel?: string | null;
  badgeDescription?: string | null;
  listening?: boolean;
  orderNumber?: number | null;
  showOrderNumber?: boolean;
  tooltipSide: 'left' | 'right' | 'top';
  canMoveZone: boolean;
  onSelect: (surface: ContextSurfaceDescriptor) => void;
};

const ContextPanelRailItem = React.memo<RailItemProps>(({
  surface,
  isActive,
  showActivityDot,
  label,
  description,
  badgeCount,
  badgeAriaLabel,
  badgeDescription,
  listening = false,
  orderNumber,
  showOrderNumber,
  tooltipSide,
  canMoveZone,
  onSelect,
}) => {
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const surfacePrefix = getEffectiveShortcutPrefix('switch_context_surface', shortcutOverrides);
  const surfaceShortcut = surfacePrefix && surfacePrefix !== UNASSIGNED_SHORTCUT && orderNumber != null && orderNumber <= 10
    ? formatShortcutForDisplay(`${surfacePrefix}+${orderNumber === 10 ? '0' : orderNumber}`)
    : undefined;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: surface.id,
  });

  const hasBadge = badgeCount != null && badgeCount > 0;

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('relative', isDragging && 'z-10 opacity-70')}
    >
    <ContextMenu disabled={!canMoveZone}>
    <ContextMenuTrigger render={<div />}>
      <Tooltip delayDuration={RAIL_TOOLTIP_DELAY_MS}>
        <TooltipTrigger asChild>
          <button
            type="button"
            {...attributes}
            {...listeners}
            onPointerEnter={() => preloadContextSurface(surface.mode)}
            onClick={() => onSelect(surface)}
            aria-label={badgeAriaLabel ?? label}
            aria-pressed={isActive}
            data-context-surface={surface.id}
            className={cn(
              'flex h-7 w-7 touch-none select-none items-center justify-center rounded-md transition-colors',
              isActive
                ? 'oc-selected text-interactive-selection-foreground'
                : 'oc-quiet-icon hover:text-foreground',
            )}
          >
            <GuestIcon
              icon={surface.icon}
              iconSrc={surface.iconSrc}
              className="size-[1.0625rem]"
            />
            {showOrderNumber && orderNumber != null && orderNumber <= 10 ? (
              <span
                aria-hidden="true"
                className="absolute inset-e-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-muted px-1 text-[0.625rem] font-medium leading-none text-muted-foreground"
              >
                {orderNumber === 10 ? '0' : orderNumber}
              </span>
            ) : listening ? (
              <span
                aria-hidden="true"
                className="absolute inset-e-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--status-error)]"
              />
            ) : hasBadge && (surface.id === 'pages' || surface.id === 'subagents') ? (
              <WaitingReceivedPagesBadge count={badgeCount} className="inset-e-0 top-0" />
            ) : hasBadge ? (
              <span
                aria-hidden="true"
                className="absolute inset-e-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--status-info)]"
              />
            ) : showActivityDot ? (
              <span
                aria-hidden="true"
                className="absolute inset-e-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--status-info)]"
              />
            ) : null}
          </button>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide} sideOffset={8} className="max-w-72 break-words">
          <div className="flex flex-col gap-0.5">
            <TooltipLabelWithShortcut label={label} shortcut={surface.id === 'terminal' ? formatShortcutForDisplay(getEffectiveShortcutCombo('toggle_terminal', shortcutOverrides), '') : surfaceShortcut} />
            <span className="typography-micro text-muted-foreground">{description}</span>
            {badgeDescription ? (
              <span className="typography-micro text-muted-foreground">{badgeDescription}</span>
            ) : null}
            {surface.id === 'context' ? <ContextRailTooltipDetails /> : null}
          </div>
        </TooltipContent>
      </Tooltip>
    </ContextMenuTrigger>
    <ContextMenuContent>
      <ZoneMoveMenuItems mode={surface.mode} />
    </ContextMenuContent>
    </ContextMenu>
    </div>
  );
});

type RailIcon = { icon: IconName; iconSrc?: string };

const trackerRailIcon = (descriptor: SourceControlProviderDescriptor | null): RailIcon => {
  if (!descriptor) return { icon: 'ticket-2' };
  const sprite = providerSpriteName(descriptor, 'line');
  return sprite ? { icon: sprite } : { icon: PROVIDER_FALLBACK_ICON, iconSrc: providerIconSrc(descriptor) };
};

export const ContextPanelRail: React.FC<{ atStart?: boolean }> = ({ atStart = false }) => {
  const { t, direction } = useI18n();
  const defaultZone = useDefaultContextZone();
  const editorLayout = useIsEditorWorkspaceLayout();
  const horizontal = useUIStore((state) => !editorLayout && !atStart && railDockOf(state.contextSurfaceZones) === 'bottom');
  const workspaceSide: 'left' | 'right' = atStart !== (direction === 'rtl') ? 'right' : 'left';
  const tooltipSide: 'left' | 'right' | 'top' = horizontal ? 'top' : workspaceSide;
  const inContextWindow = isContextWindow();
  const detachPanel = useContextPanelDetach();
  const effectiveDirectory = useEffectiveDirectory();
  const directoryKey = effectiveDirectory ? normalizeContextPanelDirectoryKey(effectiveDirectory) : '';

  const panelState = useUIStore((state) => (directoryKey ? state.contextPanelByDirectory[directoryKey] : undefined));
  const contextRailOrder = useUIStore((state) => state.contextRailOrder);
  const contextRailHiddenSurfaces = useUIStore((state) => state.contextRailHiddenSurfaces);
  const showAllWorkspaceProjects = useUIStore((state) => state.showAllWorkspaceProjects === true);
  const setContextRailOrder = useUIStore((state) => state.setContextRailOrder);
  const openContextSurface = useUIStore((state) => state.openContextSurface);
  const closeContextZone = useUIStore((state) => state.closeContextZone);
  const contextSurfaceZones = useUIStore((state) => state.contextSurfaceZones);
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const providers = useSourceControlProviders();
  const sourceControlDisconnected = useSourceControlAuthStore(areSourceControlAccountsDisconnected);
  const sourceControlConnected = useSourceControlAuthStore((state) => hasConnectedSourceControlAccount(state.entries, directoryKey || undefined));
  const repositoryProvider = useRepositoryHostProvider(directoryKey || null);
  const trackerDescriptor = useSourceControlProvider(repositoryProvider === 'none' ? null : repositoryProvider ?? providers[0]?.id);
  const changeRequestTerm = repositoryProvider === 'none' ? 'pullRequest' : trackerDescriptor.terminology.changeRequest;
  const githubConnected = useSourceControlAuthStore((state) => hasConnectedProviderInAuthEntries(state.entries, 'github'));
  const githubDisconnected = useSourceControlAuthStore((state) => areSourceControlAccountsDisconnected(state, 'github'));
  const hasLinkedCiRun = usePullRequestSelectionStore((state) => Boolean(state.ciOpenRequests.get(
    pullRequestNavigationKey(getRuntimeKey(), normalizePath(directoryKey) ?? directoryKey),
  )?.link));
  const { screenWidth } = useDeviceInfo();
  const gitRoot = panelContentDirectory(useDraftRemoteTarget(), effectiveDirectory ?? null);

  const surfaceSwitchPrefix = React.useMemo(
    () => getEffectiveShortcutPrefix('switch_context_surface', shortcutOverrides),
    [shortcutOverrides],
  );
  const [revealNumbers, setRevealNumbers] = React.useState(false);

  React.useEffect(() => {
    const held = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consumedWhileHeld = false;

    const isDigitKey = (key: string) => key.length === 1 && key >= '0' && key <= '9';

    const update = () => {
      const armed = isShortcutPrefixHeld(surfaceSwitchPrefix, held);
      if (armed) {
        if (!consumedWhileHeld && timer === null) {
          timer = setTimeout(() => setRevealNumbers(true), RAIL_NUMBER_HOLD_DELAY_MS);
        }
      } else {
        consumedWhileHeld = false;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        setRevealNumbers(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      held.add(e.key.toLowerCase());
      if (isDigitKey(e.key) && isShortcutPrefixHeld(surfaceSwitchPrefix, held)) {
        consumedWhileHeld = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        setRevealNumbers(false);
        return;
      }
      update();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      held.delete(e.key.toLowerCase());
      update();
    };
    const onWindowBlur = () => {
      held.clear();
      consumedWhileHeld = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      setRevealNumbers(false);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onWindowBlur);
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [surfaceSwitchPrefix]);

  const sensors = useSensors(
    useSensor(WindowMouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );

  const guestSurfaces = useGuestSurfaces();
  const guestBadges = useGuestBadgeStore((state) => state.countByGuest);
  const guestListening = useGuestListeningStore((state) => state.captureCountByGuest);
  const clearGuestBadge = useGuestBadgeStore((state) => state.clearBadge);
  const tabs = panelState?.tabs ?? EMPTY_TABS;
  const workflowsShown = useWorkflowsSurfaceShown(effectiveDirectory || null);
  const receivedPagesShown = useSharedPagesSurfaceShown();
  const waitingPagesCount = useReceivedPagesStore(countWaitingReceivedPages);
  const subagentsShown = useSubagentsSurfaceShown();
  const currentId = useSessionUIStore((state) => state.currentSessionId);
  const { key: lead } = useLeadView(currentId, effectiveDirectory || undefined);
  const waiting = useLeadSessionSelector(currentId, effectiveDirectory || undefined, countLeadQuestions);
  // One surface per open zone is on screen; each lights its rail icon.
  const shownModes = React.useMemo(() => {
    const modes = shownContextModes(panelState, contextSurfaceZones, defaultZone);
    if (editorLayout && getEditorDesktopTabState(panelState, contextSurfaceZones, defaultZone) === 'active') {
      modes.add(DESKTOP_PANEL_MODE);
    }
    return modes;
  }, [contextSurfaceZones, defaultZone, editorLayout, panelState]);
  const pullRequestsAvailable = sourceControlConnected || (showAllWorkspaceProjects && githubConnected);
  const surfaces = React.useMemo(() => {
    if (!directoryKey) return [];
    return getVisibleContextRailSurfaces({
      railOrder: contextRailOrder,
      hiddenSurfaces: contextRailHiddenSurfaces,
      isVSCode: isVSCodeRuntime(),
      screenWidth,
      tabs,
      sourceControlConnected: pullRequestsAvailable,
      githubConnected,
      showAllWorkspaceProjects,
      repositoryProvider,
      workflowsShown,
      receivedPagesShown,
      subagentsShown,
      extras: guestSurfaces,
    }).map((surface) => {
      if (lead && surface.id === 'subagents') return { ...surface, labelKey: 'overview.title' as const, icon: 'lead' as const };
      return surface.id === 'pr' ? { ...surface, ...trackerRailIcon(repositoryProvider === 'none' ? null : trackerDescriptor) } : surface;
    });
  }, [contextRailHiddenSurfaces, contextRailOrder, directoryKey, lead, githubConnected, guestSurfaces, pullRequestsAvailable, receivedPagesShown, repositoryProvider, screenWidth, showAllWorkspaceProjects, subagentsShown, tabs, trackerDescriptor, workflowsShown]);
  useSharedContextPanels(directoryKey, surfaces);
  const showsGitBadge = surfaces.some((surface) => surface.id === 'git');
  const repositories = useProjectRepositories(gitRoot, { visible: showsGitBadge, background: true });
  const changedFilesCount = showsGitBadge ? countChangedFiles(repositories) : 0;
  const { gitDirectory } = repositories;
  const { git } = useRuntimeAPIs();
  const ensureGitStatus = useGitStore((state) => state.ensureStatus);
  const fetchGitStatus = useGitStore((state) => state.fetchStatus);
  React.useEffect(() => {
    if (showsGitBadge || !git || !gitRoot || !gitDirectory || gitDirectory === gitRoot) return;
    void runBackgroundNetworkTask(() => ensureGitStatus(gitDirectory, git));
    const root = normalizePath(gitRoot);
    const repository = normalizePath(gitDirectory);
    return sessionEvents.onGitRefreshHint((hint) => {
      const hinted = normalizePath(hint.directory);
      if (hinted !== root && hinted !== repository) return;
      void runBackgroundNetworkTask(() => fetchGitStatus(gitDirectory, git, { silent: true }));
    });
  }, [ensureGitStatus, fetchGitStatus, git, gitDirectory, gitRoot, showsGitBadge]);

  const hasTrackerItems = tabs.some((tab) => tab.mode === 'pr' && tab.targetPath);
  const ciOnGitLab = useRepositoryHost(
    !showAllWorkspaceProjects && shownModes.has('ci') && repositoryProvider === 'gitlab' ? directoryKey : null,
  )?.provider === 'gitlab';
  React.useEffect(() => {
    if (!directoryKey || !sourceControlDisconnected || pullRequestsAvailable || hasTrackerItems || !shownModes.has('pr')) {
      return;
    }
    closeContextZone(directoryKey, zoneOfMode(contextSurfaceZones, 'pr', defaultZone));
  }, [closeContextZone, contextSurfaceZones, defaultZone, directoryKey, hasTrackerItems, pullRequestsAvailable, shownModes, sourceControlDisconnected]);
  React.useEffect(() => {
    if (!directoryKey || !shownModes.has('ci') || hasLinkedCiRun || (!githubDisconnected && !ciOnGitLab)) {
      return;
    }
    closeContextZone(directoryKey, zoneOfMode(contextSurfaceZones, 'ci', defaultZone));
  }, [ciOnGitLab, closeContextZone, contextSurfaceZones, defaultZone, directoryKey, githubDisconnected, hasLinkedCiRun, shownModes]);

  const [isSurfacesDialogOpen, setIsSurfacesDialogOpen] = React.useState(false);

  const railRef = React.useRef<HTMLElement | null>(null);
  const zoneGestureRef = React.useRef<ZoneDragGesture | null>(null);
  const handleDragStart = React.useCallback((event: DragStartEvent) => {
    const surface = surfaces.find((entry) => entry.id === event.active.id);
    const railRect = railRef.current?.getBoundingClientRect();
    if (!surface || !railRect || (editorLayout && surface.mode === DESKTOP_PANEL_MODE)) return;
    zoneGestureRef.current?.cancel();
    zoneGestureRef.current = startZoneDragGesture({
      mode: surface.mode,
      label: surface.label ?? t(changeRequestCopy(surface.labelKey, changeRequestTerm)),
      icon: surface.icon,
      iconSrc: surface.iconSrc,
      from: zoneOfMode(useUIStore.getState().contextSurfaceZones, surface.mode, defaultZone),
    }, (point) => (horizontal
      ? point.y < railRect.top - RAIL_DRAG_OUT_PX || point.y > railRect.bottom + RAIL_DRAG_OUT_PX
      : workspaceSide === 'right'
        ? point.x > railRect.right + RAIL_DRAG_OUT_PX
        : point.x < railRect.left - RAIL_DRAG_OUT_PX
    ));
  }, [changeRequestTerm, defaultZone, editorLayout, horizontal, surfaces, t, workspaceSide]);
  const handleDragCancel = React.useCallback(() => {
    zoneGestureRef.current?.cancel();
    zoneGestureRef.current = null;
  }, []);
  React.useEffect(() => () => zoneGestureRef.current?.cancel(), []);

  const handleDragEnd = React.useCallback((event: DragEndEvent) => {
    const gesture = zoneGestureRef.current;
    zoneGestureRef.current = null;
    if (gesture?.finish(directoryKey)) {
      return;
    }

    const { active, over } = event;
    if (!over || active.id === over.id) {
      return;
    }

    const savedOrder = useUIStore.getState().contextRailOrder;
    const orderedIds = sortContextSurfaces(savedOrder, guestSurfaces).map((surface) => surface.id);
    const fromIndex = orderedIds.findIndex((id) => id === active.id);
    const toIndex = orderedIds.findIndex((id) => id === over.id);
    if (fromIndex === -1 || toIndex === -1) {
      return;
    }

    const known = new Set<string>(orderedIds);
    setContextRailOrder([...arrayMove(orderedIds, fromIndex, toIndex), ...savedOrder.filter((id) => !known.has(id))]);
  }, [directoryKey, guestSurfaces, setContextRailOrder]);

  const surfaceIds = React.useMemo(() => surfaces.map((surface) => surface.id), [surfaces]);
  const selectSurface = useStableCallback((selected: ContextSurfaceDescriptor) => {
    if (isPluginContextPanelMode(selected.mode)) clearGuestBadge(pluginIdFromMode(selected.mode));
    openContextSurface(directoryKey, selected.mode);
  });

  if (!directoryKey) {
    return null;
  }

  const sortingStrategy = !horizontal
    ? verticalListSortingStrategy
    : direction === 'rtl' ? rectSortingStrategy : horizontalListSortingStrategy;
  return (
    <nav
      ref={railRef}
      aria-label={t('contextRail.aria.rail')}
      data-rail-dock={atStart ? 'left' : horizontal ? 'bottom' : 'right'}
      className={cn(
        'flex min-h-0 flex-shrink-0 items-center gap-2',
        horizontal ? 'h-11 w-full flex-row pe-2' : 'h-full w-10 flex-col pe-1 pb-2',
        editorLayout && 'bg-background',
      )}
    >
      {directoryKey ? (
      <div data-context-tools="" className={cn('relative flex flex-1', horizontal ? 'h-full min-w-0 flex-row' : 'min-h-0 w-full flex-col')}>
      <ScrollShadow
        surface="var(--background)"
        size={RAIL_SCROLL_FADE_PX}
        orientation={horizontal ? 'horizontal' : 'vertical'}
        className={cn(
          'scrollbar-none flex flex-1 items-center gap-2',
          horizontal
            ? 'h-full min-w-0 flex-row overflow-x-auto overflow-y-hidden ps-2'
            : 'min-h-0 w-full flex-col overflow-y-auto overflow-x-hidden pt-2',
        )}
      >
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={horizontal ? HORIZONTAL_RAIL_MODIFIERS : VERTICAL_RAIL_MODIFIERS} onDragStart={handleDragStart} onDragCancel={handleDragCancel} onDragEnd={handleDragEnd}>
        <SortableContext items={surfaceIds} strategy={sortingStrategy}>
          {surfaces.map((surface, index) => {
            const label = surface.label ?? t(changeRequestCopy(surface.labelKey, changeRequestTerm));
            const gitChangedCount = surface.id === 'git' ? changedFilesCount : 0;
            const guestBadgeCount = isPluginContextPanelMode(surface.mode) && !shownModes.has(surface.mode)
              ? guestBadges[pluginIdFromMode(surface.mode)] ?? 0
              : 0;
            const pagesBadgeCount = surface.id === 'pages' ? waitingPagesCount : 0;
            const needsLeadAnswer = surface.id === 'subagents' && waiting > 0;
            const badgeCount = (gitChangedCount || guestBadgeCount || pagesBadgeCount || (needsLeadAnswer && waiting)) || null;
            const pagesBadgeDescription = needsLeadAnswer
              ? (waiting === 1 ? t('chat.leadDigest.needsYouOne') : t('chat.leadDigest.needsYouMany', { count: waiting }))
              : pagesBadgeCount > 0
              ? t('chat.sharedPage.list.waitingCount', { count: pagesBadgeCount })
              : null;
            const listening = isPluginContextPanelMode(surface.mode) && (guestListening[pluginIdFromMode(surface.mode)] ?? 0) > 0;
            return (
              <ContextPanelRailItem
                key={surface.id}
                surface={surface}
                isActive={shownModes.has(surface.mode)}
                showActivityDot={false}
                label={label}
                description={t(changeRequestCopy(surface.descriptionKey, changeRequestTerm))}
                badgeCount={badgeCount}
                listening={listening}
                badgeAriaLabel={listening
                  ? t('contextRail.surface.plugin.listeningAria', { label })
                  : pagesBadgeDescription
                  ? `${label} · ${pagesBadgeDescription}`
                  : badgeCount !== null
                  ? t(
                      guestBadgeCount > 0
                        ? (badgeCount === 1 ? 'contextRail.surface.plugin.badgeAriaSingle' : 'contextRail.surface.plugin.badgeAriaPlural')
                        : (badgeCount === 1 ? 'contextRail.surface.git.changesCountAriaSingle' : 'contextRail.surface.git.changesCountAriaPlural'),
                      { label, count: badgeCount },
                    )
                  : null}
                badgeDescription={listening
                  ? t('contextRail.surface.plugin.listeningTooltip')
                  : pagesBadgeDescription
                  ? pagesBadgeDescription
                  : badgeCount !== null
                  ? t(
                      guestBadgeCount > 0
                        ? (badgeCount === 1 ? 'contextRail.surface.plugin.badgeTooltipSingle' : 'contextRail.surface.plugin.badgeTooltipPlural')
                        : (badgeCount === 1 ? 'contextRail.surface.git.changesCountTooltipSingle' : 'contextRail.surface.git.changesCountTooltipPlural'),
                      { count: badgeCount },
                    )
                  : null}
                orderNumber={index + 1}
                showOrderNumber={revealNumbers}
                tooltipSide={tooltipSide}
                canMoveZone={!editorLayout || surface.mode !== DESKTOP_PANEL_MODE}
                onSelect={selectSurface}
              />
            );
          })}
        </SortableContext>
      </DndContext>
      </ScrollShadow>
      <ScrollShadowBands surface="var(--background)" size={RAIL_SCROLL_FADE_PX} orientation={horizontal ? 'horizontal' : 'vertical'} />
      </div>
      ) : <div className="flex-1" />}
      {atStart ? <SessionsRailToggle tooltipSide={workspaceSide} /> : null}
      {!editorLayout && (detachPanel.available || inContextWindow) ? (
        <Tooltip delayDuration={RAIL_TOOLTIP_DELAY_MS}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={inContextWindow ? t('contextPanel.window.return') : t('contextPanel.window.open')}
              onClick={inContextWindow ? returnPanelToOwner : detachPanel.detach}
              className="oc-quiet-icon flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:text-foreground"
            >
              <Icon name={inContextWindow ? 'picture-in-picture-2' : 'external-link'} className="size-[1.0625rem]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side={tooltipSide} sideOffset={8}>
            {inContextWindow ? t('contextPanel.window.return') : t('contextPanel.window.open')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {directoryKey ? (
      <Tooltip delayDuration={RAIL_TOOLTIP_DELAY_MS}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t('contextRail.configure.open')}
            onClick={() => setIsSurfacesDialogOpen(true)}
            className="oc-quiet-icon flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:text-foreground"
          >
            <Icon name="list-settings" className="size-[1.0625rem]" />
          </button>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide} sideOffset={8}>
          {t('contextRail.configure.open')}
        </TooltipContent>
      </Tooltip>
      ) : null}
      <AppActions orientation={horizontal ? 'horizontal' : 'vertical'} tooltipSide={tooltipSide} />
      <ContextRailSurfacesDialog open={isSurfacesDialogOpen} onOpenChange={setIsSurfacesDialogOpen} />
    </nav>
  );
};
