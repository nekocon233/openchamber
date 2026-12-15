import { getChatDraftIdentityKey, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type KnowledgeDraftKind = 'note' | 'todo' | 'plan';

export const knowledgeFieldKey = (identity: ChatDraftIdentity | null): string => (
  `knowledge:${identity ? getChatDraftIdentityKey(identity) : ''}`
);

export const knowledgePanelKey = (projectPath: string): string => `knowledge:${getRuntimeKey()}:${projectPath}`;
