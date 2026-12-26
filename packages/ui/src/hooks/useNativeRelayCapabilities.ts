import React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { supportsNativeRelayBackend } from '@/lib/native-agents/capabilities';
import type { NativeBackend } from '@/lib/native-agents/ids';
import { getRuntimeKey } from '@/lib/runtime-switch';

const RELAY_CANDIDATE_BACKENDS: readonly NativeBackend[] = ['antigravity', 'codex', 'claude'];

export const useNativeRelayCapabilities = (eligible: boolean): readonly NativeBackend[] => {
  const { nativeAgents } = useRuntimeAPIs();
  const runtimeKey = getRuntimeKey();
  const [backends, setBackends] = React.useState<readonly NativeBackend[]>([]);

  React.useEffect(() => {
    let active = true;
    setBackends([]);
    if (!eligible || !nativeAgents.supported) return () => { active = false; };
    void nativeAgents.capabilities()
      .then((capabilities) => {
        if (!active) return;
        setBackends(RELAY_CANDIDATE_BACKENDS.filter((backend) => supportsNativeRelayBackend(capabilities, backend)));
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [eligible, nativeAgents, runtimeKey]);

  return backends;
};
