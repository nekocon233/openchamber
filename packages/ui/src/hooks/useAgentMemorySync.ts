
import React from 'react';

import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useAgentMemoryStore } from '@/stores/useAgentMemoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';

const AGENT_MEMORY_FRESH_MS = 60_000;

export const useObserveAgentMemoryProject = (projectPath: string | null | undefined): void => {
  const observe = useAgentMemoryStore(state => state.observePanelProject);
  const runtimeKey = getRuntimeKey();
  React.useLayoutEffect(() => {
    if (projectPath) return observe(projectPath);
  }, [observe, projectPath, runtimeKey]);
};

export const useAgentMemorySync = (directory: string | null): void => {
  const enabled = useUIStore((state) => (
    state.agentMemoryFeatureAvailable && state.agentMemoryToolEnabled
  ));
  const load = useAgentMemoryStore((state) => state.load);
  const panelProjectPath = useAgentMemoryStore((state) => state.visiblePanelProjectPath);
  const owner = useProjectContextOwner(directory);
  const projectPath = panelProjectPath ?? owner?.path ?? null;

  React.useEffect(() => {
    if (!enabled) {
      return;
    }
    void load(projectPath, { maxAgeMs: AGENT_MEMORY_FRESH_MS });
  }, [enabled, load, projectPath]);

  React.useEffect(() => {
    if (!enabled) {
      return;
    }
    return subscribeOpenchamberEvents((event) => {
      if (event.type === 'agent-memory-changed') {
        void load(projectPath);
      }
    });
  }, [enabled, load, projectPath]);
};
