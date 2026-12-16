import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useMachineHubProject } from './useMachineHubProject';

export function useConversationProject() {
  const directory = useSessionUIStore((state) => state.currentSessionDirectory);
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const node = nodeIdOfLocation(directory);
  const projectID = useGlobalSessionsStore((state) => node && sessionId ? state.entityById.get(sessionId)?.projectID : null);
  const hubRoot = useMachineHubProject(directory, projectID);
  const project = useProjectContextOwner(hubRoot ?? directory);
  return { project, executionDirectory: (node ? directory : project?.path) ?? undefined };
}
