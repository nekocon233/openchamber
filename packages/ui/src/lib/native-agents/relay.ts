import { create } from 'zustand';
import { z } from 'zod';

import type { Message, Session } from '@/lib/opencode/model';
import {
  NATIVE_PROVIDER_ANTIGRAVITY,
  NATIVE_PROVIDER_CLAUDE,
  NATIVE_PROVIDER_CODEX,
} from './ids';

const NATIVE_RELAY_PROVIDERS = [
  NATIVE_PROVIDER_ANTIGRAVITY,
  NATIVE_PROVIDER_CODEX,
  NATIVE_PROVIDER_CLAUDE,
] as const;

const MAX_NATIVE_RELAY_PARTICIPANTS = 6;

const nativeRelayProviderSchema = z.enum(NATIVE_RELAY_PROVIDERS);
type NativeRelayProviderId = z.infer<typeof nativeRelayProviderSchema>;

export const isNativeRelayProviderId = (providerId: string): providerId is NativeRelayProviderId => (
  providerId === NATIVE_PROVIDER_ANTIGRAVITY
  || providerId === NATIVE_PROVIDER_CODEX
  || providerId === NATIVE_PROVIDER_CLAUDE
);

const nativeRelayParticipantSchema = z.object({
  model: z.object({
    providerID: nativeRelayProviderSchema,
    modelID: z.string().min(1),
  }),
  variant: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(120).optional(),
});

export type NativeRelayParticipant = z.infer<typeof nativeRelayParticipantSchema>;

const nativeRelayStatusSchema = z.enum([
  'proposing',
  'relaying',
  'synthesizing',
  'ready_to_execute',
  'paused_needs_user',
  'stopped',
  'failed',
]);
type NativeRelayStatus = z.infer<typeof nativeRelayStatusSchema>;

export const nativeRelaySnapshotSchema = z.object({
  runId: z.string().uuid(),
  status: nativeRelayStatusSchema,
  round: z.number().int().positive(),
  step: z.number().int().positive(),
  activeIndex: z.number().int().nonnegative(),
  participants: z.array(nativeRelayParticipantSchema).min(2),
  consecutiveAgrees: z.number().int().nonnegative(),
  pauseReason: z.string().max(2000).optional(),
  error: z.string().max(1000).optional(),
  updatedAt: z.number(),
  revision: z.number().int().nonnegative(),
});

export type NativeRelaySnapshot = z.infer<typeof nativeRelaySnapshotSchema>;

const nativeRelayTurnMetaSchema = z.object({
  runId: z.string().uuid(),
  round: z.number().int().positive(),
  step: z.number().int().positive(),
  stage: z.enum(['proposing', 'relaying', 'synthesizing']),
  fromLabel: z.string().trim().min(1).max(120).optional(),
  toLabel: z.string().trim().min(1).max(120),
  providerID: nativeRelayProviderSchema,
  modelID: z.string().min(1),
});

export type NativeRelayTurnMeta = z.infer<typeof nativeRelayTurnMetaSchema>;

export const nativeRelayExecuteResultSchema = z.object({
  accepted: z.literal(true),
  messageID: z.string().min(1),
});

export const nativeRelayDismissResultSchema = z.object({
  dismissed: z.boolean(),
});

const sessionRelayMetadataSchema = z.object({
  openchamber: z.object({
    native: z.object({
      relay: nativeRelaySnapshotSchema,
    }),
  }),
});

const messageRelayMetadataSchema = z.object({
  openchamber: z.object({
    nativeRelay: nativeRelayTurnMetaSchema,
  }),
});

export const readNativeRelaySnapshot = (metadata: Session['metadata'] | undefined): NativeRelaySnapshot | null => (
  sessionRelayMetadataSchema.safeParse(metadata).data?.openchamber.native.relay ?? null
);

export const readNativeRelayTurnMeta = (message: Pick<Message, 'role' | 'metadata'> | undefined): NativeRelayTurnMeta | null => {
  if (!message || message.role !== 'user') return null;
  return messageRelayMetadataSchema.safeParse(message.metadata).data?.openchamber.nativeRelay ?? null;
};

export const isNativeRelayRunning = (status: NativeRelayStatus | undefined | null): boolean => (
  status === 'proposing' || status === 'relaying' || status === 'synthesizing'
);

const nativeRelayParticipantKey = (participant: Pick<NativeRelayParticipant, 'model' | 'variant'>): string => (
  `${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`
);

const nativeRelayProviderShortName = (providerId: NativeRelayProviderId): string => {
  if (providerId === NATIVE_PROVIDER_ANTIGRAVITY) return 'AGY';
  if (providerId === NATIVE_PROVIDER_CODEX) return 'Codex';
  return 'Claude';
};

export const formatRelayParticipantLabel = (participant: NativeRelayParticipant): string => (
  participant.label?.trim() || `${nativeRelayProviderShortName(participant.model.providerID)} ${participant.model.modelID}`
);

export const nativeRelayScopeKey = (
  runtimeKey: string,
  sessionId: string | null | undefined,
  draftId: number | string | null | undefined,
  directory: string | null | undefined,
): string | null => {
  if (sessionId) return `${runtimeKey}:session:${sessionId}`;
  if (draftId !== undefined && draftId !== null) return `${runtimeKey}:draft:${String(draftId)}`;
  if (directory) return `${runtimeKey}:dir:${directory}`;
  return null;
};

