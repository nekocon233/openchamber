import React from 'react';

import { WorkStatusGoalRow } from './WorkStatusGoalRow';
import { WorkStatusSettleKeyContext } from './settleContext';
import { WorkStatusPrimaryGroup } from './WorkStatusPrimaryGroup';
import { WorkStatusUsageSection } from './WorkStatusUsageSection';
import { WorkStatusTelemetrySection } from './WorkStatusTelemetrySection';
import { WorkStatusSubagentsSection } from './WorkStatusSubagentsSection';
import { WorkStatusWorkflowsSection } from './WorkStatusWorkflowsSection';
import { WorkStatusTasksSection } from './WorkStatusTasksSection';
import { WorkStatusMcpSection } from './WorkStatusMcpSection';
import { WorkStatusPinnedSection } from './WorkStatusPinnedSection';
import { WorkStatusContextSection } from './WorkStatusContextSection';
import { WorkStatusRecapSection } from './WorkStatusRecapSection';
import { WorkStatusExtensionSection } from './WorkStatusExtensionSection';
import { useSessionRecordDemand } from '@/sync/use-sync';
import { GuestMachine } from '@/lib/guests/GuestMachine';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { isExtensionSectionId, isWorkStatusSectionVisible, type WorkStatusSectionId } from './sections';
import type { WorkStatusSectionLayout } from './useWorkStatusSectionLayout';

import { isNativeSessionId } from '@/lib/native-agents/ids';
import { useNativeSessionBackend } from '@/lib/native-agents/useNativeSession';
import { WorkStatusTodosSection } from './WorkStatusTodosSection';
import { WorkStatusChecklistSection } from './WorkStatusChecklistSection';
import { WorkStatusBackgroundTasksSection } from './WorkStatusBackgroundTasksSection';
import { WorkStatusPlanSection } from './WorkStatusPlanSection';

const openCodeSections = new Set<WorkStatusSectionId>(['tasks', 'workflows', 'mcp', 'pinned']);

export const WorkStatusSectionList: React.FC<{
  sessionId: string | null;
  directory: string | null;
  repositoryEnabled: boolean;
  layout: WorkStatusSectionLayout;
  visible?: boolean;
  showContextTokens?: boolean;
  prewarmPrStatus?: boolean;
}> = ({ sessionId, directory, repositoryEnabled, layout, visible = true, showContextTokens = false, prewarmPrStatus = false }) => {
  const { extensionSections, sectionOrder, hiddenSections } = layout;
  const sectionVisible = (id: Parameters<typeof isWorkStatusSectionVisible>[1]) => isWorkStatusSectionVisible(hiddenSections, id);
  const isNative = sessionId !== null && isNativeSessionId(sessionId);
  const backend = useNativeSessionBackend(sessionId, directory);
  useSessionRecordDemand(sessionId, !isNative && visible && sectionVisible('contextSources'));

  const secondarySections = {
    recap: <WorkStatusRecapSection sessionId={sessionId} directory={directory} />,
    usage: <GuestMachine nodeId={nodeIdOfLocation(directory)}><WorkStatusUsageSection visible={visible} directory={directory} /></GuestMachine>,
    telemetry: <WorkStatusTelemetrySection sessionId={sessionId} directory={directory} />,
    subagents: <WorkStatusSubagentsSection sessionId={sessionId} directory={directory} />,
    tasks: <WorkStatusTasksSection sessionId={sessionId} />,
    taskChecklist: backend === 'codex'
      ? <WorkStatusTodosSection sessionId={sessionId} directory={directory} />
      : <WorkStatusChecklistSection sessionId={sessionId} directory={directory} />,
    taskBackground: <WorkStatusBackgroundTasksSection sessionId={sessionId} directory={directory} />,
    taskPlan: <WorkStatusPlanSection sessionId={sessionId} directory={directory} />,
    workflows: <WorkStatusWorkflowsSection sessionId={sessionId} directory={directory} />,
    mcp: <WorkStatusMcpSection sessionId={sessionId} directory={directory} />,
    pinned: <WorkStatusPinnedSection sessionId={sessionId} directory={directory} />,
    contextSources: <WorkStatusContextSection sessionId={sessionId} directory={directory} />,
  } satisfies Record<Exclude<WorkStatusSectionId, 'session' | 'repository'>, React.ReactNode>;

  const showRepository = repositoryEnabled && sectionVisible('repository');
  return (
    <WorkStatusSettleKeyContext.Provider value={visible ? sessionId ?? '' : ''}>
    <WorkStatusPrimaryGroup
      sessionId={sessionId}
      directory={directory}
      showSession={sectionVisible('session')}
      showRepository={showRepository}
      showContextTokens={showContextTokens}
      prewarmPrStatus={prewarmPrStatus}
      goalRow={<WorkStatusGoalRow sessionId={sessionId} directory={directory} />}
    >
      {(primary) => sectionOrder.map((id) => {
        if (!sectionVisible(id)) return null;
        if (isExtensionSectionId(id)) {
          const guest = extensionSections.byId.get(id);
          if (!guest) return null;
          return <WorkStatusExtensionSection key={id} guest={guest} directory={directory} sessionId={sessionId} />;
        }
        if (isNative && openCodeSections.has(id)) return null;
        return <React.Fragment key={id}>{id === 'session' || id === 'repository' ? primary[id] : secondarySections[id]}</React.Fragment>;
      })}
    </WorkStatusPrimaryGroup>
    </WorkStatusSettleKeyContext.Provider>
  );
};
