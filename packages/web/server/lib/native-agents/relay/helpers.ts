import { isRecord, isString } from '../../shared/guards.js';
import type { JsonObject } from '../../shared/json-values.js';
import { nativeModelSupportsVariant } from '../catalog.js';
import type { VariantCapableModel } from '../catalog.js';
import { NativeAgentError, invalidRequestError } from '../errors.js';
import { nativeBackendOfProviderId } from '../ids.js';
import type { NativeBackend } from '../ids.js';
import type { NativeMessageRecord } from '../records.js';
import { extractTurnReply } from './prompts.js';
import type { TurnReplyOutcome } from './prompts.js';
import { isRelayRunningStatus, relayBackendOfProvider } from './types.js';
import type { RelayParticipant, RelayRun } from './types.js';

export interface PendingIdleTarget {
  runId: string;
  awaitingMessageId: string;
  generation: number;
}

export const buildPausedQuestionRun = (run: RelayRun, requestId: string, properties: JsonObject, timestamp: number): RelayRun => {
  const questions = Array.isArray(properties.questions) ? properties.questions : [];
  const firstQuestion = isRecord(questions[0]) && isString(questions[0].question) ? questions[0].question : '';
  return {
    ...run,
    status: 'paused_needs_user',
    resumeStatus: isRelayRunningStatus(run.status) ? run.status : (run.resumeStatus ?? 'relaying'),
    pendingQuestionId: requestId,
    pauseReason: firstQuestion.trim().slice(0, 1000) || 'A participant asked a clarification question.',
    updatedAt: timestamp,
    revision: run.revision + 1,
  };
};

export const buildResumedQuestionRun = (run: RelayRun, timestamp: number): RelayRun => {
  const resumed: RelayRun = {
    ...run,
    status: run.resumeStatus ?? 'relaying',
    updatedAt: timestamp,
    revision: run.revision + 1,
  };
  delete resumed.pendingQuestionId;
  delete resumed.pauseReason;
  return resumed;
};

export const readRelaySessionError = (properties: JsonObject): string | null => {
  const errorRecord = isRecord(properties.error) ? properties.error : null;
  const errorData = errorRecord && isRecord(errorRecord.data) ? errorRecord.data : null;
  const errorName = errorRecord && isString(errorRecord.name) ? errorRecord.name : '';
  if (errorName === 'MessageAbortedError') return null;
  return (errorData && isString(errorData.message) ? errorData.message : '') || 'Native turn failed during relay.';
};

export const enterpriseRelayError = (): NativeAgentError => new NativeAgentError(
  'Multi-model relay is unavailable in enterprise mode.',
  { status: 403, code: 'enterprise_mode' },
);

export const relayNotFoundError = (): NativeAgentError => new NativeAgentError(
  'No multi-model relay exists for this conversation.',
  { status: 404, code: 'NATIVE_RELAY_NOT_FOUND' },
);

export const relayBusyError = (): NativeAgentError => new NativeAgentError(
  'Multi-model relay is already running. Wait for it to finish or stop it before starting another.',
  { status: 409, code: 'NATIVE_RELAY_BUSY' },
);

export const buildStoppedRun = (run: RelayRun, timestamp: number): RelayRun => {
  const next: RelayRun = {
    ...run,
    status: 'stopped',
    resumeStatus: isRelayRunningStatus(run.status) ? run.status : (run.resumeStatus ?? 'relaying'),
    updatedAt: timestamp,
    endedAt: timestamp,
    revision: run.revision + 1,
  };
  delete next.awaitingMessageId;
  delete next.pendingQuestionId;
  return next;
};

export const buildFailedRun = (run: RelayRun, cause: unknown, timestamp: number): RelayRun => {
  const next: RelayRun = {
    ...run,
    status: 'failed',
    resumeStatus: isRelayRunningStatus(run.status) ? run.status : (run.resumeStatus ?? 'relaying'),
    error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 1000),
    updatedAt: timestamp,
    endedAt: timestamp,
    revision: run.revision + 1,
  };
  delete next.awaitingMessageId;
  delete next.pendingQuestionId;
  return next;
};

