import { useUIStore, type ChatTranscriptStyle } from '@/stores/useUIStore';
import { parseBoolean, parseOneOf } from './parsers';
import type { SettingsFieldSpec } from './registry';

const uiBool = <K extends 'conciseTranscript' | 'transcriptFileChangesOnly' | 'transcriptHideFileOperations' | 'transcriptFoldFileEdits'>(
  key: K,
  write: (value: boolean) => void,
): SettingsFieldSpec<boolean> => ({
  scope: 'profile' as const,
  parse: parseBoolean,
  ui: {
    read: () => useUIStore.getState()[key],
    write,
    autoSave: true,
  },
});

const chatTranscriptStyleField: SettingsFieldSpec<ChatTranscriptStyle> = {
  scope: 'profile',
  parse: parseOneOf(['openchamber', 'claude-code'] as const),
  ui: {
    read: () => useUIStore.getState().chatTranscriptStyle,
    write: (v) => useUIStore.getState().setChatTranscriptStyle(v),
    autoSave: true,
  },
};

export const TRANSCRIPT_REGISTRY_FIELDS = {
  conciseTranscript: uiBool('conciseTranscript', (v) => useUIStore.getState().setConciseTranscript(v)),
  chatTranscriptStyle: chatTranscriptStyleField,
  transcriptFileChangesOnly: uiBool('transcriptFileChangesOnly', (v) => useUIStore.getState().setTranscriptFileChangesOnly(v)),
  transcriptHideFileOperations: uiBool('transcriptHideFileOperations', (v) => useUIStore.getState().setTranscriptHideFileOperations(v)),
  transcriptFoldFileEdits: uiBool('transcriptFoldFileEdits', (v) => useUIStore.getState().setTranscriptFoldFileEdits(v)),
};
