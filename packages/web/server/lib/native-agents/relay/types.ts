import { z } from 'zod';

import {
  NATIVE_BACKEND_ANTIGRAVITY,
  NATIVE_BACKEND_CLAUDE,
  NATIVE_BACKEND_CODEX,
  NATIVE_PROVIDER_ANTIGRAVITY,
  NATIVE_PROVIDER_CLAUDE,
  NATIVE_PROVIDER_CODEX,
  nativeProviderSchema,
} from '../ids.js';

export const RELAY_BACKENDS = [
  NATIVE_BACKEND_ANTIGRAVITY,
  NATIVE_BACKEND_CODEX,
  NATIVE_BACKEND_CLAUDE,
] as const;

export const relayBackendSchema = z.enum(RELAY_BACKENDS);
export type RelayBackend = z.infer<typeof relayBackendSchema>;

export const RELAY_PROVIDERS = [
  NATIVE_PROVIDER_ANTIGRAVITY,
  NATIVE_PROVIDER_CODEX,
  NATIVE_PROVIDER_CLAUDE,
] as const;

export const relayProviderSchema = z.enum(RELAY_PROVIDERS);
export type RelayProviderId = z.infer<typeof relayProviderSchema>;

export const MAX_RELAY_PARTICIPANTS = 6;

export const relayParticipantSchema = z.object({
  model: z.object({
    providerID: relayProviderSchema,
    modelID: z.string().min(1),
  }).strict(),
  variant: z.string().min(1).optional(),
  label: z.string().trim().min(1).max(120).optional(),
}).strict();

export type RelayParticipant = z.infer<typeof relayParticipantSchema>;

export const relayParticipantKey = (participant: RelayParticipant): string => (
  `${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`
);

export const relayParticipantsSchema = z.array(relayParticipantSchema)
  .min(2, 'Select at least 2 native models for multi-model relay')
  .max(MAX_RELAY_PARTICIPANTS, `Select at most ${MAX_RELAY_PARTICIPANTS} native models for multi-model relay`)
  .refine(
    (items) => new Set(items.map(relayParticipantKey)).size === items.length,
    'Duplicate models are not allowed in a multi-model relay',
  );

export const relayDecisionSchema = z.enum(['continue', 'agree', 'needs_user']);
export type RelayDecision = z.infer<typeof relayDecisionSchema>;

export const relayStatusSchema = z.enum([
  'proposing',
  'relaying',
  'synthesizing',
  'ready_to_execute',
  'paused_needs_user',
  'stopped',
  'failed',
]);
export type RelayStatus = z.infer<typeof relayStatusSchema>;

export const relayActiveStatusSchema = z.enum(['proposing', 'relaying', 'synthesizing']);
export type RelayActiveStatus = z.infer<typeof relayActiveStatusSchema>;

export const isRelayRunningStatus = (status: RelayStatus): status is RelayActiveStatus => (
  status === 'proposing' || status === 'relaying' || status === 'synthesizing'
);

export const relayTurnMetaSchema = z.object({
  runId: z.string().uuid(),
  round: z.number().int().positive(),
  step: z.number().int().positive(),
  stage: relayActiveStatusSchema,
  fromLabel: z.string().trim().min(1).max(120).optional(),
  toLabel: z.string().trim().min(1).max(120),
  providerID: relayProviderSchema,
  modelID: z.string().min(1),
}).strict();

export type RelayTurnMeta = z.infer<typeof relayTurnMetaSchema>;

export const relayRunSchema = z.object({
  version: z.literal(1),
  runId: z.string().uuid(),
  conversationId: z.string().regex(/^ncv_[0-9a-f-]{36}$/),
  directory: z.string().min(1),
  participants: relayParticipantsSchema,
  status: relayStatusSchema,
  resumeStatus: relayActiveStatusSchema.optional(),
  round: z.number().int().positive(),
  step: z.number().int().positive(),
  activeIndex: z.number().int().nonnegative(),
  turnsSpoken: z.array(z.number().int().nonnegative()),
  consecutiveAgrees: z.number().int().nonnegative(),
  awaitingMessageId: z.string().min(1).optional(),
  lastDecision: relayDecisionSchema.optional(),
  pauseReason: z.string().max(2000).optional(),
  pendingQuestionId: z.string().min(1).optional(),
  finalPlan: z.string().optional(),
  error: z.string().max(1000).optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
  endedAt: z.number().optional(),
  revision: z.number().int().nonnegative(),
}).strict();

export type RelayRun = z.infer<typeof relayRunSchema>;

export const relaySnapshotSchema = z.object({
  runId: z.string().uuid(),
  status: relayStatusSchema,
  round: z.number().int().positive(),
  step: z.number().int().positive(),
  activeIndex: z.number().int().nonnegative(),
  participants: z.array(relayParticipantSchema).min(2),
  consecutiveAgrees: z.number().int().nonnegative(),
  pauseReason: z.string().max(2000).optional(),
  error: z.string().max(1000).optional(),
  updatedAt: z.number(),
  revision: z.number().int().nonnegative(),
}).strict();

export type RelaySnapshot = z.infer<typeof relaySnapshotSchema>;

export const toRelaySnapshot = (run: RelayRun): RelaySnapshot => {
  const snapshot: RelaySnapshot = {
    runId: run.runId,
    status: run.status,
    round: run.round,
    step: run.step,
    activeIndex: run.activeIndex,
    participants: run.participants,
    consecutiveAgrees: run.consecutiveAgrees,
    updatedAt: run.updatedAt,
    revision: run.revision,
  };
  if (run.pauseReason !== undefined) snapshot.pauseReason = run.pauseReason;
  if (run.error !== undefined) snapshot.error = run.error;
  return snapshot;
};

export const relayStartInputSchema = z.object({
  directory: z.string().min(1),
  messageID: z.string().min(1),
  parts: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }).passthrough(),
    z.object({ type: z.literal('file'), mime: z.string().min(1), url: z.string().min(1), filename: z.string().optional() }).passthrough(),
  ])).min(1),
  participants: relayParticipantsSchema,
  instructions: z.string().trim().min(1).max(8000).optional(),
}).passthrough();

export type RelayStartInput = z.infer<typeof relayStartInputSchema>;

export const relayResumeInputSchema = z.object({
  directory: z.string().min(1),
  action: z.enum(['retry', 'skip']).default('retry'),
}).strict();

export type RelayResumeInput = z.infer<typeof relayResumeInputSchema>;

export const relayExecuteInputSchema = z.object({
  directory: z.string().min(1),
  model: z.object({
    providerID: nativeProviderSchema,
    modelID: z.string().min(1),
  }).strict(),
  variant: z.string().min(1).optional(),
  messageID: z.string().min(1).optional(),
}).strict();

export type RelayExecuteInput = z.infer<typeof relayExecuteInputSchema>;

export const relayBackendOfProvider = (providerID: RelayProviderId): RelayBackend => {
  if (providerID === NATIVE_PROVIDER_ANTIGRAVITY) return NATIVE_BACKEND_ANTIGRAVITY;
  if (providerID === NATIVE_PROVIDER_CODEX) return NATIVE_BACKEND_CODEX;
  return NATIVE_BACKEND_CLAUDE;
};

export const relayParticipantDisplayLabel = (participant: RelayParticipant): string => {
  if (participant.label?.trim()) return participant.label.trim();
  const prefix = participant.model.providerID === NATIVE_PROVIDER_ANTIGRAVITY
    ? 'AGY'
    : participant.model.providerID === NATIVE_PROVIDER_CODEX
      ? 'Codex'
      : 'Claude';
  return `${prefix} (${participant.model.modelID})`;
};
