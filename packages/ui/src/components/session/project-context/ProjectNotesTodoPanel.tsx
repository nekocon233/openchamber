import { useWorkspaceViewOwner } from '@/hooks/useWorkspaceViewOwner';
import React from 'react';
import { createPortal } from 'react-dom';
import { PROJECT_KNOWLEDGE_TABS } from '@openchamber/sdk';

import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import { resolveProjectContextId, type ProjectRef, type ProjectTodoChange, type ProjectTodoItem } from '@/lib/projectContextApi';
import { observeProjectContext } from '@/lib/projectContextSync';
import { cn } from '@/lib/utils';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { WorkspaceViewScope, WorkspaceViewVisible, useWorkspaceScroll, useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { workspaceKnowledgeKey } from '@/stores/useWorkspaceViewStateStore';
import { selectProjectMemoryForPath, useAgentMemoryStore } from '@/stores/useAgentMemoryStore';
import { countHighlightedMemories, memoryViewKey } from '@/lib/agentMemoryBadges';
import { EMPTY_PROJECT_CONTEXT_ENTRY, useProjectContextStore } from '@/stores/useProjectContextStore';
import { useUIStore } from '@/stores/useUIStore';
import { TodoSendDialog } from '../TodoSendDialog';
import { MemorySection } from './MemorySection';
import { NotesSection } from './NotesSection';
import { PlansSection } from './PlansSection';
import { TodosSection } from './TodosSection';
import { ContextPanelHeaderSlotProvider, ContextPanelHeaderToolbar } from '@/components/layout/contextPanelHeaderSlot';
import { WorkspacePanelBackButton } from '@/components/layout/WorkspacePanelChrome';
import type { WorkspaceProjectDetail } from '@/components/layout/WorkspaceProjectGroups';
import { useInContextPanelHeader } from '@/components/layout/contextPanelHeaderSlotContext';
import { useProjectTodoSend } from './useProjectTodoSend';
import { sortTodosWithCompletedLast } from './todoList';
import { KnowledgeBackButton } from './KnowledgeEntryView';
import { KnowledgeSplit } from './KnowledgeSplit';
import { DelegatedTooltip } from '@/components/ui/row-tooltip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { memoryDeleteKey, noteDeleteKey, planDeleteKey, usePendingKnowledgeDeletes } from './pendingKnowledgeDeletes';
import { useSessionKnowledgePins } from './useSessionKnowledgePins';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';

const ROW_TOOLTIP_CLASS = 'transition-none data-[starting-style]:opacity-100 data-[starting-style]:scale-100 data-[ending-style]:opacity-100 data-[ending-style]:scale-100';

const PlanView = lazyWithChunkRecovery(() => import('@/components/views/PlanView').then((module) => ({ default: module.PlanView })));

interface ProjectNotesTodoPanelProps {
  executionDirectory?: string;
  projectRef: ProjectRef | null;
  visible?: boolean;
  canCreateWorktree?: boolean;
  group?: GroupedProjectKnowledge;
  sessionKnowledge?: boolean;
  onActionComplete?: () => void;
  onOpenPlan?: (plan: { id: string; title: string; projectRef: ProjectRef }) => void;
  className?: string;
}

const TAB_ORDER = [...PROJECT_KNOWLEDGE_TABS, 'memory'] as const;
type ProjectContextTab = (typeof TAB_ORDER)[number];

export type GroupedProjectKnowledge = {
  tab: ProjectContextTab;
  detail: WorkspaceProjectDetail;
  canCreate: boolean;
  openDetail: () => void;
};

const SPLIT_MIN_WIDTH = 1040;
const NO_PINS: ReadonlySet<string> = new Set();

export const ProjectNotesTodoPanel: React.FC<ProjectNotesTodoPanelProps> = ({
  projectRef,
  executionDirectory = projectRef?.path,
  visible = true,
  canCreateWorktree = false,
  group,
  sessionKnowledge = true,
  onActionComplete,
  onOpenPlan,
  className,
}) => {
  const inPanelHeader = useInContextPanelHeader();
  const { t } = useI18n();

  const projectContextId = React.useMemo(() => resolveProjectContextId(projectRef), [projectRef]);
  const contextEntry = useProjectContextStore(
    (state) => (projectContextId ? state.entries[projectContextId] : undefined) ?? EMPTY_PROJECT_CONTEXT_ENTRY,
  );
  const saveTodos = useProjectContextStore((state) => state.saveTodos);
  const { pinnedNoteIds, pinnedPlanIds, togglePin: toggleSessionPin } = useSessionKnowledgePins(projectRef, sessionKnowledge);

  const memoryEnabled = useUIStore((state) => (
    (sessionKnowledge || group?.tab === 'memory') && state.agentMemoryFeatureAvailable && state.agentMemoryToolEnabled
  ));
  const memoryDisabledByServer = useAgentMemoryStore((state) => state.disabled);
  const memoryVisible = memoryEnabled && !memoryDisabledByServer;
  const globalMemory = useAgentMemoryStore((state) => state.global);
  const projectMemory = useAgentMemoryStore(
    (state) => selectProjectMemoryForPath(state, projectRef?.path ?? null),
  );

  const isMobile = useUIStore((state) => state.isMobile);
  const [rootNode, setRootNode] = React.useState<HTMLDivElement | null>(null);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const attachRoot = React.useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    setRootNode(node);
  }, []);
  const [panelWidth, setPanelWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const root = rootNode;
    if (!root) return;
    setPanelWidth(root.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setPanelWidth(entry.contentRect.width);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [rootNode]);
  const wide = !group && !isMobile && panelWidth >= SPLIT_MIN_WIDTH;
  const [sectionsNode, setSectionsNode] = React.useState<HTMLElement | null>(null);
  const [allLabelsMeasureNode, setAllLabelsMeasureNode] = React.useState<HTMLDivElement | null>(null);
  const [activeLabelMeasureNode, setActiveLabelMeasureNode] = React.useState<HTMLDivElement | null>(null);
  const [sectionLabels, setSectionLabels] = React.useState<'all' | 'active' | 'none'>('all');
  React.useLayoutEffect(() => {
    if (!sectionsNode || !allLabelsMeasureNode || !activeLabelMeasureNode) return;
    const update = () => {
      const available = sectionsNode.clientWidth;
      setSectionLabels(
        allLabelsMeasureNode.offsetWidth <= available ? 'all'
          : activeLabelMeasureNode.offsetWidth <= available ? 'active'
            : 'none',
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(sectionsNode);
    observer.observe(allLabelsMeasureNode);
    observer.observe(activeLabelMeasureNode);
    return () => observer.disconnect();
  }, [sectionsNode, allLabelsMeasureNode, activeLabelMeasureNode]);
  const viewOwner = useWorkspaceViewOwner(projectRef?.path);
  const stateOwner = workspaceKnowledgeKey(viewOwner.runtime, projectRef);
  const [storedTab, setStoredTab] = useWorkspaceViewState('knowledge', stateOwner, 'tab');
  const [openEntry, setOpenEntry] = useWorkspaceViewState('knowledge', stateOwner, 'entry');
  const groupDetailOpen = group?.detail.isOpen === true;
  const shownEntry = group && !groupDetailOpen ? null : openEntry;
  const requestedTab = group ? shownEntry?.section ?? group.tab : storedTab;
  const activeTab: ProjectContextTab = requestedTab === 'memory' && !memoryVisible
    ? 'notes'
    : requestedTab;
  const split = wide && activeTab !== 'todos';

  /**
   * The entry being read, shown in place of its section's list. Plans used to
   * open as a separate context-panel tab, and notes and memories expanded
   * inside the list, pushing every card below them around. Every section now
   * opens an entry the same way, and the panel owns which one so the back
   * control in the section strip can close it.
   */
  const openIdIn = (section: ProjectContextTab): string | null => (
    shownEntry?.section === section && activeTab === section ? shownEntry.id : null
  );
  const openPlanId = openIdIn('plans');
  const listScrollerRef = React.useRef<HTMLDivElement | null>(null);
  const returnPointRef = React.useRef<{ section: ProjectContextTab; id: string; scrollTop: number } | null>(null);
  const openGroupDetail = group?.openDetail;
  const rememberGroupOpener = group?.detail.rememberOpener;
  const closeGroupDetail = group?.detail.close;
  const openEntryIn = React.useCallback((section: ProjectContextTab, id: string | null) => {
    if (id) {
      returnPointRef.current = { section, id, scrollTop: listScrollerRef.current?.scrollTop ?? 0 };
      rememberGroupOpener?.();
    }
    setOpenEntry(id ? { section, id } : null);
    if (id) openGroupDetail?.();
    else closeGroupDetail?.();
  }, [closeGroupDetail, openGroupDetail, rememberGroupOpener, setOpenEntry]);
  const openNote = React.useCallback((id: string | null) => openEntryIn('notes', id), [openEntryIn]);
  const openMemory = React.useCallback((id: string | null) => openEntryIn('memory', id), [openEntryIn]);
  const openPlan = React.useCallback((plan: { id: string }) => openEntryIn('plans', plan.id), [openEntryIn]);
  const openPlanFromTodo = React.useCallback((planId: string) => {
    const plan = contextEntry.plans.find((entry) => entry.id === planId);
    if (!plan || !projectRef) return;
    if (onOpenPlan && !group) {
      onOpenPlan({ id: plan.id, title: plan.title, projectRef });
      return;
    }
    if (!group) setStoredTab('plans');
    openEntryIn('plans', plan.id);
  }, [contextEntry.plans, group, onOpenPlan, openEntryIn, projectRef, setStoredTab]);
  const [planViewGeneration, setPlanViewGeneration] = React.useState(0);
  const openEntryRef = React.useRef({ entry: openEntry, projectContextId });
  openEntryRef.current = { entry: openEntry, projectContextId };
  const handlePlanMoved = React.useCallback((projectId: string, previousId: string, movedId: string) => {
    const { entry: current, projectContextId: shownProjectId } = openEntryRef.current;
    if (shownProjectId !== projectId || current?.section !== 'plans' || current.id !== previousId) return;
    setOpenEntry({ section: 'plans', id: movedId });
    setPlanViewGeneration((generation) => generation + 1);
  }, []);

  const todos = React.useMemo(
    () => sortTodosWithCompletedLast(contextEntry.todos),
    [contextEntry.todos],
  );
  const isLoading = contextEntry.loading && !contextEntry.loaded;

  const pendingDeletes = usePendingKnowledgeDeletes();
  const counts = React.useMemo(() => ({
    notes: contextEntry.notes.filter((note) => (
      !(projectRef && pendingDeletes.has(noteDeleteKey(projectRef, note.id)))
    )).length,
    todos: todos.length,
    plans: contextEntry.plans.filter((plan) => (
      !(projectRef && pendingDeletes.has(planDeleteKey(projectRef, plan.id)))
    )).length,
    memory: globalMemory.filter((entry) => !pendingDeletes.has(memoryDeleteKey('global', entry.id))).length
      + projectMemory.filter((entry) => !pendingDeletes.has(memoryDeleteKey('project', entry.id))).length,
  }), [contextEntry.notes, contextEntry.plans, globalMemory, pendingDeletes, projectMemory, projectRef, todos.length]);

  const globalViewedAt = useUIStore((state) => state.agentMemoryViewedAt[memoryViewKey('global', null)] ?? 0);
  const projectViewedAt = useUIStore(
    (state) => state.agentMemoryViewedAt[memoryViewKey('project', projectRef?.path ?? null)] ?? 0,
  );
  const highlightedMemoryCount = React.useMemo(
    () => countHighlightedMemories(globalMemory, globalViewedAt)
      + countHighlightedMemories(projectMemory, projectViewedAt),
    [globalMemory, globalViewedAt, projectMemory, projectViewedAt],
  );

  const send = useProjectTodoSend({ directory: executionDirectory, canCreateWorktree, onActionComplete });

  React.useEffect(() => {
    if (!projectRef || !visible) {
      return;
    }
    return observeProjectContext(projectRef);
  }, [projectRef, visible]);

  const reportedErrorRef = React.useRef<string | null>(null);
  const reportedSharedPlansErrorRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const sharedPlansError = contextEntry.sharedPlansError;
    if (sharedPlansError && reportedSharedPlansErrorRef.current !== sharedPlansError) {
      toast.error(t('rightSidebar.contextNotesTodo.toast.loadSharedPlansFailed'), { description: sharedPlansError });
    }
    reportedSharedPlansErrorRef.current = sharedPlansError;
    if (!contextEntry.error) {
      reportedErrorRef.current = null;
      return;
    }
    if (reportedErrorRef.current === contextEntry.error) {
      return;
    }
    reportedErrorRef.current = contextEntry.error;
    if (!contextEntry.loaded) {
      toast.error(t('rightSidebar.contextNotesTodo.toast.loadNotesFailed'));
    }
  }, [contextEntry.error, contextEntry.loaded, contextEntry.sharedPlansError, t]);

  const listShown = shownEntry === null || shownEntry.section !== activeTab;
  React.useLayoutEffect(() => {
    const point = returnPointRef.current;
    if (!point || !listShown) return;
    returnPointRef.current = null;
    if (point.section !== activeTab) return;
    const scroller = listScrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = point.scrollTop;
    const card = Array.from(scroller.querySelectorAll<HTMLElement>('[data-knowledge-entry-id]'))
      .find((element) => element.dataset.knowledgeEntryId === point.id);
    const target = card && card.tabIndex >= 0 ? card : card?.querySelector<HTMLElement>('button');
    target?.focus({ preventScroll: true });
  }, [activeTab, listShown]);

  React.useEffect(() => {
    if (group) return;
    setOpenEntry((current) => (current && current.section !== activeTab ? null : current));
  }, [activeTab, group, setOpenEntry]);

  const planRequest = useUIStore((state) => state.projectKnowledgePlanRequest);
  React.useEffect(() => {
    if (!visible || !planRequest || planRequest.projectContextId !== projectContextId) return;
    if (!group && activeTab !== 'plans') { setStoredTab('plans'); return; }
    useUIStore.getState().clearProjectKnowledgePlanRequest();
    openEntryIn('plans', planRequest.planId);
  }, [activeTab, group, openEntryIn, planRequest, projectContextId, setStoredTab, visible]);

  // Keep scroll positions saved while the list had no search filter.
  useWorkspaceScroll(listScrollerRef, stateOwner ? JSON.stringify([stateOwner, 'knowledge-list', activeTab, '']) : null,
    contextEntry.loaded && !group && !split && listShown, visible && !group, 'data-knowledge-entry-id');

  const handlePersistTodos = React.useCallback(
    async (nextTodos: ProjectTodoItem[], change?: ProjectTodoChange): Promise<boolean> => {
      if (!projectRef) return false;
      const runtime = getRuntimeKey();
      // The store owns per-project write serialization and rollback; the panel
      // only decides what to persist and how to report a failure.
      const saved = await saveTodos(projectRef, nextTodos, change);
      if (!saved && runtime === getRuntimeKey()) toast.error(t('rightSidebar.contextNotesTodo.todo.saveFailed'));
      return saved;
    },
    [projectRef, saveTodos, t]
  );

  const sections: Array<{ id: ProjectContextTab; icon: IconName; label: string; tooltip: string; count: number; unseen: number }> = React.useMemo(() => ([
    { id: 'notes', icon: 'sticky-note', label: t('rightSidebar.contextNotesTodo.tabs.notes'), tooltip: t('contextTooltips.workspace.section.notes'), count: counts.notes, unseen: 0 },
    { id: 'todos', icon: 'checkbox-circle', label: t('rightSidebar.contextNotesTodo.tabs.todos'), tooltip: t('contextTooltips.workspace.section.todos'), count: counts.todos, unseen: 0 },
    { id: 'plans', icon: 'file-text', label: t('rightSidebar.contextNotesTodo.tabs.plans'), tooltip: t('contextTooltips.workspace.section.plans'), count: counts.plans, unseen: 0 },
    ...(memoryVisible ? [{
      id: 'memory' as const,
      icon: 'brain-4' as IconName,
      label: t('rightSidebar.contextNotesTodo.tabs.memory'),
      tooltip: t('contextTooltips.workspace.section.memory'),
      count: counts.memory,
      unseen: highlightedMemoryCount,
    }] : []),
  ]), [counts, highlightedMemoryCount, memoryVisible, t]);

  if (!projectRef) {
    return (
      <div className={cn('w-full min-w-0 p-3', className)}>
        <p className="typography-meta text-muted-foreground">
          {t('rightSidebar.contextNotesTodo.empty.selectProject')}
        </p>
      </div>
    );
  }

  const entryOpen = openIdIn(activeTab) !== null;
  const renderSectionTab = (section: typeof sections[number], showLabel: boolean, interactive: boolean) => {
    const isActive = activeTab === section.id;
    const unseenTitle = t('rightSidebar.contextNotesTodo.memory.unseenTitle', { count: section.unseen });
    const tab = (
      <button
        key={section.id}
        type="button"
        tabIndex={interactive ? undefined : -1}
        onClick={interactive ? () => setStoredTab(section.id) : undefined}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          'flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md px-2 transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          isActive
            ? 'bg-interactive-selection text-interactive-selection-foreground'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Icon name={section.icon} className="h-3.5 w-3.5 flex-shrink-0" />
        <span className={showLabel ? 'whitespace-nowrap typography-meta' : 'sr-only'}>{section.label}</span>
        <span className="typography-micro opacity-70">{section.count}</span>
        {section.unseen > 0 ? (
          <span
            className="rounded-full bg-[var(--status-success)]/15 px-1 typography-micro font-medium leading-4 text-[var(--status-success-text)]"
            aria-label={unseenTitle}
          >
            {`+${section.unseen}`}
          </span>
        ) : null}
      </button>
    );
    if (!interactive) return tab;
    return (
      <Tooltip key={section.id}>
        <TooltipTrigger asChild>{tab}</TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {section.tooltip}
          {section.unseen > 0 ? <div className="text-muted-foreground">{unseenTitle}</div> : null}
        </TooltipContent>
      </Tooltip>
    );
  };

  const toolbar = (
    <div className="relative flex min-w-0 flex-1 items-center gap-1 pe-1">
      <nav
        ref={setSectionsNode}
        className="scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        aria-label={t('rightSidebar.contextNotesTodo.sections.label')}
      >
        {sections.map((section) => renderSectionTab(
          section,
          activeTab === section.id
            ? sectionLabels !== 'none'
            : !isMobile && sectionLabels === 'all',
          true,
        ))}
      </nav>
      <div aria-hidden="true" className="pointer-events-none invisible absolute start-0 top-0 h-0 w-0 overflow-hidden">
        <div ref={setAllLabelsMeasureNode} className="flex w-max items-center gap-1">
          {sections.map((section) => renderSectionTab(section, true, false))}
        </div>
        <div ref={setActiveLabelMeasureNode} className="flex w-max items-center gap-1">
          {sections.map((section) => renderSectionTab(section, activeTab === section.id, false))}
        </div>
      </div>
    </div>
  );

  const plansList = (
    <PlansSection
      key={stateOwner}
      projectRef={projectRef}
      plans={contextEntry.plans}
      pinnedPlanIds={sessionKnowledge ? pinnedPlanIds : NO_PINS}
      onTogglePinned={sessionKnowledge ? (planId, pinned) => toggleSessionPin('plan', planId, pinned) : undefined}
      selectedPlanId={split ? openPlanId : null}
      showComposer={!group || group.canCreate}
      showEmpty={!group}
      onPlanMoved={handlePlanMoved}
      onOpenPlan={group ? openPlan : onOpenPlan ?? openPlan}
    />
  );

  const planView = (planId: string, withBack: boolean) => (
    <React.Suspense fallback={null}>
      <ContextPanelHeaderSlotProvider value={null}>
        <PlanView
          key={planViewGeneration}
          visible={visible}
          leading={withBack ? (
            <KnowledgeBackButton
              label={t('rightSidebar.contextNotesTodo.plans.actions.back')}
              onClick={() => openEntryIn('plans', null)}
            />
          ) : null}
          savedProjectPlan={{ projectRef, planId }}
          onNavigatedToChat={() => {
            openEntryIn('plans', null);
            if (group) onActionComplete?.();
          }}
          onClose={() => openEntryIn('plans', null)}
        />
      </ContextPanelHeaderSlotProvider>
    </React.Suspense>
  );

  const content = groupDetailOpen && !entryOpen ? (
    <p role="status" className="py-3 typography-meta text-muted-foreground">{t('workspaceRestore.itemMissing')}</p>
  ) : (
    <>
      {activeTab === 'notes' ? (
        <NotesSection
          key={stateOwner}
          loaded={contextEntry.loaded}
          projectRef={projectRef}
          notes={contextEntry.notes}
          disabled={isLoading}
          pinnedNoteIds={sessionKnowledge ? pinnedNoteIds : NO_PINS}
          onTogglePinned={sessionKnowledge ? (noteId, pinned) => toggleSessionPin('note', noteId, pinned) : undefined}
          openNoteId={openIdIn('notes')}
          onOpenNote={openNote}
          split={split}
          showEntryBack={!group}
          showComposer={!group || group.canCreate}
        />
      ) : null}

      {activeTab === 'todos' ? (
        <div className={cn(wide && 'mx-auto max-w-3xl')}>
          <TodosSection
            key={`${getRuntimeKey()}:${projectContextId}`}
            todos={todos}
            loaded={contextEntry.loaded && !contextEntry.error}
            readFailed={Boolean(contextEntry.error)}
            projectPath={projectRef.path}
            plans={contextEntry.plans}
            onOpenPlan={openPlanFromTodo}
            disabled={isLoading}
            canCreateWorktree={canCreateWorktree}
            sendingTodoId={send.sendingTodoId}
            showComposer={!group || group.canCreate}
            sharedList={Boolean(group)}
            onPersistTodos={handlePersistTodos}
            onSendToCurrentSession={send.sendToCurrentSession}
            onSendToNewSession={send.sendToNewSession}
            onSendToNewWorktreeSession={send.sendToNewWorktreeSession}
          />
        </div>
      ) : null}

      {activeTab === 'memory' && memoryVisible ? (
        <MemorySection
          key={stateOwner}
          projectPath={projectRef.path}
          openMemoryId={openIdIn('memory')}
          onOpenMemory={openMemory}
          split={split}
          showEntryBack={!group}
        />
      ) : null}

      {activeTab === 'plans' ? (
        split ? (
          <KnowledgeSplit
            section="plans"
            list={plansList}
            detail={openPlanId ? planView(openPlanId, false) : null}
            emptyLabel={t('rightSidebar.contextNotesTodo.plans.selectHint')}
          />
        ) : openPlanId ? planView(openPlanId, !group) : plansList
      ) : null}
    </>
  );

  const panel = (
    <WorkspaceViewVisible.Provider value={visible}>
      <WorkspaceViewScope.Provider value={stateOwner}>
        <div ref={attachRoot} className={cn('flex min-h-0 w-full min-w-0 flex-col', (!group || groupDetailOpen) && 'h-full', className)}>
          {group ? (groupDetailOpen ? <WorkspacePanelBackButton onBack={() => openEntryIn(activeTab, null)} /> : null) : inPanelHeader ? (
            <ContextPanelHeaderToolbar>{toolbar}</ContextPanelHeaderToolbar>
          ) : (
            <div className="flex flex-shrink-0 px-3 pt-2">{toolbar}</div>
          )}
          <div className="relative min-h-0 min-w-0 flex-1">
            {group && !groupDetailOpen ? (
              <div ref={listScrollerRef} className="px-2.5">{content}</div>
            ) : (
              <ScrollableOverlay ref={listScrollerRef} outerClassName="h-full min-w-0"
                className={cn(split ? 'overflow-hidden' : cn('p-3', entryOpen && 'overflow-hidden'))} disableHorizontal>
                {content}
              </ScrollableOverlay>
            )}
          </div>

          <DelegatedTooltip containerRef={rootRef} className={ROW_TOOLTIP_CLASS} />
          <TodoSendDialog open={send.pendingSendTarget !== null}
            onOpenChange={open => { if (!open) send.closeDialog(); }}
            target={send.pendingSendTarget?.kind ?? 'session'} projectDirectory={executionDirectory ?? projectRef.path}
            submitting={send.isSubmitting} onConfirm={send.confirmSend} />
        </div>
      </WorkspaceViewScope.Provider>
    </WorkspaceViewVisible.Provider>
  );
  return groupDetailOpen ? (group?.detail.host ? createPortal(panel, group.detail.host) : null) : panel;
};
