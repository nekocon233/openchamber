import path from 'node:path';
import { relayBusyError } from '../relay/helpers.js';
import { createNativeRelayRuntime } from '../relay/runtime.js';
import type { NativeRelayConversationAdapter } from '../relay/runtime.js';
import { isRelayRunningStatus } from '../relay/types.js';
import type { RelayExecuteInput, RelayResumeInput, RelayStartInput } from '../relay/types.js';

export interface ConversationRelayBridgeOptions {
  dataDir: string;
  load: () => Promise<void>;
  conversations: NativeRelayConversationAdapter;
  now: () => number;
}

export const createConversationRelayBridge = ({
  dataDir,
  load,
  conversations,
  now,
}: ConversationRelayBridgeOptions) => {
  const runtime = createNativeRelayRuntime({
    filePath: path.join(dataDir, 'native-agents', 'relays.json'),
    conversations,
    now,
  });

  const assertIdle = (id: string): void => {
    const active = runtime.snapshotFor(id);
    if (active && isRelayRunningStatus(active.status)) throw relayBusyError();
  };

  return {
    runtime,
    assertIdle,
    methods: {
      async startRelay(id: string, input: RelayStartInput) { await load(); return runtime.start(id, input); },
      async synthesizeRelay(id: string, directory: string) { await load(); return runtime.synthesize(id, directory); },
      async stopRelay(id: string, directory: string) { await load(); return runtime.stop(id, directory); },
      async resumeRelay(id: string, input: RelayResumeInput) { await load(); return runtime.resume(id, input); },
      async executeRelay(id: string, input: RelayExecuteInput) { await load(); return runtime.execute(id, input); },
      async dismissRelay(id: string, directory: string) { await load(); return runtime.dismiss(id, directory); },
      relaySpeaksFor(sessionId: string, turnEndedAt?: number) { return runtime.speaksFor(sessionId, turnEndedAt); },
    },
  };
};