export interface RelayCatalogModel {
  id: string;
  aliases?: ReadonlyArray<{ id: string }> | undefined;
  efforts?: ReadonlyArray<string> | undefined;
  serviceTiers?: ReadonlyArray<string> | undefined;
  defaultEffortVariants?: ReadonlyArray<string> | undefined;
}

export type RelayCatalogPartition = {
  status: string;
  models?: ReadonlyArray<RelayCatalogModel> | undefined;
};

export interface RelayMessageReader {
  loadMessages: (id: string, directory: string, page: { limit: number; before?: string | undefined }) => Promise<{
    records: NativeMessageRecord[];
    complete: boolean;
    cursor: string | null;
    metadataComplete?: boolean | undefined;
  }>;
}

export const validateRelayModel = async (
  catalogBackend: (backend: NativeBackend) => Promise<RelayCatalogPartition | undefined>,
  model: { providerID: string; modelID: string },
  variant?: string,
): Promise<void> => {
  const backend = nativeBackendOfProviderId(model.providerID);
  if (!backend) throw invalidRequestError(`Unsupported native provider: ${model.providerID}`);
  const partition = await catalogBackend(backend);
  const models = partition?.status === 'ok' && partition.models ? partition.models : [];
  const found = models.find((entry) => (
    entry.id === model.modelID || entry.aliases?.some((alias) => alias.id === model.modelID)
  ));
  if (!found) {
    throw new NativeAgentError(
      `Model ${model.providerID}/${model.modelID} is unavailable. Choose an available native model and retry.`,
      { status: 409, code: 'NATIVE_CONVERSATION_MODEL_UNAVAILABLE' },
    );
  }
  if (variant && Array.isArray(found.efforts)) {
    const candidate: VariantCapableModel = { efforts: found.efforts };
    if (found.serviceTiers !== undefined) candidate.serviceTiers = found.serviceTiers;
    if (found.defaultEffortVariants !== undefined) candidate.defaultEffortVariants = found.defaultEffortVariants;
    if (!nativeModelSupportsVariant(candidate, variant)) {
      throw invalidRequestError(`Model ${model.modelID} does not support thinking effort "${variant}".`);
    }
  }
};

export const validateRelayParticipants = async (
  catalogBackend: (backend: NativeBackend) => Promise<RelayCatalogPartition | undefined>,
  participants: ReadonlyArray<RelayParticipant>,
): Promise<void> => {
  for (const participant of participants) {
    relayBackendOfProvider(participant.model.providerID);
    await validateRelayModel(catalogBackend, participant.model, participant.variant);
  }
};

const readAllRelayMessages = async (
  reader: RelayMessageReader,
  conversationId: string,
  directory: string,
): Promise<NativeMessageRecord[]> => {
  const pages: NativeMessageRecord[][] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  for (;;) {
    const page = await reader.loadMessages(conversationId, directory, { limit: 200, before: cursor });
    pages.unshift(page.records);
    if (page.complete || !page.cursor || seenCursors.has(page.cursor)) break;
    seenCursors.add(page.cursor);
    cursor = page.cursor;
  }
  return pages.flat();
};

export const readRelayTurnOutcome = async (
  reader: RelayMessageReader,
  conversationId: string,
  directory: string,
  awaitingMessageId: string,
  fallbackPlanText: string | undefined,
  maxRetries: number,
  retryDelayMs: number,
): Promise<TurnReplyOutcome> => {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const records = await readAllRelayMessages(reader, conversationId, directory);
    const outcome = extractTurnReply(records, awaitingMessageId, fallbackPlanText);
    if (outcome.completed && (outcome.text || outcome.error)) return outcome;
    if (attempt < maxRetries && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  const records = await readAllRelayMessages(reader, conversationId, directory);
  return extractTurnReply(records, awaitingMessageId, fallbackPlanText);
};
