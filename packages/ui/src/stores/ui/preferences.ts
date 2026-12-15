import { z } from 'zod';
import type { ChatTranscriptStyle, DocumentAttachBehavior, FileEditorKeymap, FollowUpBehavior, LargeTextPasteBehavior, UIStore } from './types';

export const DEFAULT_FOLLOW_UP_BEHAVIOR: FollowUpBehavior = 'queue';

export const DEFAULT_CHAT_TRANSCRIPT_STYLE: ChatTranscriptStyle = 'openchamber';

export const normalizeChatTranscriptStyle = (value: unknown): ChatTranscriptStyle => (
  value === 'claude-code' ? 'claude-code' : DEFAULT_CHAT_TRANSCRIPT_STYLE
);

export const clampContextEditorTreeWidth = (width: number): number =>
  Math.min(480, Math.max(200, Math.round(width)));

export const DEFAULT_LARGE_TEXT_PASTE_BEHAVIOR: LargeTextPasteBehavior = 'ask';

export const normalizeLargeTextPasteBehavior = (value: unknown): LargeTextPasteBehavior => {
  if (value === 'attach' || value === 'inline' || value === 'ask' || value === 'inline-double-paste') {
    return value;
  }
  return DEFAULT_LARGE_TEXT_PASTE_BEHAVIOR;
};

export const DEFAULT_DOCUMENT_ATTACH_BEHAVIOR: DocumentAttachBehavior = 'ask';

export const documentAttachBehaviorSchema = z.enum(['ask', 'save', 'convert']).catch(DEFAULT_DOCUMENT_ATTACH_BEHAVIOR);

export function normalizeFileEditorKeymap(value: unknown): FileEditorKeymap {
  return value === 'vim' ? 'vim' : 'default';
}

export const DEFAULT_SELECTION_APPROVAL_TEXT = 'Sounds good';

export const DEFAULT_EDITOR_FONT_SIZE = 12;

export const DEFAULT_CONTEXT_EDITOR_TREE_WIDTH = 208;

const defaultMobileHiddenSections: readonly string[] = ['subagents'];

export const selectMobileWorkStatusHiddenSections = (
  state: Pick<UIStore, 'mobileWorkStatusHiddenSections' | 'workStatusHiddenSections' | 'workStatusHiddenSectionsExplicit'>,
): readonly string[] => state.mobileWorkStatusHiddenSections ?? (
  state.workStatusHiddenSectionsExplicit || state.workStatusHiddenSections.length > 0
    ? state.workStatusHiddenSections
    : defaultMobileHiddenSections
);

export const DEFAULT_GIT_SIDEBAR_WIDTH = 290;

export const clampGitSidebarWidth = (width: number): number =>
  Number.isNaN(Number(width)) ? DEFAULT_GIT_SIDEBAR_WIDTH : Math.min(560, Math.max(200, Math.round(Number(width))));

export const DEFAULT_WORKFLOWS_SIDEBAR_WIDTH = 256;

export const clampWorkflowsSidebarWidth = (width: number): number =>
  Number.isNaN(Number(width)) ? DEFAULT_WORKFLOWS_SIDEBAR_WIDTH : Math.min(480, Math.max(200, Math.round(Number(width))));
