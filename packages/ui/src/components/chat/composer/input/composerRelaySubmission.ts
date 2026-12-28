import type { AttachedFile } from '@/stores/types/sessionTypes';
import type { QueuedMessage } from '@/stores/messageQueueStore';
import { isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import {
  isNativeRelayRunning,
  nativeRelayScopeKey,
  readNativeRelaySnapshot,
  useNativeRelaySelectionStore,
  type NativeRelayParticipant,
} from '@/lib/native-agents/relay';
import type { unifiedNativeSessionState } from '@/lib/native-agents/ids';
import type { useComposerRuntime } from './useComposerRuntime';

interface ComposerRelayLookup {
  runtimeKey: string;
  currentSessionId: string | null | undefined;
  draftId: number | undefined;
  directory: string | null | undefined;
  disabled: boolean;
}

export const resolveComposerRelayParticipants = ({
  runtimeKey,
  currentSessionId,
  draftId,
  directory,
  disabled,
}: ComposerRelayLookup): NativeRelayParticipant[] | undefined => {
  if (disabled) return undefined;
  if (currentSessionId && !isUnifiedNativeSessionId(currentSessionId)) return undefined;
  const scopeKey = nativeRelayScopeKey(runtimeKey, currentSessionId ?? null, draftId, directory);
  if (!scopeKey) return undefined;
  const lineup = useNativeRelaySelectionStore.getState().byScope[scopeKey];
  return lineup && lineup.length >= 2 ? lineup : undefined;
};

interface CapturedQueueInput {
  message: string;
  hasContent: boolean;
  attachments: AttachedFile[];
  originalMessage?: string;
  selection?: QueuedMessage['sendConfig'];
}

export const buildCapturedQueueInput = ({
  queueInput,
  hasPresetText,
  takenComposerText,
  originalComposerText,
  omitSelection,
}: {
  queueInput: CapturedQueueInput;
  hasPresetText: boolean;
  takenComposerText: string;
  originalComposerText: string;
  omitSelection: boolean;
}): CapturedQueueInput => {
  const payload: CapturedQueueInput = {
    message: queueInput.message,
    hasContent: queueInput.hasContent,
    attachments: queueInput.attachments,
  };
  if (hasPresetText && queueInput.originalMessage === undefined) payload.originalMessage = takenComposerText;
  else if (omitSelection) payload.originalMessage = originalComposerText;
  else if (queueInput.originalMessage !== undefined) payload.originalMessage = queueInput.originalMessage;
  if (!omitSelection && queueInput.selection !== undefined) payload.selection = queueInput.selection;
  return payload;
};

export const readAuthoritativeRelayState = async ({
  nativeAgents,
  sessionId,
  directory,
  parseExecution,
}: {
  nativeAgents: NonNullable<ReturnType<typeof useComposerRuntime>['nativeAgents']>;
  sessionId: string;
  directory: string | null | undefined;
  parseExecution: typeof unifiedNativeSessionState;
}): Promise<{ relayRunning: boolean; execution: ReturnType<typeof unifiedNativeSessionState> }> => {
  if (!directory) throw new Error('Missing conversation directory');
  const session = await nativeAgents.getSession(sessionId, directory);
  const relaySnapshot = readNativeRelaySnapshot(session.metadata);
  if (relaySnapshot && isNativeRelayRunning(relaySnapshot.status)) {
    return { relayRunning: true, execution: undefined };
  }
  const execution = parseExecution(session.metadata);
  if (!execution) throw new Error('Missing conversation state');
  return { relayRunning: false, execution };
};
