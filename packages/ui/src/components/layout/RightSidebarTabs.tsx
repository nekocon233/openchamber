import React from 'react';

import { ProjectNotesTodoPanel } from '@/components/session/project-context/ProjectNotesTodoPanel';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { NodePlanView } from '@/components/views/NodePlanView';
import { useViewedNodePlan } from '@/lib/viewedNodePlan';
import { useConversationProject } from './useConversationProject';

type ProjectContextPanelProps = {
  visible?: boolean;
  onActionComplete?: () => void;
  onNavigatedToChat?: () => void;
};

export const ProjectContextPanel: React.FC<ProjectContextPanelProps> = ({ visible = true, onActionComplete, onNavigatedToChat }) => {
  const chatSessionDirectory = useSessionUIStore((state) => state.currentSessionDirectory);
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const plan = useViewedNodePlan((state) => state.plan);
  const { project, executionDirectory } = useConversationProject();
  const projectRepository = project && project.id !== CHAT_DRAFT_PROJECT_ID ? project.path : null;
  const { rootIsGitRepo } = useNestedGitDirectory(projectRepository, { enabled: visible && projectRepository !== null });

  if (plan && sessionId === plan.sessionId && chatSessionDirectory === plan.directory) {
    return <NodePlanView plan={plan} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <ProjectNotesTodoPanel
        project={project}
        executionDirectory={executionDirectory}
        visible={visible}
        canCreateWorktree={projectRepository !== null && rootIsGitRepo === true}
        onActionComplete={onActionComplete}
        onNavigatedToChat={onNavigatedToChat}
      />
    </div>
  );
};
