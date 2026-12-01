import React from 'react';

import { ProjectNotesTodoPanel, type GroupedProjectKnowledge } from '@/components/session/project-context/ProjectNotesTodoPanel';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useGitStore } from '@/stores/useGitStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { formatDirectoryName } from '@/lib/utils';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { resolveProjectContextId, type ProjectRef } from '@/lib/projectContextApi';
import { useI18n } from '@/lib/i18n';
import { isVSCodeRuntime } from '@/lib/desktop';
import { normalizePath } from '@/lib/pathNormalization';
import { usePanelProjects, type PanelProject } from '@/hooks/usePanelProjects';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useUIStore } from '@/stores/useUIStore';
import { useAgentMemoryStore } from '@/stores/useAgentMemoryStore';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { matchesRankQuery } from '@/lib/search/fuzzySearch';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { sharedKnowledgeViewKey } from '@/stores/useWorkspaceViewStateStore';
import { WorkspaceProjectGroups } from './WorkspaceProjectGroups';
import { WorkspacePanelSearch, WorkspacePanelToolbar } from './WorkspacePanelChrome';

type ProjectContextPanelProps = {
  visible?: boolean;
  onActionComplete?: () => void;
  onOpenPlan?: (plan: { id: string; title: string; projectRef: ProjectRef }) => void;
};

export const ProjectContextPanel: React.FC<ProjectContextPanelProps> = ({ visible = true, onActionComplete, onOpenPlan }) => {
  const homeDirectory = useDirectoryStore((state) => state.homeDirectory);
  const { t } = useI18n();
  const gitDirectories = useGitStore((state) => state.directories);
  const chatSessionDirectory = useSessionUIStore((state) => state.currentSessionDirectory);

  const projectRef = useProjectContextOwner(chatSessionDirectory);

  const projects = useProjectsStore((state) => state.projects);
  const labeledProject = React.useMemo(
    () => (projectRef ? projects.find((project) => project.id === projectRef.id) ?? null : null),
    [projectRef, projects],
  );

  const projectLabel = React.useMemo(() => {
    if (!projectRef) {
      return null;
    }
    if (projectRef.id === CHAT_DRAFT_PROJECT_ID) {
      return t('sessions.sidebar.activity.chatsTitle');
    }
    return labeledProject?.label?.trim()
      || formatDirectoryName(projectRef.path, homeDirectory)
      || projectRef.path;
  }, [homeDirectory, labeledProject, projectRef, t]);

  const canCreateWorktree = React.useMemo(() => {
    if (!projectRef || projectRef.id === CHAT_DRAFT_PROJECT_ID) {
      return false;
    }
    return gitDirectories.get(projectRef.path)?.isGitRepo === true;
  }, [gitDirectories, projectRef]);

  if (!isVSCodeRuntime()) {
    return <WorkspaceKnowledge current={projectRef} visible={visible} onActionComplete={onActionComplete} onOpenPlan={onOpenPlan} />;
  }

  return (
    <div className="h-full min-h-0 overflow-hidden bg-background">
      <ProjectNotesTodoPanel
        projectRef={projectRef}
        visible={visible}
        projectLabel={projectLabel}
        canCreateWorktree={canCreateWorktree}
        onActionComplete={onActionComplete}
        onOpenPlan={onOpenPlan}
      />
    </div>
  );
};

