import { useUIStore } from '@/stores/useUIStore';
import { parseBoolean } from './parsers';
import type { SettingsFieldSpec } from './registry';

const uiBool = <K extends 'conciseTranscript' | 'transcriptFileChangesOnly' | 'transcriptHideFileOperations'>(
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

export const TRANSCRIPT_REGISTRY_FIELDS = {
  conciseTranscript: uiBool('conciseTranscript', (v) => useUIStore.getState().setConciseTranscript(v)),
  transcriptFileChangesOnly: uiBool('transcriptFileChangesOnly', (v) => useUIStore.getState().setTranscriptFileChangesOnly(v)),
  transcriptHideFileOperations: uiBool('transcriptHideFileOperations', (v) => useUIStore.getState().setTranscriptHideFileOperations(v)),
};
