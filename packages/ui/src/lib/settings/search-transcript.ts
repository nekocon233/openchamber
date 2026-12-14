import type { SettingsSearchItem } from './search';

export const TRANSCRIPT_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'chat.concise-transcript',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.conciseTranscript',
    keywords: ['claude code', 'compact', 'concise', 'tool calls', 'terminal', 'transcript'],
  },
  {
    id: 'chat.transcript-file-changes-only',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.transcriptFileChangesOnly',
    descriptionKey: 'settings.openchamber.visual.field.transcriptFileChangesOnlyInfo',
    keywords: ['diff', 'edits', 'bash', 'commands', 'hide tools', 'transcript', 'skills', 'mcp'],
  },
  {
    id: 'chat.transcript-hide-file-operations',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.transcriptHideFileOperations',
    descriptionKey: 'settings.openchamber.visual.field.transcriptHideFileOperationsInfo',
    keywords: ['edit', 'write', 'patch', 'file operations', 'hide files', 'diff', 'transcript'],
  },
];