export const formatRelayTriggerSummary = (
  participants: ReadonlyArray<NativeRelayParticipant>,
  formatCount: (count: string) => string,
): string => {
  if (participants.length === 2) {
    const first = participants[0];
    const second = participants[1];
    if (first && second) {
      return `${nativeRelayProviderShortName(first.model.providerID)} + ${nativeRelayProviderShortName(second.model.providerID)}`;
    }
  }
  return formatCount(String(participants.length));
};

export const migrateRelaySelectionForDraft = (
  runtimeKey: string,
  draftId: number,
  sessionId: string,
  directory: string | null | undefined,
  participants: ReadonlyArray<NativeRelayParticipant> | undefined,
): void => {
  if (!participants || participants.length < 2) return;
  const fromScope = nativeRelayScopeKey(runtimeKey, null, draftId, directory);
  const toScope = nativeRelayScopeKey(runtimeKey, sessionId, undefined, directory);
  if (fromScope && toScope) useNativeRelaySelectionStore.getState().migrateScope(fromScope, toScope);
};

interface NativeRelaySelectionState {
  byScope: Record<string, NativeRelayParticipant[]>;
  toggleParticipant: (scopeKey: string, participant: NativeRelayParticipant) => void;
  setParticipants: (scopeKey: string, participants: NativeRelayParticipant[]) => void;
  updateParticipantVariant: (scopeKey: string, index: number, variant: string | undefined) => void;
  removeParticipant: (scopeKey: string, index: number) => void;
  clearScope: (scopeKey: string) => void;
  migrateScope: (fromScopeKey: string, toScopeKey: string) => void;
}

const EMPTY_PARTICIPANTS: NativeRelayParticipant[] = [];

export const selectRelayParticipants = (scopeKey: string | null) => (
  (state: NativeRelaySelectionState): NativeRelayParticipant[] => (
    scopeKey ? (state.byScope[scopeKey] ?? EMPTY_PARTICIPANTS) : EMPTY_PARTICIPANTS
  )
);

export const useNativeRelaySelectionStore = create<NativeRelaySelectionState>((set) => ({
  byScope: {},
  toggleParticipant: (scopeKey, participant) => set((state) => {
    const current = state.byScope[scopeKey] ?? [];
    const targetKey = nativeRelayParticipantKey(participant);
    const existingIndex = current.findIndex((entry) => nativeRelayParticipantKey(entry) === targetKey);
    if (existingIndex >= 0) {
      const next = current.filter((_, index) => index !== existingIndex);
      if (next.length === 0) {
        const rest = { ...state.byScope };
        delete rest[scopeKey];
        return { byScope: rest };
      }
      return { byScope: { ...state.byScope, [scopeKey]: next } };
    }
    if (current.length >= MAX_NATIVE_RELAY_PARTICIPANTS) return state;
    return { byScope: { ...state.byScope, [scopeKey]: [...current, participant] } };
  }),
  setParticipants: (scopeKey, participants) => set((state) => {
    const seen = new Set<string>();
    const deduped: NativeRelayParticipant[] = [];
    for (const item of participants) {
      const key = nativeRelayParticipantKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
      if (deduped.length >= MAX_NATIVE_RELAY_PARTICIPANTS) break;
    }
    if (deduped.length === 0) {
      if (!(scopeKey in state.byScope)) return state;
      const rest = { ...state.byScope };
      delete rest[scopeKey];
      return { byScope: rest };
    }
    return { byScope: { ...state.byScope, [scopeKey]: deduped } };
  }),
  updateParticipantVariant: (scopeKey, index, variant) => set((state) => {
    const current = state.byScope[scopeKey];
    if (!current || index < 0 || index >= current.length) return state;
    const target = current[index];
    if (!target) return state;
    const updated: NativeRelayParticipant = { model: target.model };
    if (variant) updated.variant = variant;
    if (target.label) updated.label = target.label;
    const updatedKey = nativeRelayParticipantKey(updated);
    if (current.some((entry, entryIndex) => entryIndex !== index && nativeRelayParticipantKey(entry) === updatedKey)) {
      return state;
    }
    const next = current.map((entry, entryIndex) => (entryIndex === index ? updated : entry));
    return { byScope: { ...state.byScope, [scopeKey]: next } };
  }),
  removeParticipant: (scopeKey, index) => set((state) => {
    const current = state.byScope[scopeKey];
    if (!current || index < 0 || index >= current.length) return state;
    const next = current.filter((_, entryIndex) => entryIndex !== index);
    if (next.length === 0) {
      const rest = { ...state.byScope };
      delete rest[scopeKey];
      return { byScope: rest };
    }
    return { byScope: { ...state.byScope, [scopeKey]: next } };
  }),
  clearScope: (scopeKey) => set((state) => {
    if (!(scopeKey in state.byScope)) return state;
    const rest = { ...state.byScope };
    delete rest[scopeKey];
    return { byScope: rest };
  }),
  migrateScope: (fromScopeKey, toScopeKey) => set((state) => {
    const existing = state.byScope[fromScopeKey];
    if (!existing || fromScopeKey === toScopeKey) return state;
    const rest = { ...state.byScope };
    delete rest[fromScopeKey];
    rest[toScopeKey] = existing;
    return { byScope: rest };
  }),
}));
