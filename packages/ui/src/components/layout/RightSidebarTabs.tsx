import React from 'react';

import { ProjectNotesTodoPanel, type GroupedProjectKnowledge } from '@/components/session/project-context/ProjectNotesTodoPanel';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useGitStore } from '@/stores/useGitStore';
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
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { useObserveAgentMemoryProject } from '@/hooks/useAgentMemorySync';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { sharedKnowledgeViewKey } from '@/stores/useWorkspaceViewStateStore';
import { WorkspaceProjectGroups } from './WorkspaceProjectGroups';
import { WorkspacePanelToolbar } from './WorkspacePanelChrome';
import { NodePlanView } from '@/components/views/NodePlanView';
import { useViewedNodePlan } from '@/lib/viewedNodePlan';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { useMachineHubProject } from './useMachineHubProject';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';

type ProjectContextPanelProps = {
  visible?: boolean;
  onActionComplete?: () => void;
  onOpenPlan?: (plan: { id: string; title: string; projectRef: ProjectRef }) => void;
};

export const ProjectContextPanel: React.FC<ProjectContextPanelProps> = ({ visible = true, onActionComplete, onOpenPlan }) => {
  const gitDirectories = useGitStore((state) => state.directories);
  const chatSessionDirectory = useSessionUIStore((state) => state.currentSessionDirectory);

  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const plan = useViewedNodePlan((state) => state.plan);

  const node = nodeIdOfLocation(chatSessionDirectory);
  const projectID = useGlobalSessionsStore((state) => node && sessionId ? state.entityById.get(sessionId)?.projectID : null);
  const hubRoot = useMachineHubProject(chatSessionDirectory, projectID);
  const projectRef = useProjectContextOwner(hubRoot ?? chatSessionDirectory);
  const executionDirectory = node ? chatSessionDirectory : projectRef?.path;
  const canCreateWorktree = React.useMemo(() => {
    if (!projectRef || projectRef.id === CHAT_DRAFT_PROJECT_ID) {
      return false;
    }
    return Boolean(executionDirectory && gitDirectories.get(executionDirectory)?.isGitRepo);
  }, [executionDirectory, gitDirectories, projectRef]);

  if (plan && sessionId === plan.sessionId && chatSessionDirectory === plan.directory) {
    return <NodePlanView plan={plan} />;
  }

  if (!isVSCodeRuntime()) {
    return (
      <WorkspaceKnowledge
        current={projectRef}
        executionDirectory={executionDirectory ?? undefined}
        visible={visible}
        onActionComplete={onActionComplete}
        onOpenPlan={onOpenPlan}
      />
    );
  }
  return (
    <div className="h-full min-h-0 overflow-hidden bg-background">
      <ProjectNotesTodoPanel
        projectRef={projectRef}
        executionDirectory={executionDirectory ?? undefined}
        visible={visible}
        canCreateWorktree={canCreateWorktree}
        onActionComplete={onActionComplete}
        onOpenPlan={onOpenPlan}
      />
    </div>
  );
};

function WorkspaceKnowledge({ current, executionDirectory, visible = true, onActionComplete }: ProjectContextPanelProps & { current: ProjectRef | null; executionDirectory?: string }) {
  const { t } = useI18n();
  const runtime = getRuntimeKey();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects);
  const [scope, setScope] = React.useState({ runtime, project: current });
  const projectStillRegistered = useProjectsStore(state => scope.project?.id === CHAT_DRAFT_PROJECT_ID
    || state.projects.some(project => project.id === scope.project?.id && project.path === normalizePath(scope.project?.path)));
  const listProject = showAllProjects && scope.runtime === runtime && projectStillRegistered ? scope.project : current;
  if (scope.runtime !== runtime || scope.project?.id !== listProject?.id || scope.project?.path !== listProject?.path) {
    setScope({ runtime, project: listProject });
  }
  const projects = usePanelProjects(listProject);
  const request = useUIStore(state => state.projectKnowledgePlanRequest);
  const currentId = current?.id ?? null;
  const listProjectId = listProject?.id ?? null;
  const memoryProjectId = showAllProjects ? listProjectId : currentId;
  const requested = request ? projects.find(project => resolveProjectContextId(project) === request.projectContextId) : undefined;
  const owner = sharedKnowledgeViewKey(runtime);
  const [savedTab, setTab] = useWorkspaceViewState('knowledge', owner, 'tab');
  const [detailProjectId, setDetailProjectId] = useWorkspaceViewState('knowledge', owner, 'workspaceDetailProjectId');
  const memoryEnabled = useUIStore(state => state.agentMemoryFeatureAvailable && state.agentMemoryToolEnabled);
  const memoryDisabled = useAgentMemoryStore(state => state.disabled);
  const memoryAvailable = Boolean(memoryProjectId && memoryEnabled && !memoryDisabled);
  const tabs: GroupedProjectKnowledge['tab'][] = memoryAvailable
    ? ['notes', 'todos', 'plans', 'memory']
    : ['notes', 'todos', 'plans'];
  const tab = tabs.includes(savedTab) ? savedTab : 'notes';
  const visibleMemoryProjectPath = visible && showAllProjects && tab === 'memory' ? listProject?.path : null;
  useObserveAgentMemoryProject(visibleMemoryProjectPath);
  const listLabel = t('contextRail.surface.notes');
  // Keep scroll positions saved while the list had no search filter.
  const scrollOwner = owner ? JSON.stringify([owner, 'scroll', tab, '']) : null;
  if (projects.length === 0) return <ProjectNotesTodoPanel projectRef={null} visible={visible} />;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <WorkspaceProjectGroups projects={projects} currentId={listProjectId} projectHeadings={false}
        reveal={request && requested ? { request, projectId: requested.id } : undefined} visible={visible}
        searching={false} listLabel={listLabel}
        scrollOwner={scrollOwner}
        detailProjectId={detailProjectId}
        onCloseDetail={id => setDetailProjectId(current => current === id ? null : current)}
        includesProject={project => tab !== 'memory' || project.id === memoryProjectId}
        toolbar={<WorkspacePanelToolbar
          tabs={<SortableTabsStrip items={tabs.map(id => ({ id, label: t(`rightSidebar.contextNotesTodo.tabs.${id}`) }))}
            activeId={tab} onSelect={id => { const selected = tabs.find(item => item === id); if (selected) setTab(selected); }}
            variant="active-pill" layoutMode="scrollable" intrinsicWidth />}
        />}>
        {(project, groupVisible, detail) => (
          <WorkspaceProjectKnowledge project={project} current={project.id === currentId} executionDirectory={project.id === currentId ? executionDirectory : undefined} visible={groupVisible}
            group={{ tab, detail, canCreate: project.id === listProjectId, openDetail: () => setDetailProjectId(project.id) }}
            onActionComplete={onActionComplete} />
        )}
      </WorkspaceProjectGroups>
    </div>
  );
}

function WorkspaceProjectKnowledge({ project, current, executionDirectory, group, visible = true, onActionComplete }: ProjectContextPanelProps & {
  project: PanelProject;
  current: boolean;
  executionDirectory?: string;
  group: GroupedProjectKnowledge;
}) {
  const { rootIsGitRepo } = useNestedGitDirectory(project.path, { enabled: visible && project.id !== CHAT_DRAFT_PROJECT_ID });
  return (
    <ProjectNotesTodoPanel projectRef={project} executionDirectory={executionDirectory} visible={visible}
      canCreateWorktree={rootIsGitRepo === true && project.id !== CHAT_DRAFT_PROJECT_ID}
      group={group} sessionKnowledge={current} onActionComplete={onActionComplete} />
  );
}
