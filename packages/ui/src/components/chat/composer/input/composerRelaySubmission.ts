import { isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import {
  nativeRelayScopeKey,
  useNativeRelaySelectionStore,
  type NativeRelayParticipant,
} from '@/lib/native-agents/relay';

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