function WorkspaceKnowledge({ current, visible = true, onActionComplete }: ProjectContextPanelProps & { current: ProjectRef | null }) {
  const { t } = useI18n();
  const projects = usePanelProjects(current);
  const request = useUIStore(state => state.projectKnowledgePlanRequest);
  const currentId = projects.find(project => project.path === normalizePath(current?.path))?.id ?? null;
  const requested = request ? projects.find(project => resolveProjectContextId(project) === request.projectContextId) : undefined;
  const owner = sharedKnowledgeViewKey(getRuntimeKey());
  const [savedTab, setTab] = useWorkspaceViewState('knowledge', owner, 'tab');
  const [query, setQuery] = useWorkspaceViewState('knowledge', owner, 'query');
  const [detailProjectId, setDetailProjectId] = useWorkspaceViewState('knowledge', owner, 'workspaceDetailProjectId');
  const memoryEnabled = useUIStore(state => state.agentMemoryFeatureAvailable && state.agentMemoryToolEnabled);
  const memoryDisabled = useAgentMemoryStore(state => state.disabled);
  const memoryAvailable = Boolean(currentId && memoryEnabled && !memoryDisabled);
  const tabs: GroupedProjectKnowledge['tab'][] = memoryAvailable
    ? ['notes', 'todos', 'plans', 'memory']
    : ['notes', 'todos', 'plans'];
  const tab = tabs.includes(savedTab) ? savedTab : 'notes';
  const search = query.trim();
  const noMatches = useProjectContextStore(state => Boolean(search) && tab !== 'memory' && projects.every(project => {
    const entry = state.entries[resolveProjectContextId(project)];
    if (!entry?.loaded || entry.error) return false;
    if (tab === 'notes') return !entry.notes.some(note => matchesRankQuery([note.body], search));
    if (tab === 'todos') return !entry.todos.some(todo => matchesRankQuery([todo.text], search));
    return !entry.plans.some(plan => matchesRankQuery([plan.title], search));
  }));
  const listLabel = t('contextRail.surface.notes');
  if (projects.length === 0) return <ProjectNotesTodoPanel projectRef={null} visible={visible} />;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <WorkspaceProjectGroups projects={projects} currentId={currentId} projectHeadings={false}
        reveal={request && requested ? { request, projectId: requested.id } : undefined} visible={visible}
        searching={false} listLabel={listLabel}
        scrollOwner={owner ? JSON.stringify([owner, 'scroll', tab, search]) : null}
        notice={noMatches ? <p role="status" className="px-4 py-2 typography-meta text-muted-foreground">
          {t('rightSidebar.contextNotesTodo.search.noResults', { query: search })}
        </p> : null}
        detailProjectId={detailProjectId}
        onCloseDetail={id => setDetailProjectId(current => current === id ? null : current)}
        includesProject={project => tab !== 'memory' || project.id === currentId}
        toolbar={<WorkspacePanelToolbar
          tabs={<SortableTabsStrip items={tabs.map(id => ({ id, label: t(`rightSidebar.contextNotesTodo.tabs.${id}`) }))}
            activeId={tab} onSelect={id => { const selected = tabs.find(item => item === id); if (selected) setTab(selected); }}
            variant="active-pill" layoutMode="scrollable" intrinsicWidth />}
          search={<WorkspacePanelSearch value={query} onChange={setQuery}
            label={t('rightSidebar.contextNotesTodo.search.placeholderInProject', { project: listLabel })} />}
        />}>
        {(project, groupVisible, detail) => (
          <WorkspaceProjectKnowledge project={project} current={project.id === currentId} visible={groupVisible}
            group={{ tab, query, detail, canCreate: project.id === currentId, openDetail: () => setDetailProjectId(project.id) }}
            onActionComplete={onActionComplete} />
        )}
      </WorkspaceProjectGroups>
    </div>
  );
}

function WorkspaceProjectKnowledge({ project, current, group, visible = true, onActionComplete }: ProjectContextPanelProps & {
  project: PanelProject;
  current: boolean;
  group: GroupedProjectKnowledge;
}) {
  const { rootIsGitRepo } = useNestedGitDirectory(project.path, { enabled: visible && project.id !== CHAT_DRAFT_PROJECT_ID });
  return (
    <ProjectNotesTodoPanel projectRef={project} projectLabel={project.label} visible={visible}
      canCreateWorktree={rootIsGitRepo === true && project.id !== CHAT_DRAFT_PROJECT_ID}
      group={group} sessionKnowledge={current} onActionComplete={onActionComplete} />
  );
}
