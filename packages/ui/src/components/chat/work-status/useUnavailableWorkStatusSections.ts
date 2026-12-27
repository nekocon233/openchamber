import React from 'react';

import { useUIStore } from '@/stores/useUIStore';
import { selectWorkflowsShown } from '@/lib/workflows/availability';
import { selectSessionTodosOn, useSessionTodosStore } from '@/stores/useSessionTodosStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { WorkStatusSectionId } from './sections';

export const useUnavailableWorkStatusSections = (): readonly WorkStatusSectionId[] => {
  const workflows = useUIStore(selectWorkflowsShown);
  const recap = useUIStore((state) => state.sessionRecapEnabled);
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const tasks = useSessionTodosStore(selectSessionTodosOn(sessionId));
  return React.useMemo(() => [
    'mcp' as const,
    ...(recap ? [] : ['recap' as const]),
    ...(workflows ? [] : ['workflows' as const]),
    ...(tasks ? [] : ['tasks' as const]),
  ], [recap, tasks, workflows]);
};
