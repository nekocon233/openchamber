import { randomUUID } from 'node:crypto';

import { isEnterpriseMode } from '../../enterprise-mode.js';
import { isRecord, isString } from '../../shared/guards.js';
import { NativeAgentError, invalidRequestError } from '../errors.js';
import { isUnifiedNativeSessionId } from '../ids.js';
import type { NativeBackend } from '../ids.js';
import { AGY_PLAN_QUESTION_PREFIX } from '../antigravity/interaction-signals.js';
import type { NativePublishedEvent } from '../publisher.js';
import type { NativeMessageRecord, NativeSessionRecord } from '../records.js';
import type { ConversationPromptRequest } from '../conversations/runtime.js';
import { buildFailedRun, buildStoppedRun, readRelayTurnOutcome, validateRelayModel, validateRelayParticipants } from './helpers.js';
import type { RelayCatalogPartition } from './helpers.js';
import {
  buildExecuteInstructions,
  buildExecutePrompt,
  buildProposalInstructions,
  buildRelayReviewInstructions,
  buildRelayReviewPrompt,
  buildSynthesizeInstructions,
  buildSynthesizePrompt,
  parseRelayDecision,
} from './prompts.js';
import { createNativeRelayStore } from './store.js';
import type { NativeRelayStore } from './store.js';
import {
  isRelayRunningStatus,
  relayExecuteInputSchema,
  relayParticipantDisplayLabel,
  relayResumeInputSchema,
  relayStartInputSchema,
  toRelaySnapshot,
} from './types.js';
import type {
  RelayExecuteInput,
  RelayParticipant,
  RelayResumeInput,
  RelayRun,
  RelaySnapshot,
  RelayStartInput,
  RelayTurnMeta,
} from './types.js';

const SETTLE_RETRY_DELAY_MS = 150;
const MAX_SETTLE_RETRIES = 4;

export interface NativeRelayConversationAdapter {
  getSession: (id: string, directory: string) => Promise<NativeSessionRecord>;
  loadMessages: (id: string, directory: string, page: { limit: number; before?: string | undefined }) => Promise<{
    records: NativeMessageRecord[];
    complete: boolean;
    cursor: string | null;
    metadataComplete?: boolean | undefined;
  }>;
  prompt: (
    id: string,
    request: ConversationPromptRequest & { relayMeta?: RelayTurnMeta | undefined },
    signal?: AbortSignal,
  ) => Promise<void>;
  abort: (id: string) => Promise<boolean>;
  replyQuestion: (requestId: string, answers: string[][]) => Promise<void>;
  catalogBackend: (backend: NativeBackend) => Promise<RelayCatalogPartition | undefined>;
  publishSession: (id: string) => void;
}

export interface NativeRelayRuntimeOptions {
  filePath: string;
  conversations: NativeRelayConversationAdapter;
  now?: (() => number) | undefined;
  settleRetryDelayMs?: number | undefined;
}

export interface NativeRelayRuntime {
  load: () => Promise<void>;
  snapshotFor: (conversationId: string) => RelaySnapshot | undefined;
  speaksFor: (sessionId: string, turnEndedAt?: number) => boolean;
  shouldSuppressPlanExit: (conversationId: string) => boolean;
  isSuppressedQuestion: (questionId: string) => boolean;
  start: (conversationId: string, input: RelayStartInput) => Promise<RelaySnapshot>;
  synthesize: (conversationId: string, directory: string) => Promise<RelaySnapshot>;
  stop: (conversationId: string, directory: string) => Promise<RelaySnapshot | null>;
  resume: (conversationId: string, input: RelayResumeInput) => Promise<RelaySnapshot>;
  execute: (conversationId: string, input: RelayExecuteInput) => Promise<{ accepted: true; messageID: string }>;
  dismiss: (conversationId: string, directory: string) => Promise<{ dismissed: boolean }>;
  observeEvent: (conversationId: string, event: NativePublishedEvent) => void;
  interceptPlanExit: (conversationId: string, questionId: string, planText: string) => void;
  onConversationStopped: (conversationId: string) => Promise<void>;
  onConversationRemoved: (conversationId: string) => Promise<void>;
  shutdown: () => Promise<void>;
}

const enterpriseError = (): NativeAgentError => new NativeAgentError(
  'Multi-model relay is unavailable in enterprise mode.',
  { status: 403, code: 'enterprise_mode' },
);

