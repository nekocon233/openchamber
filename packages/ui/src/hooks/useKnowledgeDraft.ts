import { getRuntimeKey } from '@/lib/runtime-switch';

export type KnowledgeDraftKind = 'note' | 'todo' | 'plan';

export const knowledgePanelKey = (): string => `knowledge:${getRuntimeKey()}`;
