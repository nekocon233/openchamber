import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { DiffViewIcon } from '@/components/icons/DiffIcon';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { Button } from '@/components/ui/button';
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import type { FileEditorHandle } from '@/components/views/FilesView';
import { useIsVSCodeRuntime } from '@/hooks/useRuntimeAPIs';
import { useWorkspaceSearchLauncher } from '@/hooks/useWorkspaceSearchLauncher';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { resolveZoneActiveTab, zoneOfMode } from '@/lib/workspace/zones';
import { DESKTOP_GUEST_ID, DESKTOP_PANEL_MODE, getEditorDesktopTabState, getEditorDiffTabState } from '@/lib/workspace/editorTabs';
import { registerCloseTabTarget } from '@/lib/closeTabTarget';
import { useGuestSurfaces } from '@/hooks/useGuestSurfaces';
import { FALLBACK_GUEST_ICON } from '@/lib/guests/icon';
import { useGuestsStore } from '@/lib/guests/store';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { useUIStore } from '@/stores/useUIStore';
import { GuestIcon } from './GuestRailIcon';
import { FileEditorSlotPane } from './FileEditorSlotPane';
import type { FileEditorSlot } from './keptFileEditors';
import type { useKeptFileEditors } from './useKeptFileEditors';
import { MovablePane } from './MovablePane';
import { ContextPanelHeaderSlotProvider, ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { useDefaultContextZone, useIsEditorWorkspaceLayout } from './workspaceLayout';
import { useWorkspaceHosts } from './workspaceHosts';

const FilesView = lazyWithChunkRecovery(() => import('@/components/views/FilesView').then((m) => ({ default: m.FilesView })));
const UsageStatsView = lazyWithChunkRecovery(() => import('@/components/views/usage/UsageStatsView').then((m) => ({ default: m.UsageStatsView })));
const closeStats = () => useUIStore.getState().setUsageStatsPageOpen(false);

/** One editor instance moves between the classic file panel and the fixed workspace column. */
export const FileEditorPane: React.FC<{
  slots: FileEditorSlot[];
  editors: ReturnType<typeof useKeptFileEditors>;
  interactive: boolean;
  directoryKey: string;
  classicHost: HTMLElement | null;
  classicVisible: boolean;
  classicSearchSlot: HTMLElement | null;
  searchDirectory: string;
  onDiffHostChange: (host: HTMLDivElement | null) => void;
  onDesktopHostChange: (host: HTMLDivElement | null) => void;
  onDesktopHeaderSlotChange: (slot: HTMLDivElement | null) => void;
}> = ({ slots, editors, interactive, directoryKey, classicHost, classicVisible, classicSearchSlot, searchDirectory, onDiffHostChange, onDesktopHostChange, onDesktopHeaderSlotChange }) => {
  const { t, direction } = useI18n();
  const editorLayout = useIsEditorWorkspaceLayout();
  const isVSCode = useIsVSCodeRuntime();
  const residentHost = useWorkspaceHosts((state) => state.editor);
  const panel = useUIStore((state) => state.contextPanelByDirectory[directoryKey]);
  const showsStats = useUIStore((state) => editorLayout && state.isEditorUsageStatsOpen);
  const placement = useUIStore((state) => state.contextSurfaceZones);
  const defaultZone = useDefaultContextZone();
  const selectedPath = useFilesViewTabsStore((state) => state.byRoot[directoryKey]?.selectedPath ?? null);
  const desktopGuest = useGuestsStore((state) => state.guests.find((entry) => entry.id === DESKTOP_GUEST_ID) ?? null);
  const guestSurfaces = useGuestSurfaces();
  const desktopSurface = guestSurfaces.find((entry) => entry.mode === DESKTOP_PANEL_MODE);
  const editorRef = React.useRef<FileEditorHandle | null>(null);
  const sectionRef = React.useRef<HTMLElement | null>(null);
  const files = React.useMemo(() => panel?.tabs.filter((tab) => tab.mode === 'file' && tab.targetPath) ?? [], [panel?.tabs]);
  const diffState = getEditorDiffTabState(panel, placement, defaultZone);
  const showsDiff = editorLayout && !showsStats && diffState === 'active';
  const desktopState = getEditorDesktopTabState(panel, placement, defaultZone);
  const showsDesktop = editorLayout && !showsStats && desktopState === 'active';
  const tabs = panel?.tabs.filter((tab) =>
    (tab.mode === 'file' && tab.targetPath)
    || (tab.mode === 'diff' && diffState !== 'closed')
    || (tab.mode === DESKTOP_PANEL_MODE && desktopState !== 'closed')
  ) ?? [];
  const search = useWorkspaceSearchLauncher({
    directory: searchDirectory,
    panelDirectory: directoryKey,
    enabled: !isVSCode && Boolean(searchDirectory && (editorLayout
      ? residentHost && !showsDiff && !showsDesktop && !showsStats
      : classicSearchSlot)),
    onOpenResult: (result, isCurrent) => {
      const open = () => {
        if (!isCurrent()) return;
        const state = useUIStore.getState();
        useFilesViewTabsStore.getState().setSelectedPath(searchDirectory, result.path);
        if (result.line !== undefined) {
          state.openContextFileAtLine(directoryKey, result.path, result.line, result.column);
        } else {
          state.openContextFile(directoryKey, result.path);
        }
      };
      if (editorRef.current) editorRef.current.requestOpenFile({ path: result.path, open, isCurrent });
      else open();
    },
  });
  const searchButton = search.renderButton();

  React.useEffect(() => {
    if (!editorLayout || !directoryKey || files.some((tab) => tab.targetPath === selectedPath)) return;
    const recent = files.reduce<(typeof files)[number] | null>((best, tab) => !best || tab.touchedAt >= best.touchedAt ? tab : best, null);
    const active = panel ? resolveZoneActiveTab(panel, placement, zoneOfMode(placement, 'file', defaultZone), defaultZone) : null;
    const path = active?.mode === 'file' && active.targetPath ? active.targetPath : recent?.targetPath ?? null;
    if (selectedPath !== path) {
      useFilesViewTabsStore.getState().setSelectedPath(directoryKey, path, { allowOutsideRoot: true });
    }
  }, [defaultZone, directoryKey, editorLayout, files, panel, placement, selectedPath]);

  const closeTabs = (ids: readonly string[]) => {
    if (tabs.some((tab) => tab.mode === 'diff' && ids.includes(tab.id))) {
      useUIStore.getState().setEditorDiffTabState(directoryKey, 'closed');
    }
    if (tabs.some((tab) => tab.mode === DESKTOP_PANEL_MODE && ids.includes(tab.id))) {
      useUIStore.getState().setEditorDesktopTabState(directoryKey, 'closed');
    }
    const paths = files.filter((tab) => ids.includes(tab.id)).flatMap((tab) => tab.targetPath ? [tab.targetPath] : []);
    if (paths.length === 0) return;
    // The editor asks about unsaved changes before the host removes any tabs.
    if (editorRef.current) editorRef.current.requestCloseFiles(paths);
    else useUIStore.getState().closeContextPanelTabs(directoryKey, files.filter((tab) => ids.includes(tab.id)).map((tab) => tab.id));
  };
  const onCloseFile = React.useCallback((path: string) => {
    useUIStore.getState().closeContextFile(directoryKey, path);
  }, [directoryKey]);
  React.useEffect(() => {
    if (showsStats) return registerCloseTabTarget(closeStats, sectionRef);
    if (!showsDiff && !showsDesktop) return;
    return registerCloseTabTarget(() => {
      if (showsDesktop) useUIStore.getState().setEditorDesktopTabState(directoryKey, 'closed');
      else useUIStore.getState().setEditorDiffTabState(directoryKey, 'closed');
    }, sectionRef);
  }, [directoryKey, showsDesktop, showsDiff, showsStats]);

  return <>
    {classicSearchSlot && searchButton && (
      <ContextPanelHeaderSlotProvider value={classicSearchSlot}>
        <ContextPanelHeaderToolbar preserveTitle>
          <div className="flex items-center">{searchButton}</div>
        </ContextPanelHeaderToolbar>
      </ContextPanelHeaderSlotProvider>
    )}
    {search.dialog}
    <MovablePane host={editorLayout ? residentHost : classicHost}>
      <section ref={sectionRef} data-file-editor="true" className={cn('relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background', editorLayout && 'oc-panel-edge rounded-[10px]')}>
        {showsStats ? <header className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-2">
          <div className="flex min-w-0 items-center gap-1.5 px-1 typography-ui-label">
            <Icon name="bar-chart" className="size-3.5 shrink-0" />
            <span className="truncate">{t('usageStats.title')}</span>
          </div>
          <Button variant="ghost" size="icon" onClick={closeStats} aria-label={t('contextPanel.tab.closeTabAria', { label: t('usageStats.title') })}>
            <Icon name="close" className="size-4" />
          </Button>
        </header> : editorLayout && <header className="flex min-h-10 shrink-0 items-stretch border-b border-border">
          {tabs.length > 0 ? (
            <>
              <SortableTabsStrip
                items={tabs.map((tab) => {
                  if (tab.mode === 'diff') {
                    const label = t('contextPanel.mode.diff');
                    return { id: tab.id, label, title: label, preview: tab.preview, icon: <DiffViewIcon className="h-3.5 w-3.5" />, closeLabel: t('contextPanel.tab.closeTabAria', { label }) };
                  }
                  if (tab.mode === DESKTOP_PANEL_MODE) {
                    const label = desktopGuest?.name ?? t('contextRail.surface.plugin');
                    return {
                      id: tab.id,
                      label,
                      title: label,
                      preview: tab.preview,
                      icon: <GuestIcon icon={desktopSurface?.icon ?? FALLBACK_GUEST_ICON} iconSrc={desktopSurface?.iconSrc} className="h-3.5 w-3.5" />,
                      closeLabel: t('contextPanel.tab.closeTabAria', { label }),
                    };
                  }
                  const label = tab.label || tab.targetPath?.split('/').at(-1) || t('contextPanel.mode.files');
                  return { id: tab.id, label, title: tab.targetPath ?? label, preview: tab.preview,
                    icon: <FileTypeIcon filePath={tab.targetPath ?? ''} className="h-3.5 w-3.5" />,
                    closeLabel: t('contextPanel.tab.closeTabAria', { label }) };
                })}
                activeId={showsDesktop ? DESKTOP_PANEL_MODE : showsDiff ? 'diff' : files.find((tab) => tab.targetPath === selectedPath)?.id ?? null}
                onSelect={(id) => id === 'diff'
                  ? useUIStore.getState().setEditorDiffTabState(directoryKey, 'active')
                  : id === DESKTOP_PANEL_MODE
                    ? useUIStore.getState().setEditorDesktopTabState(directoryKey, 'active')
                    : useUIStore.getState().setActiveContextPanelTab(directoryKey, id)}
                onClose={(id) => closeTabs([id])}
                onDoubleClickTab={(id) => useUIStore.getState().pinContextPanelTab(directoryKey, id)}
                onReorder={(id, over) => useUIStore.getState().reorderContextPanelTabs(directoryKey, id, over)}
                layoutMode="scrollable"
                tabContextMenu={({ id, index, allIds, close }) => {
                  const before = allIds.slice(0, index);
                  const after = allIds.slice(index + 1);
                  const left = direction === 'rtl' ? after : before;
                  const right = direction === 'rtl' ? before : after;
                  return <>
                    <ContextMenuItem onClick={close}>{t('contextPanel.tab.menu.close')}</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem disabled={allIds.length < 2} onClick={() => closeTabs(allIds.filter((other) => other !== id))}>{t('contextPanel.tab.menu.closeOthers')}</ContextMenuItem>
                    <ContextMenuItem disabled={!left.length} onClick={() => closeTabs(left)}>{t('contextPanel.tab.menu.closeToLeft')}</ContextMenuItem>
                    <ContextMenuItem disabled={!right.length} onClick={() => closeTabs(right)}>{t('contextPanel.tab.menu.closeToRight')}</ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => closeTabs(allIds)}>{t('contextPanel.tab.menu.closeAll')}</ContextMenuItem>
                  </>;
                }}
              />
              {showsDesktop ? <div ref={onDesktopHeaderSlotChange} className="flex h-10 shrink-0 items-center gap-1 px-1.5 empty:hidden" /> : null}
            </>
          ) : <div className="flex items-center gap-1.5 px-3 typography-ui-label"><Icon name="file-code" className="size-3.5" />{t('contextPanel.mode.files')}</div>}
          {searchButton && <div className="ms-auto flex shrink-0 items-center px-1">{searchButton}</div>}
        </header>}
        <div className="relative min-h-0 flex-1">
          <div ref={onDiffHostChange} data-editor-diff-host="" className={cn('absolute inset-0', !showsDiff && 'hidden')} />
          <div ref={onDesktopHostChange} data-editor-desktop-host="" className={cn('absolute inset-0', !showsDesktop && 'hidden')} />
          {slots.length > 0 && <div {...search.editorKeyHandlers} className={cn('absolute inset-0', (files.length === 0 || showsDiff || showsDesktop || showsStats) && 'hidden')}>
            {slots.map((slot) => {
              const shown = slot === editors.shownSlot;
              return (
                <FileEditorSlotPane key={slot.id} shown={shown} interactive={interactive}>
                  <React.Suspense fallback={null}>
                    <FilesView
                      editorRef={shown ? editorRef : undefined}
                      mode="editor-only"
                      visible={!showsDiff && !showsDesktop && !showsStats && (editorLayout || classicVisible)}
                      place={slot.place}
                      parked={!shown}
                      slotId={slot.id}
                      onLiveEditorChange={editors.onLiveEditorChange}
                      onCloseFile={onCloseFile}
                    />
                  </React.Suspense>
                </FileEditorSlotPane>
              );
            })}
          </div>}
          {showsStats ? <ErrorBoundary><React.Suspense fallback={null}><UsageStatsView /></React.Suspense></ErrorBoundary> : null}
          {files.length === 0 && !showsDiff && !showsDesktop && !showsStats && <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon name="file-code" className="h-12 w-12 text-muted-foreground/50" />
            <div className="typography-ui-header text-foreground">{t('contextPanel.editorEmpty.title')}</div>
            <div className="max-w-sm typography-micro text-muted-foreground">{t('contextPanel.editorEmpty.description')}</div>
          </div>}
        </div>
      </section>
    </MovablePane>
  </>;
};