const notFoundError = (): NativeAgentError => new NativeAgentError(
  'No multi-model relay exists for this conversation.',
  { status: 404, code: 'NATIVE_RELAY_NOT_FOUND' },
);

export const createNativeRelayRuntime = ({
  filePath,
  conversations,
  now = Date.now,
  settleRetryDelayMs = SETTLE_RETRY_DELAY_MS,
}: NativeRelayRuntimeOptions): NativeRelayRuntime => {
  const store: NativeRelayStore = createNativeRelayStore({ filePath, now });
  const locks = new Map<string, Promise<void>>();
  const promptInFlight = new Set<string>();
  const pendingIdleAfterPrompt = new Set<string>();
  const capturedPlanText = new Map<string, string>();
  const suppressedQuestionIds = new Set<string>();
  const stoppedConversations = new Set<string>();
  const cancelGenerations = new Map<string, number>();
  const activeControllers = new Map<string, AbortController>();
  const pendingPlanExits = new Map<string, Promise<void>>();
  let shuttingDown = false;

  const bumpCancelGeneration = (conversationId: string): number => {
    const next = (cancelGenerations.get(conversationId) ?? 0) + 1;
    cancelGenerations.set(conversationId, next);
    return next;
  };

  const cancelInFlightPrompt = (conversationId: string, reason: string): number => {
    const next = bumpCancelGeneration(conversationId);
    pendingIdleAfterPrompt.delete(conversationId);
    const controller = activeControllers.get(conversationId);
    if (controller) {
      activeControllers.delete(conversationId);
      controller.abort(new Error(reason));
    }
    return next;
  };

  const settlePendingPlanExits = async (conversationId: string): Promise<void> => {
    const pending = pendingPlanExits.get(conversationId);
    if (!pending) return;
    await pending;
    if (pendingPlanExits.get(conversationId) === pending) {
      pendingPlanExits.delete(conversationId);
    }
  };

  const checkPolicy = (): void => {
    if (isEnterpriseMode()) throw enterpriseError();
  };

  const assertUnified = (conversationId: string): void => {
    if (!isUnifiedNativeSessionId(conversationId)) {
      throw invalidRequestError('Multi-model relay requires a unified native conversation.');
    }
  };

  const locked = <Result>(conversationId: string, work: () => Promise<Result>): Promise<Result> => {
    const previous = locks.get(conversationId) ?? Promise.resolve();
    const run = previous.then(async () => {
      await store.load();
      return work();
    });
    const settled = run.then(() => undefined, () => undefined);
    locks.set(conversationId, settled);
    void settled.finally(() => {
      if (locks.get(conversationId) === settled) locks.delete(conversationId);
    });
    return run;
  };

  const validateModel = (model: { providerID: string; modelID: string }, variant?: string) => (
    validateRelayModel(conversations.catalogBackend, model, variant)
  );

  const validateParticipants = (participants: ReadonlyArray<RelayParticipant>) => (
    validateRelayParticipants(conversations.catalogBackend, participants)
  );

  const saveAndPublish = async (run: RelayRun): Promise<RelayRun> => {
    const saved = await store.set(run);
    conversations.publishSession(run.conversationId);
    return saved;
  };

  const failRun = (run: RelayRun, cause: unknown): Promise<RelayRun> => saveAndPublish(buildFailedRun(run, cause, now()));

  const dispatchTurn = async (
    run: RelayRun,
    options: {
      messageID: string;
      parts: ConversationPromptRequest['parts'];
      participant: RelayParticipant;
      instructions?: string | undefined;
      relayMeta?: RelayTurnMeta | undefined;
      generation: number;
    },
  ): Promise<RelayRun> => {
    if ((cancelGenerations.get(run.conversationId) ?? 0) !== options.generation) {
      throw new Error('Relay turn cancelled before dispatch');
    }
    const updated: RelayRun = {
      ...run,
      awaitingMessageId: options.messageID,
      updatedAt: now(),
      revision: run.revision + 1,
    };
    delete updated.error;
    delete updated.pauseReason;
    delete updated.pendingQuestionId;
    delete updated.endedAt;
    const saved = await saveAndPublish(updated);
    if ((cancelGenerations.get(saved.conversationId) ?? 0) !== options.generation) {
      throw new Error('Relay turn cancelled before dispatch');
    }
    stoppedConversations.delete(saved.conversationId);
    capturedPlanText.delete(saved.conversationId);
    const controller = new AbortController();
    activeControllers.set(saved.conversationId, controller);
    promptInFlight.add(saved.conversationId);
    pendingIdleAfterPrompt.delete(saved.conversationId);
    try {
      const request: ConversationPromptRequest = {
        directory: saved.directory,
        messageID: options.messageID,
        parts: options.parts,
        model: options.participant.model,
        agent: 'plan',
        relayHandoff: true,
      };
      if (options.participant.variant !== undefined) request.variant = options.participant.variant;
      if (options.instructions !== undefined) request.instructions = options.instructions;
      if (options.relayMeta !== undefined) request.relayMeta = options.relayMeta;
      await conversations.prompt(saved.conversationId, request, controller.signal);
    } catch (error) {
      if (activeControllers.get(saved.conversationId) === controller) activeControllers.delete(saved.conversationId);
      promptInFlight.delete(saved.conversationId);
      pendingIdleAfterPrompt.delete(saved.conversationId);
      const current = store.get(saved.conversationId);
      if (
        !controller.signal.aborted
        && !stoppedConversations.has(saved.conversationId)
        && current
        && current.runId === saved.runId
        && isRelayRunningStatus(current.status)
      ) {
        await failRun(current, error);
      }
      throw error;
    }
    if (activeControllers.get(saved.conversationId) === controller) activeControllers.delete(saved.conversationId);
    promptInFlight.delete(saved.conversationId);
    if (pendingIdleAfterPrompt.delete(saved.conversationId)) {
      queueMicrotask(() => { void settleTurn(saved.conversationId); });
    }
    return store.get(saved.conversationId) ?? saved;
  };

  const dispatchReviewTurn = async (
    run: RelayRun,
    previousParticipant: RelayParticipant,
    nextIndex: number,
    nextRound: number,
    generation: number,
  ): Promise<RelayRun> => {
    const nextParticipant = run.participants[nextIndex];
    if (!nextParticipant) throw invalidRequestError('Invalid relay participant index');
    const step = run.step + 1;
    const nextRun: RelayRun = {
      ...run,
      status: 'relaying',
      round: nextRound,
      step,
      activeIndex: nextIndex,
      updatedAt: now(),
    };
    const messageID = `ncv_u_${randomUUID()}`;
    const relayMeta: RelayTurnMeta = {
      runId: nextRun.runId,
      round: nextRun.round,
      step: nextRun.step,
      stage: 'relaying',
      fromLabel: relayParticipantDisplayLabel(previousParticipant),
      toLabel: relayParticipantDisplayLabel(nextParticipant),
      providerID: nextParticipant.model.providerID,
      modelID: nextParticipant.model.modelID,
    };
    return dispatchTurn(nextRun, {
      messageID,
      parts: [{ type: 'text', text: buildRelayReviewPrompt(nextRun, previousParticipant, nextParticipant) }],
      participant: nextParticipant,
      instructions: buildRelayReviewInstructions(nextRun, previousParticipant, nextParticipant),
      relayMeta,
      generation,
    });
  };

  const dispatchSynthesizeTurn = async (run: RelayRun, generation: number): Promise<RelayRun> => {
    const summarizer = run.participants[0];
    if (!summarizer) throw invalidRequestError('Relay has no primary summarizer');
    const step = run.step + 1;
    const nextRun: RelayRun = {
      ...run,
      status: 'synthesizing',
      step,
      activeIndex: 0,
      updatedAt: now(),
    };
    const messageID = `ncv_u_${randomUUID()}`;
    const relayMeta: RelayTurnMeta = {
      runId: nextRun.runId,
      round: nextRun.round,
      step: nextRun.step,
      stage: 'synthesizing',
      toLabel: relayParticipantDisplayLabel(summarizer),
      providerID: summarizer.model.providerID,
      modelID: summarizer.model.modelID,
    };
    return dispatchTurn(nextRun, {
      messageID,
      parts: [{ type: 'text', text: buildSynthesizePrompt(nextRun, summarizer) }],
      participant: summarizer,
      instructions: buildSynthesizeInstructions(nextRun, summarizer),
      relayMeta,
      generation,
    });
  };

  const settleTurn = (conversationId: string): Promise<void> => locked(conversationId, async () => {
    if (shuttingDown || stoppedConversations.has(conversationId)) return;
    const run = store.get(conversationId);
    if (!run || !run.awaitingMessageId) return;
    if (run.status === 'paused_needs_user') {
      if (run.pendingQuestionId) return;
      if (!run.resumeStatus) return;
    } else if (!isRelayRunningStatus(run.status)) {
      return;
    }

    const activeStatus = run.status === 'paused_needs_user' ? (run.resumeStatus ?? 'relaying') : run.status;
    const awaitingMessageId = run.awaitingMessageId;
    await settlePendingPlanExits(conversationId);
    let outcome;
    try {
      outcome = await readRelayTurnOutcome(
        conversations,
        conversationId,
        run.directory,
        awaitingMessageId,
        capturedPlanText.get(conversationId),
        MAX_SETTLE_RETRIES,
        settleRetryDelayMs,
      );
    } catch (error) {
      await failRun(run, error);
      return;
    }

    const latest = store.get(conversationId);
    if (!latest || latest.runId !== run.runId || latest.awaitingMessageId !== awaitingMessageId) return;
    if (latest.status !== run.status) return;

    if (outcome.error) {
      await failRun(latest, new Error(outcome.error));
      return;
    }
    if (!outcome.text) {
      await failRun(latest, new Error('The model finished without producing a response.'));
      return;
    }

    capturedPlanText.delete(conversationId);

    if (activeStatus === 'synthesizing') {
      const finished: RelayRun = {
        ...latest,
        status: 'ready_to_execute',
        finalPlan: outcome.text,
        updatedAt: now(),
        endedAt: now(),
        revision: latest.revision + 1,
      };
      delete finished.awaitingMessageId;
      delete finished.resumeStatus;
      delete finished.pauseReason;
      delete finished.pendingQuestionId;
      await saveAndPublish(finished);
      return;
    }

    const parsed = parseRelayDecision(outcome.text);
    const turnsSpoken = latest.participants.map((_, index) => (
      (latest.turnsSpoken[index] ?? 0) + (index === latest.activeIndex ? 1 : 0)
    ));

    if (parsed.decision === 'needs_user') {
      const paused: RelayRun = {
        ...latest,
        status: 'paused_needs_user',
        resumeStatus: activeStatus,
        turnsSpoken,
        consecutiveAgrees: 0,
        lastDecision: 'needs_user',
        pauseReason: parsed.needsUserReason || 'A participant requested your decision before continuing.',
        updatedAt: now(),
        revision: latest.revision + 1,
      };
      delete paused.awaitingMessageId;
      delete paused.pendingQuestionId;
      await saveAndPublish(paused);
      return;
    }

    const everyoneHasSpoken = turnsSpoken.every((count) => count >= 1);
    const nextConsecutiveAgrees = activeStatus === 'relaying' && parsed.decision === 'agree'
      ? latest.consecutiveAgrees + 1
      : 0;
    const converged = activeStatus === 'relaying'
      && everyoneHasSpoken
      && nextConsecutiveAgrees >= latest.participants.length - 1;

    const progressed: RelayRun = {
      ...latest,
      turnsSpoken,
      consecutiveAgrees: nextConsecutiveAgrees,
      updatedAt: now(),
    };
    if (parsed.decision) progressed.lastDecision = parsed.decision;
    delete progressed.awaitingMessageId;
    delete progressed.resumeStatus;

    if (converged) {
      const generation = cancelGenerations.get(conversationId) ?? 0;
      try {
        await dispatchSynthesizeTurn(progressed, generation);
      } catch (error) {
        const current = store.get(conversationId);
        if (current && current.runId === progressed.runId && isRelayRunningStatus(current.status)) {
          await failRun(current, error);
        }
      }
      return;
    }

    const previousParticipant = latest.participants[latest.activeIndex];
    if (!previousParticipant) {
      await failRun(latest, new Error('Current relay participant is missing.'));
      return;
    }
    const nextIndex = (latest.activeIndex + 1) % latest.participants.length;
    const nextRound = nextIndex === 0 ? latest.round + 1 : latest.round;
    const generation = cancelGenerations.get(conversationId) ?? 0;
    try {
      await dispatchReviewTurn(progressed, previousParticipant, nextIndex, nextRound, generation);
    } catch (error) {
      const current = store.get(conversationId);
      if (current && current.runId === progressed.runId && isRelayRunningStatus(current.status)) {
        await failRun(current, error);
      }
    }
  });

  return {
    load: () => store.load(),

    snapshotFor(conversationId) {
      const run = store.get(conversationId);
      return run ? toRelaySnapshot(run) : undefined;
    },

    speaksFor(sessionId) {
      const run = store.get(sessionId);
      if (!run) return false;
      return run.status === 'proposing' || run.status === 'relaying';
    },

    shouldSuppressPlanExit(conversationId) {
      const run = store.get(conversationId);
      return Boolean(run && (isRelayRunningStatus(run.status) || run.status === 'ready_to_execute'));
    },

    isSuppressedQuestion(questionId) {
      return suppressedQuestionIds.has(questionId);
    },

    async start(conversationId, rawInput) {
      checkPolicy();
      assertUnified(conversationId);
      const input = relayStartInputSchema.parse(rawInput);
      const generation = cancelInFlightPrompt(conversationId, 'Relay restarted');
      return locked(conversationId, async () => {
        await conversations.getSession(conversationId, input.directory);
        await validateParticipants(input.participants);
        const existing = store.get(conversationId);
        if (existing && isRelayRunningStatus(existing.status)) {
          await conversations.abort(conversationId).catch(() => false);
        }
        await settlePendingPlanExits(conversationId);
        const timestamp = now();
        const firstParticipant = input.participants[0];
        if (!firstParticipant) throw invalidRequestError('Select at least 2 native models for multi-model relay');
        const continuing = existing?.status === 'paused_needs_user' || existing?.status === 'ready_to_execute';
        const run: RelayRun = {
          version: 1,
          runId: continuing && existing ? existing.runId : randomUUID(),
          conversationId,
          directory: input.directory,
          participants: input.participants,
          status: 'proposing',
          round: continuing && existing ? existing.round + 1 : 1,
          step: continuing && existing ? existing.step + 1 : 1,
          activeIndex: 0,
          turnsSpoken: input.participants.map(() => 0),
          consecutiveAgrees: 0,
          startedAt: continuing && existing ? existing.startedAt : timestamp,
          updatedAt: timestamp,
          revision: (existing?.revision ?? 0) + 1,
        };
        if (continuing && existing?.finalPlan) run.finalPlan = existing.finalPlan;
        const proposalInstructions = buildProposalInstructions(run, firstParticipant);
        const combinedInstructions = [input.instructions, proposalInstructions].filter(Boolean).join('\n\n');
        const started = await dispatchTurn(run, {
          messageID: input.messageID,
          parts: input.parts,
          participant: firstParticipant,
          instructions: combinedInstructions,
          generation,
        });
        return toRelaySnapshot(started);
      });
    },

    async synthesize(conversationId, directory) {
      checkPolicy();
      assertUnified(conversationId);
      const generation = cancelInFlightPrompt(conversationId, 'Relay synthesizing now');
      return locked(conversationId, async () => {
        const run = store.get(conversationId);
        if (!run) throw notFoundError();
        await conversations.getSession(conversationId, directory);
        if (run.status === 'synthesizing') return toRelaySnapshot(run);
        if (isRelayRunningStatus(run.status)) {
          const stopping: RelayRun = {
            ...run,
            status: 'stopped',
            updatedAt: now(),
            revision: run.revision + 1,
          };
          delete stopping.awaitingMessageId;
          await store.set(stopping);
          await conversations.abort(conversationId).catch(() => false);
        }
        await settlePendingPlanExits(conversationId);
        const current = store.get(conversationId) ?? run;
        const primary = current.participants[0];
        if (!primary) throw invalidRequestError('Relay has no primary summarizer');
        await validateModel(primary.model, primary.variant);
        const next = await dispatchSynthesizeTurn(current, generation);
        return toRelaySnapshot(next);
      });
    },

    async stop(conversationId, directory) {
      assertUnified(conversationId);
      stoppedConversations.add(conversationId);
      cancelInFlightPrompt(conversationId, 'Relay stopped by user');
      return locked(conversationId, async () => {
        const run = store.get(conversationId);
        if (!run) return null;
        await conversations.getSession(conversationId, directory);
        if (!isRelayRunningStatus(run.status)) return toRelaySnapshot(run);
        const saved = await saveAndPublish(buildStoppedRun(run, now()));
        await conversations.abort(conversationId).catch(() => false);
        return toRelaySnapshot(saved);
      });
    },

    async resume(conversationId, rawInput) {
      checkPolicy();
      assertUnified(conversationId);
      const input = relayResumeInputSchema.parse(rawInput);
      const generation = bumpCancelGeneration(conversationId);
      return locked(conversationId, async () => {
        const run = store.get(conversationId);
        if (!run) throw notFoundError();
        await conversations.getSession(conversationId, input.directory);
        if (isRelayRunningStatus(run.status)) return toRelaySnapshot(run);
        if (run.status === 'ready_to_execute') {
          throw invalidRequestError('The final plan is already ready. Send a message to continue discussing or execute it.');
        }

        const resumeStage = run.resumeStatus ?? 'relaying';
        if (resumeStage === 'synthesizing' && input.action === 'retry') {
          const primary = run.participants[0];
          if (!primary) throw invalidRequestError('Relay has no primary summarizer');
          await validateModel(primary.model, primary.variant);
          const next = await dispatchSynthesizeTurn(run, generation);
          return toRelaySnapshot(next);
        }

        const targetIndex = input.action === 'skip'
          ? (run.activeIndex + 1) % run.participants.length
          : run.activeIndex;
        const previousIndex = (targetIndex - 1 + run.participants.length) % run.participants.length;
        const previousParticipant = run.participants[previousIndex] ?? run.participants[0];
        const targetParticipant = run.participants[targetIndex];
        if (!previousParticipant || !targetParticipant) throw invalidRequestError('Relay participant is unavailable');
        await validateModel(targetParticipant.model, targetParticipant.variant);

        const nextRound = input.action === 'skip' && targetIndex === 0 ? run.round + 1 : run.round;
        const turnsSpoken = input.action === 'skip'
          ? run.participants.map((_, index) => (
            index === run.activeIndex ? Math.max(1, run.turnsSpoken[index] ?? 0) : (run.turnsSpoken[index] ?? 0)
          ))
          : run.turnsSpoken;
        const next = await dispatchReviewTurn(
          { ...run, status: 'relaying', turnsSpoken },
          previousParticipant,
          targetIndex,
          nextRound,
          generation,
        );
        return toRelaySnapshot(next);
      });
    },

    async execute(conversationId, rawInput) {
      checkPolicy();
      assertUnified(conversationId);
      const input = relayExecuteInputSchema.parse(rawInput);
      return locked(conversationId, async () => {
        const run = store.get(conversationId);
        if (!run) throw notFoundError();
        await conversations.getSession(conversationId, input.directory);
        if (isRelayRunningStatus(run.status)) {
          throw invalidRequestError('Wait for synthesis to finish or stop the relay before executing.');
        }
        await validateModel(input.model, input.variant);
        const messageID = input.messageID ?? `ncv_u_${randomUUID()}`;
        const instructions = buildExecuteInstructions(run);
        const request: ConversationPromptRequest = {
          directory: run.directory,
          messageID,
          parts: [{ type: 'text', text: buildExecutePrompt() }],
          model: input.model,
          agent: 'build',
          relayHandoff: true,
        };
        if (input.variant !== undefined) request.variant = input.variant;
        if (instructions !== undefined) request.instructions = instructions;
        await conversations.prompt(conversationId, request);
        await store.remove(conversationId);
        conversations.publishSession(conversationId);
        return { accepted: true, messageID };
      });
    },

    async dismiss(conversationId, directory) {
      assertUnified(conversationId);
      stoppedConversations.add(conversationId);
      cancelInFlightPrompt(conversationId, 'Relay dismissed');
      return locked(conversationId, async () => {
        const run = store.get(conversationId);
        if (!run) return { dismissed: false };
        await conversations.getSession(conversationId, directory);
        if (isRelayRunningStatus(run.status)) {
          const stopped: RelayRun = {
            ...run,
            status: 'stopped',
            updatedAt: now(),
            endedAt: now(),
            revision: run.revision + 1,
          };
          delete stopped.awaitingMessageId;
          await store.set(stopped);
          await conversations.abort(conversationId).catch(() => false);
        }
        await store.remove(conversationId);
        conversations.publishSession(conversationId);
        return { dismissed: true };
      });
    },

    interceptPlanExit(conversationId, questionId, rawPlanText) {
      suppressedQuestionIds.add(questionId);
      const cleaned = rawPlanText.startsWith(AGY_PLAN_QUESTION_PREFIX)
        ? rawPlanText.slice(AGY_PLAN_QUESTION_PREFIX.length).trim()
        : rawPlanText.trim();
      if (cleaned) capturedPlanText.set(conversationId, cleaned);
      const previous = pendingPlanExits.get(conversationId) ?? Promise.resolve();
      const next = previous
        .then(() => conversations.replyQuestion(questionId, [['plan']]))
        .catch(() => undefined);
      pendingPlanExits.set(conversationId, next);
    },

    observeEvent(conversationId, event) {
      const { type, properties } = event.payload;
      if (type === 'question.replied' || type === 'question.rejected') {
        const requestId = isString(properties.requestID) ? properties.requestID : null;
        if (requestId && suppressedQuestionIds.delete(requestId)) return;
        const run = store.get(conversationId);
        if (run && run.status === 'paused_needs_user' && run.pendingQuestionId && run.pendingQuestionId === requestId) {
          void locked(conversationId, async () => {
            const current = store.get(conversationId);
            if (!current || current.pendingQuestionId !== requestId) return;
            const resumed: RelayRun = {
              ...current,
              status: current.resumeStatus ?? 'relaying',
              updatedAt: now(),
              revision: current.revision + 1,
            };
            delete resumed.pendingQuestionId;
            delete resumed.pauseReason;
            await saveAndPublish(resumed);
          }).catch(() => undefined);
        }
        return;
      }

      const run = store.get(conversationId);
      if (!run) return;

      if (type === 'question.asked') {
        const requestId = isString(properties.id) ? properties.id : null;
        if (!requestId || suppressedQuestionIds.has(requestId)) return;
        if (!isRelayRunningStatus(run.status)) return;
        const questions = Array.isArray(properties.questions) ? properties.questions : [];
        const firstQuestion = isRecord(questions[0]) && isString(questions[0].question) ? questions[0].question : '';
        void locked(conversationId, async () => {
          const current = store.get(conversationId);
          if (!current || !isRelayRunningStatus(current.status)) return;
          const paused: RelayRun = {
            ...current,
            status: 'paused_needs_user',
            resumeStatus: current.status,
            pendingQuestionId: requestId,
            pauseReason: firstQuestion.trim().slice(0, 1000) || 'A participant asked a clarification question.',
            updatedAt: now(),
            revision: current.revision + 1,
          };
          await saveAndPublish(paused);
        }).catch(() => undefined);
        return;
      }

      if (type === 'session.error') {
        if (!isRelayRunningStatus(run.status)) return;
        const errorRecord = isRecord(properties.error) ? properties.error : null;
        const errorData = errorRecord && isRecord(errorRecord.data) ? errorRecord.data : null;
        const errorName = errorRecord && isString(errorRecord.name) ? errorRecord.name : '';
        if (errorName === 'MessageAbortedError') return;
        const message = (errorData && isString(errorData.message) ? errorData.message : '') || 'Native turn failed during relay.';
        void locked(conversationId, async () => {
          const current = store.get(conversationId);
          if (!current || !isRelayRunningStatus(current.status)) return;
          await failRun(current, new Error(message));
        }).catch(() => undefined);
        return;
      }

      if (type === 'session.idle') {
        if (stoppedConversations.has(conversationId) || !isRelayRunningStatus(run.status)) return;
        if (promptInFlight.has(conversationId)) {
          pendingIdleAfterPrompt.add(conversationId);
          return;
        }
        void settleTurn(conversationId).catch(() => undefined);
      }
    },

    async onConversationStopped(conversationId) {
      const run = store.get(conversationId);
      if (!run || !isRelayRunningStatus(run.status)) return;
      stoppedConversations.add(conversationId);
      cancelInFlightPrompt(conversationId, 'Conversation stopped');
      await locked(conversationId, async () => {
        const current = store.get(conversationId);
        if (!current || !isRelayRunningStatus(current.status)) return;
        await saveAndPublish(buildStoppedRun(current, now()));
      }).catch(() => undefined);
    },

    async onConversationRemoved(conversationId) {
      stoppedConversations.add(conversationId);
      cancelInFlightPrompt(conversationId, 'Conversation removed');
      capturedPlanText.delete(conversationId);
      pendingPlanExits.delete(conversationId);
      await locked(conversationId, async () => {
        await store.remove(conversationId);
      });
    },

    async shutdown() {
      shuttingDown = true;
      for (const id of [...activeControllers.keys()]) cancelInFlightPrompt(id, 'Server shutting down');
      await Promise.allSettled([...locks.values(), ...pendingPlanExits.values()]);
      await store.drain();
    },
  };
};
