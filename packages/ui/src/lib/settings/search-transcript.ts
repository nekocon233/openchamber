import { useUIStore } from '@/stores/useUIStore';
import type { SettingsSearchAvailabilityContext, SettingsSearchItem } from './search';

const isClaudeCodeStyle = (ctx: SettingsSearchAvailabilityContext): boolean => (
  (ctx.chatTranscriptStyle ?? useUIStore.getState().chatTranscriptStyle) === 'claude-code'
);

export const TRANSCRIPT_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'chat.transcript-style',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.chatTranscriptStyle',
    descriptionKey: 'settings.openchamber.visual.field.chatTranscriptStyleInfo',
    keywords: ['style', 'openchamber', 'claude code', 'grouped', 'activity', 'compact', 'concise', 'tool calls', 'terminal', 'transcript'],
  },
  {
    id: 'chat.transcript-file-changes-only',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.transcriptFileChangesOnly',
    descriptionKey: 'settings.openchamber.visual.field.transcriptFileChangesOnlyInfo',
    keywords: ['diff', 'edits', 'bash', 'commands', 'hide tools', 'transcript', 'skills', 'mcp'],
    isAvailable: isClaudeCodeStyle,
  },
  {
    id: 'chat.transcript-hide-file-operations',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.transcriptHideFileOperations',
    descriptionKey: 'settings.openchamber.visual.field.transcriptHideFileOperationsInfo',
    keywords: ['edit', 'write', 'patch', 'file operations', 'hide files', 'diff', 'transcript'],
    isAvailable: isClaudeCodeStyle,
  },
  {
    id: 'chat.transcript-fold-file-edits',
    page: 'chat',
    titleKey: 'settings.openchamber.visual.field.transcriptFoldFileEdits',
    descriptionKey: 'settings.openchamber.visual.field.transcriptFoldFileEditsInfo',
    keywords: ['edit', 'write', 'patch', 'diff', 'collapse', 'fold', 'transcript'],
    isAvailable: isClaudeCodeStyle,
  },
];
