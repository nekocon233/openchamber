import { useKnowledgeNoteRequest } from '@/hooks/useKnowledgeNoteRequest';
import React from 'react';
import { PROJECT_KNOWLEDGE_TABS } from '@openchamber/sdk';

import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import type { ProjectRef, ProjectTodoChange, ProjectTodoItem } from '@/lib/projectContextApi';
import { observeProjectContext } from '@/lib/projectContextSync';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { WorkspaceViewScope, WorkspaceViewVisible, useWorkspaceScroll, useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { knowledgeViewKey, projectKnowledgeViewKey } from '@/stores/useWorkspaceViewStateStore';
import { useAgentMemoryStore } from '@/stores/useAgentMemoryStore';
import { useGitStore } from '@/stores/useGitStore';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { useUIStore } from '@/stores/useUIStore';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { TodoSendDialog } from '../TodoSendDialog';
import { MemorySection } from './MemorySection';
import { NotesSection } from './NotesSection';
import { PlansSection } from './PlansSection';
import { TodosSection } from './TodosSection';
import { ContextPanelHeaderSlotProvider } from '@/components/layout/contextPanelHeaderSlot';
import { WorkspacePanelBackButton, WorkspacePanelToolbar } from '@/components/layout/WorkspacePanelChrome';
import { useProjectTodoSend } from './useProjectTodoSend';
import { sortTodosWithCompletedLast } from './todoList';
import { DelegatedTooltip } from '@/components/ui/row-tooltip';
import { useSessionKnowledgePins } from './useSessionKnowledgePins';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';

const ROW_TOOLTIP_CLASS = 'transition-none data-[starting-style]:opacity-100 data-[starting-style]:scale-100 data-[ending-style]:opacity-100 data-[ending-style]:scale-100';

const PlanView = lazyWithChunkRecovery(() => import('@/components/views/PlanView').then((module) => ({ default: module.PlanView })));

interface ProjectNotesTodoPanelProps {
  project: ProjectRef | null;
  executionDirectory?: string;
  visible?: boolean;
  canCreateWorktree?: boolean;
  onActionComplete?: () => void;
  onNavigatedToChat?: () => void;
}

const TAB_ORDER = [...PROJECT_KNOWLEDGE_TABS, 'memory'] as const;
type ProjectContextTab = (typeof TAB_ORDER)[number];

export const ProjectNotesTodoPanel: React.FC<ProjectNotesTodoPanelProps> = ({
  project,
  executionDirectory = project?.path,
  visible = true,
  canCreateWorktree = false,
  onActionComplete, onNavigatedToChat,
}) => {
  const { t } = useI18n();

  const contextEntry = useProjectContextStore((state) => state.entry);
  const saveTodos = useProjectContextStore((state) => state.saveTodos);
  const { pinnedNoteIds, pinnedPlanIds, togglePin: toggleSessionPin } = useSessionKnowledgePins();
  const projectPath = project?.path ?? null;

  const memoryEnabled = useUIStore((state) => state.agentMemoryFeatureAvailable && state.agentMemoryToolEnabled);
  const memoryDisabledByServer = useAgentMemoryStore((state) => state.disabled);
  const memoryVisible = projectPath !== null && memoryEnabled && !memoryDisabledByServer;

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const runtime = useGitStore((state) => state.runtimeKey);
  const stateOwner = knowledgeViewKey(runtime);
  const memoryOwner = projectKnowledgeViewKey(runtime, project);
  const [storedTab, setStoredTab] = useWorkspaceViewState('knowledge', stateOwner, 'tab');
  const [openEntry, setOpenEntry] = useWorkspaceViewState('knowledge', stateOwner, 'entry');
  const requestedTab = openEntry?.section ?? storedTab;
  const activeTab: ProjectContextTab = requestedTab === 'memory' && !memoryVisible
    ? 'notes'
    : requestedTab;
  const tabs = TAB_ORDER.filter((tab) => tab !== 'memory' || memoryVisible);

  const openIdIn = (section: ProjectContextTab): string | null => (
    openEntry?.section === section && activeTab === section ? openEntry.id : null
  );
  const openPlanId = openIdIn('plans');
  const entryOpen = openIdIn(activeTab) !== null;
  const listScrollerRef = React.useRef<HTMLDivElement | null>(null);
  const returnPointRef = React.useRef<{ tab: ProjectContextTab; id: string; scrollTop: number } | null>(null);
  const openEntryIn = React.useCallback((section: ProjectContextTab, id: string | null) => {
    if (id) returnPointRef.current = { tab: activeTab, id, scrollTop: listScrollerRef.current?.scrollTop ?? 0 };
    setOpenEntry(id ? { section, id } : null);
  }, [activeTab, setOpenEntry]);
  const openNote = React.useCallback((id: string | null) => openEntryIn('notes', id), [openEntryIn]);
  const heldNoteIds = React.useMemo(() => new Set(contextEntry.notes.map((note) => note.id)), [contextEntry.notes]);
  useKnowledgeNoteRequest({ projectRef: project, visible, notesShown: activeTab === 'notes', heldNoteIds, openNote });
  const openMemory = React.useCallback((id: string | null) => openEntryIn('memory', id), [openEntryIn]);
  const openPlan = React.useCallback((plan: { id: string }) => openEntryIn('plans', plan.id), [openEntryIn]);
  const openPlanFromTodo = React.useCallback((planId: string) => {
    if (contextEntry.plans.some((entry) => entry.id === planId)) openEntryIn('plans', planId);
  }, [contextEntry.plans, openEntryIn]);

  const todos = React.useMemo(
    () => sortTodosWithCompletedLast(contextEntry.todos),
    [contextEntry.todos],
  );
  const isLoading = contextEntry.loading && !contextEntry.loaded;

  const send = useProjectTodoSend({
    directory: executionDirectory,
    chat: project?.id === CHAT_DRAFT_PROJECT_ID,
    canCreateWorktree,
    onActionComplete,
  });

  React.useEffect(() => {
    if (!visible) return;
    return observeProjectContext();
  }, [runtime, visible]);

  const reportedErrorRef = React.useRef<string | null>(null);
  React.useEffect(() => {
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
  }, [contextEntry.error, contextEntry.loaded, t]);

  React.useLayoutEffect(() => {
    const point = returnPointRef.current;
    if (!point || entryOpen) return;
    returnPointRef.current = null;
    if (point.tab !== activeTab) return;
    const scroller = listScrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = point.scrollTop;
    const card = Array.from(scroller.querySelectorAll<HTMLElement>('[data-knowledge-entry-id]'))
      .find((element) => element.dataset.knowledgeEntryId === point.id);
    const target = card && card.tabIndex >= 0 ? card : card?.querySelector<HTMLElement>('button');
    target?.focus({ preventScroll: true });
  }, [activeTab, entryOpen]);

  const planRequest = useUIStore((state) => state.projectKnowledgePlanRequest);
  React.useEffect(() => {
    if (!visible || !planRequest) return;
    useUIStore.getState().clearProjectKnowledgePlanRequest();
    openEntryIn('plans', planRequest.planId);
  }, [openEntryIn, planRequest, visible]);

  // Keep scroll positions saved while the list had no search filter.
  useWorkspaceScroll(listScrollerRef, stateOwner ? JSON.stringify([stateOwner, 'knowledge-list', activeTab, '']) : null,
    contextEntry.loaded && !entryOpen, visible, 'data-knowledge-entry-id');

  const handlePersistTodos = React.useCallback(
    async (nextTodos: ProjectTodoItem[], change?: ProjectTodoChange): Promise<boolean> => {
      const runtimeAtStart = getRuntimeKey();
      const saved = await saveTodos(nextTodos, change);
      if (!saved && runtimeAtStart === getRuntimeKey()) toast.error(t('rightSidebar.contextNotesTodo.todo.saveFailed'));
      return saved;
    },
    [saveTodos, t]
  );

  const planView = (planId: string) => (
    <React.Suspense fallback={null}>
      <ContextPanelHeaderSlotProvider value={null}>
        <PlanView
          visible={visible}
          planId={planId}
          onNavigatedToChat={() => {
            openEntryIn('plans', null);
            onActionComplete?.();
          }}
          onClose={() => openEntryIn('plans', null)}
        />
      </ContextPanelHeaderSlotProvider>
    </React.Suspense>
  );

  return (
    <WorkspaceViewVisible.Provider value={visible}>
      <WorkspaceViewScope.Provider value={stateOwner}>
        <div ref={rootRef} className="flex h-full min-h-0 w-full min-w-0 flex-col">
          {entryOpen ? <WorkspacePanelBackButton onBack={() => openEntryIn(activeTab, null)} /> : (
            <WorkspacePanelToolbar tabs={<SortableTabsStrip items={tabs.map((id) => ({ id, label: t(`rightSidebar.contextNotesTodo.tabs.${id}`) }))}
              activeId={activeTab} onSelect={(id) => { const selected = tabs.find((tab) => tab === id); if (selected) setStoredTab(selected); }}
              variant="active-pill" layoutMode="scrollable" intrinsicWidth />} />
          )}
          <div className="relative min-h-0 min-w-0 flex-1">
            <ScrollableOverlay ref={listScrollerRef} outerClassName="h-full min-w-0" disableHorizontal useScrollShadow
              className={entryOpen ? 'overflow-hidden p-3' : 'px-4 py-1.5'}>
              {activeTab === 'notes' ? (
                <NotesSection
                  onNavigatedToChat={onNavigatedToChat}
                  key={stateOwner}
                  loaded={contextEntry.loaded}
                  legacyDraftProjectPath={projectPath}
                  notes={contextEntry.notes}
                  disabled={isLoading}
                  pinnedNoteIds={pinnedNoteIds}
                  onTogglePinned={(noteId, pinned) => toggleSessionPin('note', noteId, pinned)}
                  openNoteId={openIdIn('notes')}
                  onOpenNote={openNote}
                />
              ) : null}

              {activeTab === 'todos' ? (
                <TodosSection
                  key={runtime}
                  todos={todos}
                  loaded={contextEntry.loaded && !contextEntry.error}
                  readFailed={Boolean(contextEntry.error)}
                  legacyDraftProjectPath={projectPath}
                  plans={contextEntry.plans}
                  onOpenPlan={openPlanFromTodo}
                  disabled={isLoading}
                  canCreateWorktree={canCreateWorktree}
                  sendingTodoId={send.sendingTodoId}
                  onPersistTodos={handlePersistTodos}
                  onSendToCurrentSession={send.sendToCurrentSession}
                  onSendToNewSession={send.sendToNewSession}
                  onSendToNewWorktreeSession={send.sendToNewWorktreeSession}
                />
              ) : null}

              {activeTab === 'memory' && memoryVisible ? (
                <WorkspaceViewScope.Provider value={memoryOwner}>
                  <MemorySection
                    key={memoryOwner}
                    projectPath={projectPath}
                    openMemoryId={openIdIn('memory')}
                    onOpenMemory={openMemory}
                  />
                </WorkspaceViewScope.Provider>
              ) : null}

              {activeTab === 'plans' ? (
                openPlanId ? planView(openPlanId) : (
                  <PlansSection
                    key={stateOwner}
                    projectPath={projectPath}
                    plans={contextEntry.plans}
                    pinnedPlanIds={pinnedPlanIds}
                    onTogglePinned={(planId, pinned) => toggleSessionPin('plan', planId, pinned)}
                    onOpenPlan={openPlan}
                  />
                )
              ) : null}
            </ScrollableOverlay>
          </div>

          <DelegatedTooltip containerRef={rootRef} className={ROW_TOOLTIP_CLASS} />
          <TodoSendDialog open={send.pendingSendTarget !== null}
            onOpenChange={open => { if (!open) send.closeDialog(); }}
            target={send.pendingSendTarget?.kind ?? 'session'} projectDirectory={executionDirectory ?? null}
            submitting={send.isSubmitting} onConfirm={send.confirmSend} />
        </div>
      </WorkspaceViewScope.Provider>
    </WorkspaceViewVisible.Provider>
  );
};
