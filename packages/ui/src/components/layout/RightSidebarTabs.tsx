import React from 'react';

import { ProjectNotesTodoPanel } from '@/components/session/project-context/ProjectNotesTodoPanel';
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
import { WorkspaceProjectGroups } from './WorkspaceProjectGroups';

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
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);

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

  if (showAllProjects && !isVSCodeRuntime()) {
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

function WorkspaceKnowledge({ current, visible = true, onActionComplete, onOpenPlan }: ProjectContextPanelProps & { current: ProjectRef | null }) {
  const projects = usePanelProjects(current);
  const request = useUIStore(state => state.projectKnowledgePlanRequest);
  const currentId = projects.find(project => project.path === normalizePath(current?.path))?.id ?? null;
  const requested = request ? projects.find(project => resolveProjectContextId(project) === request.projectContextId) : undefined;
  if (projects.length === 0) return <ProjectNotesTodoPanel projectRef={null} visible={visible} />;
  return (
    <div className="h-full min-h-0 overflow-hidden bg-background">
      <WorkspaceProjectGroups projects={projects} currentId={currentId}
        reveal={request && requested ? { request, projectId: requested.id } : undefined} visible={visible}>
        {(project, groupVisible) => (
          <WorkspaceProjectKnowledge project={project} current={project.id === currentId} visible={groupVisible}
            onActionComplete={onActionComplete} onOpenPlan={onOpenPlan} />
        )}
      </WorkspaceProjectGroups>
    </div>
  );
}

function WorkspaceProjectKnowledge({ project, current, visible = true, onActionComplete, onOpenPlan }: ProjectContextPanelProps & {
  project: PanelProject;
  current: boolean;
}) {
  const { rootIsGitRepo } = useNestedGitDirectory(project.path, { enabled: visible && project.id !== CHAT_DRAFT_PROJECT_ID });
  return (
    <ProjectNotesTodoPanel projectRef={project} projectLabel={project.label} visible={visible}
      canCreateWorktree={rootIsGitRepo === true && project.id !== CHAT_DRAFT_PROJECT_ID}
      inProjectGroup sessionKnowledge={current} onActionComplete={onActionComplete} onOpenPlan={onOpenPlan} />
  );
}
