import { attachmentWireName } from './attachments.js';
import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { isRecord, isString } from '../shared/object-guards.js';
import { createHubSubscription } from '../event-stream/hub-subscription.js';
import type { GlobalMessageStreamHub } from '../event-stream/global-hub.js';
import type { createSessionKnowledgeRuntime } from '../session-knowledge/runtime.js';
import type { createRoutingRuntime } from '../routing/runtime.js';
import type { ScheduledTaskProvenance, createExistingSessionTasks } from '../scheduled-tasks/existing-session.js';
import type { ScheduledTaskInput, ScheduledTaskStatus } from '../projects/contracts.js';
import type { RoutingModelRef } from '../routing/contracts.js';
import { createMessageId } from '../dispatch-results/runtime.js';
import { assertPromptResponse } from '../opencode/prompt-response.js';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { attachmentHint } from '../routing/runtime.js';
import { buildGoalIntroText, createSessionGoal } from '../session-goal/create.js';
import type { QueuedAttachment } from './attachments.js';
import { createQueuedSkills } from './skills.js';
import { scheduledPromptMetadata } from './scheduled-provenance.js';
import { resolveQueuedSlashCommand } from './slash-command.js';
import { switchesQueuedModel } from './send-config.js';
import { createEnqueueCancels, parseClientKey } from './enqueue-cancels.js';
import { createSendFailures, failureMessage } from './send-failures.js';
import { asCount, asList, asNonEmptyString, asRecord, hasReadableFields, isList, parseQueuedItemInput, parseStoredItem, toPublicItem } from './queued-item.js';
import type { listSchema, PublicQueuedItem, QueuedContextPart, QueuedItem, QueueRecord, queuedItemInputSchema, SessionQueue, textSchema } from './queued-item.js';

import { isNativeSessionId } from '../native-agents/ids.js';
import { createScheduledSends } from './scheduled-sends.js';
import { dispatchQueuedCompact, UnconfirmedCompactError } from './queued-compact.js';

const QUEUE_FILE_NAME = 'message-queue.json';
const QUEUE_FILE_VERSION = 1;

const MAX_SESSIONS = 50;
const MAX_ITEMS_PER_SESSION = 20;
const MAX_IMPORT_RECEIPTS = 4096;

const DISPATCH_QUIET_MS = 500;
const ABORT_HOLD_MS = 2_000;
const FETCH_TIMEOUT_MS = 15_000;
const MESSAGE_TAIL_LIMIT = 2;

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;

const importKeySchema = z.unknown().transform((value): string | undefined => {
  if (value === undefined) return undefined;
  if (!isString(value) || !/^[A-Za-z0-9_.:-]{1,160}$/.test(value)) throw new TypeError('Invalid queue import identity');
  return value;
});

const isLegacyImportKeyArg = (value: string) =>
  value.startsWith('host-import-') || value.includes(':') || value.includes('.');

export interface MessageQueueOptions {
  globalEventHub: Pick<GlobalMessageStreamHub, 'subscribeEvent' | 'subscribeStatus'> & Partial<Pick<GlobalMessageStreamHub, 'isConnected'>>;
  buildOpenCodeUrl: (route: string, query: string) => string | URL;
  getOpenCodeAuthHeaders: () => Record<string, string>;
  sessionKnowledgeRuntime?: Pick<ReturnType<typeof createSessionKnowledgeRuntime>, 'sync'> | null;
  broadcastGlobalUiEvent?: (event: { type: 'openchamber:message-queue.updated'; properties: { revision: number; session: MessageQueueSessionSnapshot } }) => void;
  onPromptSent?: (sessionId: string) => void;
  beforeScheduledTaskSend?: ReturnType<typeof createExistingSessionTasks>['beforeSend'];
  validateScheduledTaskTarget?: ReturnType<typeof createExistingSessionTasks>['validateTarget'];
  onScheduledTaskResult?: ReturnType<typeof createExistingSessionTasks>['result'];
  resolveAutoSelection?: ReturnType<typeof createRoutingRuntime>['resolveAutoSelection'] | null;
  persistSessionGoal?: Parameters<typeof createSessionGoal>[0]['persistSessionGoal'];
  isDeliveryHeld?: (sessionId: string) => boolean;
  deliveryHoldReady?: Promise<unknown>;
  dataDir: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  dispatchQuietMs?: number;
  abortHoldMs?: number;
  retryDelayMs?: (failures: number) => number;
  scheduledMaxAttempts?: number;
}

export interface MessageQueueSessionSnapshot {
  sessionId: string;
  directory: string;
  items: PublicQueuedItem[];
  sendingId: string | null;
}

const isScheduledItem = (item: QueuedItem): item is QueuedItem & { scheduledTask: ScheduledTaskProvenance } => Boolean(item.scheduledTask);

interface QueueModel {
  id: string | undefined;
  providerID: string | undefined;
  variant?: string;
}

type PromptFile = {
  uri: string;
  name?: string;
};

interface PromptDelivery {
  id?: string;
  delivery?: 'steer';
}

interface CommandBody {
  id?: string;
  delivery?: 'steer';
  name: string;
  text: string;
  files?: PromptFile[];
}

const hasSelectedModel = (model: QueueModel): model is QueueModel & RoutingModelRef => Boolean(model.providerID && model.id);

const isValidSessionId = (value: string | undefined): value is string => SESSION_ID_PATTERN.test(asNonEmptyString(value));

const httpError = (message: string, status: number) => Object.assign(new Error(message), { status });

const extractSessionStatus = (payload: QueueRecord) => {
  if (payload.type !== 'session.status') return null;
  const properties = asRecord(payload.properties) ?? {};
  const status = asRecord(properties.status) ?? {};
  const info = asRecord(properties.info) ?? {};
  const sessionId = asNonEmptyString(properties.sessionID);
  const type = asNonEmptyString(status.type) || asNonEmptyString(info.type);
  if (!sessionId || !type) return null;
  return { sessionId, type };
};

const extractAssistantMessageUpdate = (payload: QueueRecord) => {
  if (payload.type !== 'message.updated') return null;
  const info = asRecord(asRecord(payload.properties)?.info);
  if (!info || info.role !== 'assistant') return null;
  const sessionId = asNonEmptyString(info.sessionID);
  if (!sessionId) return null;
  return {
    sessionId,
    completed: asCount(asRecord(info.time)?.completed) !== null,
  };
};

const extractAbortedSessionId = (payload: QueueRecord) => {
  if (payload.type !== 'session.idle') return null;
  const properties = asRecord(payload.properties) ?? {};
  if (properties.aborted !== true) return null;
  return asNonEmptyString(properties.sessionID);
};

const extractDeletedSessionId = (payload: QueueRecord) => {
  if (payload.type !== 'session.deleted') return null;
  const properties = asRecord(payload.properties) ?? {};
  return asNonEmptyString(asRecord(properties.info)?.id) || asNonEmptyString(properties.sessionID) || null;
};

const extractSessionDirectoryUpdate = (payload: QueueRecord) => {
  if (payload.type !== 'session.updated') return null;
  const properties = asRecord(payload.properties) ?? {};
  const info = asRecord(properties.info) ?? {};
  const sessionId = asNonEmptyString(info.id) || asNonEmptyString(properties.sessionID);
  const directory = asNonEmptyString(info.directory);
  const projectID = asNonEmptyString(info.projectID);
  return sessionId && directory && projectID ? { sessionId, directory } : null;
};

export function createMessageQueueRuntime({
  globalEventHub,
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  sessionKnowledgeRuntime = null,
  broadcastGlobalUiEvent,
  onPromptSent,
  beforeScheduledTaskSend,
  validateScheduledTaskTarget,
  onScheduledTaskResult,
  resolveAutoSelection = null,
  persistSessionGoal = null,
  isDeliveryHeld = () => false,
  deliveryHoldReady = Promise.resolve(),
  dataDir,
  fetchImpl = fetch,
  now = Date.now,
  dispatchQuietMs = DISPATCH_QUIET_MS,
  abortHoldMs = ABORT_HOLD_MS,
  retryDelayMs,
  scheduledMaxAttempts,
}: MessageQueueOptions) {
  const filePath = path.join(dataDir, QUEUE_FILE_NAME);

  const queues = new Map<string, SessionQueue>();
  const importedItems = new Map<string, string>();
  const pendingImports = new Set<string>();
  let revision = 0;
  let loadPromise: Promise<void> | null = null;
  let writePromise = Promise.resolve();
  let stopped = false;
  const hub = createHubSubscription();
  const isOpenCodeConnected = () => globalEventHub.isConnected?.() ?? true;

  const runtimeStartedAt = now();

  const sending = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const failures = createSendFailures({ now, retryDelayMs, scheduledMaxAttempts });
  const abortedAt = new Map<string, number>();
  const directories = new Map<string, string | undefined>();
  const enqueueCancels = createEnqueueCancels();
  const scheduledSends = createScheduledSends(beforeScheduledTaskSend, Boolean(resolveAutoSelection));

  const serialize = () => ({
    version: QUEUE_FILE_VERSION,
    revision,
    importedItems: Object.fromEntries(importedItems),
    sessions: Object.fromEntries(
      Array.from(queues.entries()).map(([sessionId, queue]) => [sessionId, { directory: queue.directory, items: queue.items }]),
    ),
  });

  const readFile = async () => {
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (error) {
      if (asRecord(error)?.code === 'ENOENT') return { sessions: {}, revision: 0, imported: {} };
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      const backup = `${filePath}.corrupt-${now()}`;
      await fs.promises.rename(filePath, backup).catch(() => undefined);
      console.warn(`[message-queue] queue file was unreadable and moved to ${backup}: ${(hasReadableFields(error) ? error.message : undefined) ?? error}`);
      return { sessions: {}, revision: 0, imported: {} };
    }
    const stored = asRecord(parsed) ?? {};
    const sessions: Record<string, SessionQueue> = {};
    for (const [sessionId, value] of Object.entries(asRecord(stored.sessions) ?? {})) {
      const entry = asRecord(value);
      if (!entry || !isValidSessionId(sessionId)) continue;
      const directory = asNonEmptyString(entry.directory);
      const items = (asList(entry.items) ?? []).map((entry) => parseStoredItem(entry)).filter((item) => item !== null);
      if (!directory || items.length === 0) continue;
      sessions[sessionId] = { directory, items };
    }
    return { sessions, revision: asCount(stored.revision) ?? 0, imported: asRecord(stored.importedItems) ?? {} };
  };

  const load = () => {
    if (!loadPromise) {
      loadPromise = readFile()
        .then((stored) => {
          for (const [sessionId, entry] of Object.entries(stored.sessions)) queues.set(sessionId, entry);
          for (const [key, fingerprint] of Object.entries(stored.imported).slice(-MAX_IMPORT_RECEIPTS)) {
            if (key.startsWith('imported-') && isString(fingerprint)) importedItems.set(key, fingerprint);
          }
          revision = Math.max(revision, stored.revision, now());
        })
        .catch((error) => {
          loadPromise = null;
          throw error;
        });
    }
    return loadPromise;
  };

  const persist = () => {
    const payload = JSON.stringify(serialize());
    const write = writePromise.then(async () => {
      await fs.promises.mkdir(dataDir, { recursive: true });
      const tmpPath = `${filePath}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      await fs.promises.rename(tmpPath, filePath);
    });
    writePromise = write.catch((error) => {
      console.warn('[message-queue] failed to persist queue:', error?.message ?? error);
    });
    return write;
  };

  const sessionSnapshot = (sessionId: string): MessageQueueSessionSnapshot => {
    const queue = queues.get(sessionId);
    return {
      sessionId,
      directory: queue?.directory ?? directories.get(sessionId) ?? '',
      items: (queue?.items ?? []).map(toPublicItem),
      sendingId: sending.get(sessionId) ?? null,
    };
  };

  const snapshot = () => ({
    revision,
    acceptsImports: true as const,
    sessions: Array.from(queues.keys()).map(sessionSnapshot),
  });

  const broadcast = (sessionId: string) => {
    broadcastGlobalUiEvent?.({
      type: 'openchamber:message-queue.updated',
      properties: { revision, session: sessionSnapshot(sessionId) },
    });
  };

  const commit = (sessionId: string) => {
    revision += 1;
    persist().catch(() => undefined);
    broadcast(sessionId);
    return { revision, session: sessionSnapshot(sessionId) };
  };

  const reportScheduledResult = (item: QueuedItem, status: ScheduledTaskStatus, cause?: unknown) => {
    if (!isScheduledItem(item)) return;
    Promise.resolve().then(() => onScheduledTaskResult?.(item.scheduledTask, status, cause))
      .catch((failure) => console.warn('[message-queue] scheduled task state write failed:', failure?.message ?? failure));
  };

  const setQueueItems = (sessionId: string, directory: string | undefined, items: QueuedItem[], status: ScheduledTaskStatus = 'cancelled', cause?: unknown) => {
    for (const item of queues.get(sessionId)?.items ?? []) {
      if (item.scheduledTask && !items.some((entry) => entry.id === item.id)) reportScheduledResult(item, status, cause);
    }
    directories.set(sessionId, directory);
    if (items.length === 0) {
      queues.delete(sessionId);
      return;
    }
    if (directory === undefined) throw new Error('Message queue directory is missing');
    queues.set(sessionId, { directory, items });
  };

  const openCodeFetch = async (fetchPath: string, { directory, method = 'GET', body, query }: { directory?: string | undefined; method?: string; body?: object; query?: Record<string, string> } = {}) => {
    const base = buildOpenCodeUrl(fetchPath, '');
    const params = new URLSearchParams(query || {});
    if (directory) params.set('directory', directory);
    const search = params.toString();
    const headers: ReturnType<MessageQueueOptions['getOpenCodeAuthHeaders']> = { Accept: 'application/json', ...getOpenCodeAuthHeaders() };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) };
    if (body) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(search ? `${base}?${search}` : base, init);
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw httpError(`OpenCode ${method} ${fetchPath} failed with ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`, response.status);
    }
    if (method === 'POST') {
      await assertPromptResponse(response, 'OpenCode dispatch');
    }
    return unwrapOpenCodeResponse(await response.json().catch(() => null));
  };

  const isSessionIdle = async (sessionId: string, directory: string | undefined) => {
    const body = asRecord(await openCodeFetch('/api/session/active').catch(() => null));
    const statuses = asRecord(body && 'data' in body ? body.data : body);
    if (!statuses) return null;
    if (asRecord(statuses[sessionId])) return false;
    const page = await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/message`, {
      directory,
      query: { limit: String(MESSAGE_TAIL_LIMIT) },
    }).catch(() => null);
    const messages = asList(asRecord(page)?.data);
    if (!messages) return null;
    const last = asRecord(messages[0]);
    const lastTime = asRecord(last?.time);
    if (last?.type === 'assistant' && asCount(lastTime?.completed) === null) {
      const created = asCount(lastTime?.created);
      if (created === null || created >= runtimeStartedAt) return false;
      console.log(`[message-queue] ignoring pre-boot unfinished tail for ${sessionId}`);
    }
    return true;
  };

  const resolveSlashCommand = (text: string, directory: string | undefined) =>
    resolveQueuedSlashCommand(text, directory, openCodeFetch);

  const toPromptFile = (attachment: QueuedAttachment): PromptFile => {
    const name = attachmentWireName(attachment);
    return name ? { uri: attachment.dataUrl, name } : { uri: attachment.dataUrl };
  };

  const toContextMessages = (part: QueuedContextPart) => {
    const body = { text: part.text, resume: false };
    if (part.kind !== 'context') return [part.id ? { ...body, id: part.id } : body];
    const withMetadata = part.metadata ? { ...body, metadata: part.metadata } : body;
    return part.instructions
      ? [{ text: part.instructions, resume: false }, withMetadata]
      : [withMetadata];
  };

  const ensureSyntheticIds = async (item: QueuedItem, count: number) => {
    if (item.syntheticIds?.length === count) return;
    const firstAt = now() - count + 1;
    item.syntheticIds = Array.from({ length: count }, (_, index) => createMessageId(firstAt + index));
    try {
      await persist();
    } catch (error) {
      delete item.syntheticIds;
      throw error;
    }
  };

  const sendItem = async (sessionId: string, directory: string, item: QueuedItem, steer = false) => {
    if (item.action) return dispatchQueuedCompact({ item, sessionId, now, persist, request: (route, body) => openCodeFetch(route, body ? { directory, method: 'POST', body } : { directory }) });
    const { providerID, modelID, variant } = item.sendConfig;
    let agent = item.sendConfig.agent;
    let model: QueueModel = { id: modelID, providerID };
    if (variant) model.variant = variant;
    const promptFiles = item.attachments.map(toPromptFile);
    const synthetics = [
      ...item.context.flatMap(toContextMessages),
      ...(item.goal ? [{ text: buildGoalIntroText(item.goal.tokenBudget), resume: false }] : []),
    ];

    const routed = hasSelectedModel(model) ? await resolveAutoSelection?.({
      sessionId,
      directory,
      model,
      agent,
      requestText: `${item.text}${attachmentHint({ files: promptFiles })}`.trim(),
      checkAgent: isScheduledItem(item) ? (sent) => scheduledSends.check(sessionId, directory, item, sent) : undefined,
    }) : null;
    if (routed) {
      model = routed.model;
      agent = routed.agent ?? agent;
    }
    scheduledSends.assertNotCancelled(item);

    if (switchesQueuedModel(item.sendConfig, Boolean(routed), Boolean(item.scheduledTask))) await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/model`, {
      directory,
      method: 'POST',
      body: { model },
    });
    if (agent && (!item.sendConfig.keepSessionAgent || (routed?.agent && routed.agent !== item.sendConfig.agent))) {
      await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/agent`, {
        directory,
        method: 'POST',
        body: { agent },
      });
    }

    const command = await resolveSlashCommand(item.text, directory);
    const promptFetch = (item.deliveryId || steer)
      ? (fetchPath: string, options?: Parameters<typeof openCodeFetch>[1]) => {
          if (options?.method === 'POST' && options.body && fetchPath.endsWith('/prompt')) {
            const delivery: PromptDelivery = {};
            if (item.deliveryId) delivery.id = item.deliveryId;
            if (steer) delivery.delivery = 'steer';
            return openCodeFetch(fetchPath, { ...options, body: { ...delivery, ...options.body } });
          }
          return openCodeFetch(fetchPath, options);
        }
      : openCodeFetch;
    const skills = await createQueuedSkills({ openCodeFetch: promptFetch, persist, now }).prepare(sessionId, directory, item, Boolean(command), async () => {
      const session = asRecord(await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}`, { directory }));
      if (!session) throw new Error(`OpenCode returned no record for session ${sessionId}`);
      if (session.revert) await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/revert/commit`, { directory, method: 'POST' });
    });

    if (sessionKnowledgeRuntime) await sessionKnowledgeRuntime.sync(sessionId, directory);

    if (synthetics.length > 0) await ensureSyntheticIds(item, synthetics.length);
    if (synthetics.length > 0) await skills.commitStagedRevert();

    if (item.goal) {
      await createSessionGoal({
        persistSessionGoal,
        sessionID: sessionId,
        directory,
        objective: item.goal.objective || item.text,
        tokenBudget: item.goal.tokenBudget,
        providerID: model.providerID,
        modelID: model.id,
        onWarning: (message: string, cause: unknown) => console.warn(`[message-queue] ${message}:`, (hasReadableFields(cause) ? cause.message : undefined) || cause),
      });
    }

    for (const [index, synthetic] of synthetics.entries()) {
      if (!item.syntheticIds) throw new Error('Queued synthetic IDs are missing');
      await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/synthetic`, {
        directory,
        method: 'POST',
        body: { id: item.syntheticIds[index], ...synthetic },
      });
    }
    await skills.admitUnresolved();
    scheduledSends.assertNotCancelled(item);

    if (command) {
      const body: CommandBody = { name: command.name, text: command.arguments };
      if (item.deliveryId) body.id = item.deliveryId;
      if (steer) body.delivery = 'steer';
      if (promptFiles.length > 0) body.files = promptFiles;
      await openCodeFetch(`/api/session/${encodeURIComponent(sessionId)}/command`, {
        directory,
        method: 'POST',
        body,
      });
    } else {
      await skills.sendPrompt(item.text, promptFiles, item.agentMention, item.scheduledTask && scheduledPromptMetadata(item.scheduledTask));
    }
  };

  const clearTimer = (sessionId: string) => {
    const existing = timers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      timers.delete(sessionId);
    }
  };

  const armDispatch = (sessionId: string, delayMs = dispatchQuietMs) => {
    if (stopped || !queues.has(sessionId) || isNativeSessionId(sessionId)) return;
    clearTimer(sessionId);
    const timer = setTimeout(() => {
      timers.delete(sessionId);
      tick(sessionId).catch((error) => {
        console.warn('[message-queue] dispatch tick failed:', error?.message ?? error);
      });
    }, Math.max(0, delayMs));
    timer.unref?.();
    timers.set(sessionId, timer);
  };

  const dropFailedItem = (sessionId: string, item: QueuedItem, message: string) => {
    const after = queues.get(sessionId);
    if (after) setQueueItems(sessionId, after.directory, after.items.filter((entry) => entry.id !== item.id), 'failed', message);
    failures.clear(sessionId);
    commit(sessionId);
    armDispatch(sessionId);
  };

  const retryAfterFailure = (sessionId: string, item: QueuedItem, message: string, unconfirmed = false) => {
    const delayMs = failures.record(sessionId, item, message, unconfirmed || Boolean(item.scheduledTask));
    if (delayMs === null) return dropFailedItem(sessionId, item, message);
    reportScheduledResult(item, 'queued', message);
    broadcast(sessionId);
    armDispatch(sessionId, delayMs);
  };

  async function tick(sessionId: string) {
    if (stopped || !isOpenCodeConnected()) return;
    const queue = queues.get(sessionId);
    if (!queue || queue.items.length === 0 || sending.has(sessionId) || isDeliveryHeld(sessionId)) return;

    const abortHoldUntil = (abortedAt.get(sessionId) ?? 0) + abortHoldMs;
    if (abortHoldUntil > now()) {
      armDispatch(sessionId, abortHoldUntil - now());
      return;
    }

    const head = queue.items[0];
    if (!head) throw new Error('Message queue head is missing');
    if (pendingImports.has(head.id)) return;
    const backoffMs = failures.backoffMs(sessionId, head.id);
    if (backoffMs > 0) {
      armDispatch(sessionId, backoffMs);
      return;
    }

    const idle = await isSessionIdle(sessionId, queue.directory);
    if (idle === null) {
      if (!head.scheduledTask) return armDispatch(sessionId, failures.firstDelayMs());
      let cause = 'OpenCode did not report the session state';
      try {
        await validateScheduledTaskTarget?.(head.scheduledTask.projectId, sessionId);
      } catch (error) {
        cause = failureMessage(error);
        if (hasReadableFields(error) && (error.statusCode === 404 || error.statusCode === 409)) return dropFailedItem(sessionId, head, cause);
      }
      if (queues.get(sessionId)?.items[0]?.id === head.id) retryAfterFailure(sessionId, head, cause);
      return;
    }
    if (!idle) return;

    const current = queues.get(sessionId);
    const item = current?.items[0];
    if (!current || !item || item.id !== head.id || sending.has(sessionId)) return;

    sending.set(sessionId, item.id);
    broadcast(sessionId);
    try {
      if (isScheduledItem(item)) await scheduledSends.checkBeforeRouting(sessionId, current.directory, item);
      const compaction = await sendItem(sessionId, current.directory, item);
      const after = queues.get(sessionId);
      if (after) setQueueItems(sessionId, after.directory, after.items.filter((entry) => entry.id !== item.id), 'sent');
      enqueueCancels.delivered(sessionId, item);
      failures.clear(sessionId);
      sending.delete(sessionId);
      commit(sessionId);
      if (!item.action) {
        try { onPromptSent?.(sessionId); } catch { void 0; }
      }
      if (compaction?.admittedEarlier) armDispatch(sessionId);
      console.log(`[message-queue] dispatched queued ${item.action ?? 'message'} to ${sessionId}`);
    } catch (error) {
      sending.delete(sessionId);
      if (isScheduledItem(item) && scheduledSends.isFinal(item, error)) return dropFailedItem(sessionId, item, failureMessage(error));
      retryAfterFailure(sessionId, item, failureMessage(error), error instanceof UnconfirmedCompactError);
    } finally {
      scheduledSends.finish(item);
    }
  }

  const reconcileAll = ({ resetBackoff = false } = {}) => {
    if (stopped || !isOpenCodeConnected()) return;
    if (resetBackoff) failures.clearAll();
    for (const sessionId of queues.keys()) {
      if (resetBackoff || !timers.has(sessionId)) armDispatch(sessionId, dispatchQuietMs);
    }
  };

  const requireSessionId = (sessionId: string | undefined) => {
    if (!isValidSessionId(sessionId)) throw new TypeError('sessionId is invalid');
    return sessionId;
  };

  const enqueue = async (
    sessionIdInput: string | undefined,
    directoryInput: z.input<typeof textSchema>,
    itemInput: z.input<typeof queuedItemInputSchema>,
    clientKeyOrOptions?: string | { clientKey?: string | undefined; importKey?: z.input<typeof importKeySchema> } | undefined,
    importKeyInput?: z.input<typeof importKeySchema>,
  ) => {
    const sessionId = requireSessionId(sessionIdInput);
    if (isNativeSessionId(sessionId)) {
      throw Object.assign(new Error('Native CLI sessions do not use the server message queue'), {
        status: 409,
        code: 'NATIVE_SESSION_UNSUPPORTED',
      });
    }
    const directory = asNonEmptyString(directoryInput);
    if (!directory) throw new TypeError('directory is required');
    const parsed = parseQueuedItemInput(itemInput);
    let rawClientKey: string | undefined;
    let rawImportKey: unknown = importKeyInput;
    if (isRecord(clientKeyOrOptions)) {
      if (clientKeyOrOptions.clientKey !== undefined) {
        rawClientKey = isString(clientKeyOrOptions.clientKey) ? clientKeyOrOptions.clientKey : '';
      }
      if (rawImportKey === undefined) rawImportKey = clientKeyOrOptions.importKey;
    } else if (importKeyInput === undefined && isString(clientKeyOrOptions) && isLegacyImportKeyArg(clientKeyOrOptions)) {
      rawImportKey = clientKeyOrOptions;
    } else {
      rawClientKey = clientKeyOrOptions;
    }
    const clientKey = rawClientKey === undefined ? undefined : parseClientKey(rawClientKey);
    const importKey = importKeySchema.parse(rawImportKey);
    await load();
    const importId = importKey
      ? `imported-${createHash('sha256').update(JSON.stringify([sessionId, importKey])).digest('hex')}`
      : null;
    const fingerprint = importId ? createHash('sha256').update(JSON.stringify(parsed)).digest('hex') : null;
    const previousImport = importId ? importedItems.get(importId) : undefined;
    if (importId && previousImport) {
      if (previousImport !== fingerprint) throw httpError('queue import identity has a different payload', 409);
      await persist();
      pendingImports.delete(importId);
      broadcast(sessionId);
      armDispatch(sessionId);
      return { revision, session: sessionSnapshot(sessionId), itemId: importId };
    }
    if (importId && ((queues.get(sessionId)?.items.length ?? 0) >= MAX_ITEMS_PER_SESSION
      || (!queues.has(sessionId) && queues.size >= MAX_SESSIONS))) {
      throw httpError('message queue is full', 409);
    }
    const settledItemId = clientKey === undefined ? undefined : enqueueCancels.settledItemId(sessionId, clientKey, queues.get(sessionId)?.items ?? []);
    if (settledItemId !== undefined) return { revision, session: sessionSnapshot(sessionId), itemId: settledItemId };
    if (parsed.scheduledTask) {
      for (const queue of queues.values()) {
        const provenance = parsed.scheduledTask;
        if (queue.items.some((entry) => entry.scheduledTask?.projectId === provenance.projectId && entry.scheduledTask.taskId === provenance.taskId)) {
          throw httpError('task is already queued', 409);
        }
      }
      if ((queues.get(sessionId)?.items.length ?? 0) >= MAX_ITEMS_PER_SESSION || (!queues.has(sessionId) && queues.size >= MAX_SESSIONS)) {
        throw httpError('message queue is full', 409);
      }
    }
    const item: QueuedItem = {
      id: importId ?? `queued-${now()}-${Math.random().toString(36).slice(2, 9)}`,
      createdAt: now(),
      ...parsed,
    };
    if (clientKey) item.clientKey = clientKey;
    const existing = queues.get(sessionId);
    const items = [...(existing?.items ?? []), item].slice(-MAX_ITEMS_PER_SESSION);
    setQueueItems(sessionId, directory, items);
    directories.set(sessionId, directory);
    if (queues.size > MAX_SESSIONS) {
      const oldest = Array.from(queues.entries())
        .filter(([id]) => id !== sessionId && !sending.has(id))
        .sort((left, right) => (left[1].items[0]?.createdAt ?? 0) - (right[1].items[0]?.createdAt ?? 0))
        .slice(0, queues.size - MAX_SESSIONS);
      for (const [staleId] of oldest) {
        setQueueItems(staleId, directories.get(staleId), []);
        clearTimer(staleId);
        broadcast(staleId);
        directories.delete(staleId);
      }
    }
    if (importId && fingerprint) {
      pendingImports.add(importId);
      importedItems.set(importId, fingerprint);
      if (importedItems.size > MAX_IMPORT_RECEIPTS) {
        for (const oldId of importedItems.keys()) {
          if (pendingImports.has(oldId)) continue;
          importedItems.delete(oldId);
          break;
        }
      }
      revision += 1;
      await persist();
      pendingImports.delete(importId);
      broadcast(sessionId);
      armDispatch(sessionId);
      return { revision, session: sessionSnapshot(sessionId), itemId: item.id };
    }
    const result = commit(sessionId);
    armDispatch(sessionId);
    return { ...result, itemId: item.id };
  };

  const sendNow = async (sessionIdInput: string | undefined, itemId: string | undefined) => {
    const sessionId = requireSessionId(sessionIdInput);
    if (isNativeSessionId(sessionId)) throw httpError('native messages use their own queue', 409);
    await load();
    const queue = queues.get(sessionId);
    const item = queue?.items.find((entry) => entry.id === itemId);
    if (!queue || !item) throw httpError('queued message not found', 404);
    if (item.scheduledTask || sending.has(sessionId) || pendingImports.has(item.id)) {
      throw httpError('message is not available for immediate delivery', 409);
    }
    clearTimer(sessionId);
    sending.set(sessionId, item.id);
    broadcast(sessionId);
    try {
      if (!item.deliveryId) {
        item.deliveryId = createMessageId(now());
      }
      await persist();
      await sendItem(sessionId, queue.directory, item, true);
      const current = queues.get(sessionId);
      if (current) setQueueItems(sessionId, current.directory, current.items.filter((entry) => entry.id !== item.id), 'sent');
      enqueueCancels.delivered(sessionId, item);
      failures.clear(sessionId);
      sending.delete(sessionId);
      return commit(sessionId);
    } finally {
      if (sending.delete(sessionId)) broadcast(sessionId);
      armDispatch(sessionId);
    }
  };

  const remove = async (sessionIdInput: string | undefined, itemId: string | undefined) => {
    const sessionId = requireSessionId(sessionIdInput);
    await load();
    if (sending.get(sessionId) === itemId) throw httpError('message is being sent', 409);
    const queue = queues.get(sessionId);
    if (!queue || !queue.items.some((item) => item.id === itemId)) {
      return { revision, session: sessionSnapshot(sessionId) };
    }
    setQueueItems(sessionId, queue.directory, queue.items.filter((item) => item.id !== itemId));
    return commit(sessionId);
  };

  const cancelEnqueue = async (sessionIdInput: string | undefined, clientKey: string) => {
    const sessionId = requireSessionId(sessionIdInput);
    await load();
    const queue = queues.get(sessionId);
    const item = enqueueCancels.cancel(sessionId, parseClientKey(clientKey), queue?.items ?? [], sending.get(sessionId));
    if (!queue || !item) return { revision, session: sessionSnapshot(sessionId) };
    setQueueItems(sessionId, queue.directory, queue.items.filter((entry) => entry.id !== item.id));
    return commit(sessionId);
  };

  const take = async (sessionIdInput: string | undefined, itemId: string | undefined) => {
    const sessionId = requireSessionId(sessionIdInput);
    await load();
    if (sending.get(sessionId) === itemId) throw httpError('message is being sent', 409);
    const queue = queues.get(sessionId);
    const item = queue?.items.find((entry) => entry.id === itemId);
    if (!queue || !item) throw httpError('queued message not found', 404);
    if (item.scheduledTask || item.action) throw httpError('queued actions cannot be taken', 409);
    setQueueItems(sessionId, queue.directory, queue.items.filter((entry) => entry.id !== itemId));
    return { ...commit(sessionId), item };
  };

  const takeAll = async (sessionIdInput: string | undefined) => {
    const sessionId = requireSessionId(sessionIdInput);
    await load();
    const queue = queues.get(sessionId);
    if (!queue) return { revision, session: sessionSnapshot(sessionId), items: [] };
    const sendingId = sending.get(sessionId) ?? null;
    const items = queue.items.filter((item) => item.id !== sendingId && !item.scheduledTask && !item.action);
    if (items.length === 0) return { revision, session: sessionSnapshot(sessionId), items: [] };
    setQueueItems(sessionId, queue.directory, queue.items.filter((item) => item.id === sendingId || item.scheduledTask || item.action));
    return { ...commit(sessionId), items };
  };

  const reorder = async (sessionIdInput: string | undefined, itemIds: z.input<typeof listSchema>) => {
    const sessionId = requireSessionId(sessionIdInput);
    if (!isList(itemIds) || itemIds.some((id) => !asNonEmptyString(id))) {
      throw new TypeError('itemIds must be a list of ids');
    }
    await load();
    const queue = queues.get(sessionId);
    if (!queue) return { revision, session: sessionSnapshot(sessionId) };
    const byId = new Map(queue.items.map((item) => [item.id, item]));
    const hasQueuedId = (id: unknown): id is string => isString(id) && byId.has(id);
    if (itemIds.length !== byId.size || new Set(itemIds).size !== itemIds.length || !itemIds.every(hasQueuedId)) {
      throw new TypeError('itemIds must list every queued message exactly once');
    }
    queues.set(sessionId, { directory: queue.directory, items: itemIds.map((id) => {
      const item = byId.get(id);
      if (!item) throw new Error('Queued message is missing');
      return item;
    }) });
    return commit(sessionId);
  };

  const clear = async (sessionIdInput: string | undefined) => {
    const sessionId = requireSessionId(sessionIdInput);
    await load();
    const queue = queues.get(sessionId);
    if (!queue) return { revision, session: sessionSnapshot(sessionId) };
    const sendingId = sending.get(sessionId) ?? null;
    setQueueItems(sessionId, queue.directory, queue.items.filter((item) => item.id === sendingId));
    clearTimer(sessionId);
    return commit(sessionId);
  };

  const release = (sessionId: string) => {
    armDispatch(sessionId);
  };

  const processPayload = z.unknown().transform((value) => {
    const payload = asRecord(value);
    if (stopped || !payload) return;

    const deletedSessionId = extractDeletedSessionId(payload);
    if (deletedSessionId) {
      if (!queues.has(deletedSessionId)) return;
      setQueueItems(deletedSessionId, directories.get(deletedSessionId), []);
      clearTimer(deletedSessionId);
      failures.clear(deletedSessionId);
      commit(deletedSessionId);
      directories.delete(deletedSessionId);
      return;
    }

    const moved = extractSessionDirectoryUpdate(payload);
    if (moved) {
      const queue = queues.get(moved.sessionId);
      if (queue && queue.directory !== moved.directory) {
        setQueueItems(moved.sessionId, moved.directory, queue.items);
        commit(moved.sessionId);
      }
      return;
    }

    const status = extractSessionStatus(payload);
    if (status) {
      if (!queues.has(status.sessionId)) return;
      if (status.type === 'idle') armDispatch(status.sessionId);
      else clearTimer(status.sessionId);
      return;
    }

    const abortedSessionId = extractAbortedSessionId(payload);
    if (abortedSessionId) {
      if (queues.has(abortedSessionId)) abortedAt.set(abortedSessionId, now());
      return;
    }

    const assistant = extractAssistantMessageUpdate(payload);
    if (assistant && queues.has(assistant.sessionId)) {
      if (assistant.completed && !timers.has(assistant.sessionId)) armDispatch(assistant.sessionId);
    }
  }).parse;

  const start = () => {
    const unsubscribe = hub.attach(globalEventHub, {
      onPayload: processPayload,
      onConnect: () => reconcileAll({ resetBackoff: true }),
    });
    void load()
      .then(async () => {
        if (queues.size > 0) console.log(`[message-queue] restored queues for ${queues.size} session(s)`);
        await deliveryHoldReady;
        reconcileAll();
      })
      .catch((error) => {
        console.warn('[message-queue] failed to load queue file:', error?.message ?? error);
      });
    return unsubscribe;
  };

  const stop = () => {
    stopped = true;
    hub.stop();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };

  const cancelScheduledTask = async (projectId: string, taskId: ScheduledTaskInput['id']) => {
    await load();
    for (const [sessionId, queue] of queues) {
      const items = queue.items.filter((item) => item.scheduledTask?.projectId !== projectId || item.scheduledTask.taskId !== taskId || scheduledSends.cancelIfSending(item, sending.get(sessionId)));
      if (items.length === queue.items.length) continue;
      setQueueItems(sessionId, queue.directory, items);
      commit(sessionId);
      armDispatch(sessionId);
    }
  };

  return {
    load,
    snapshot,
    sessionSnapshot,
    enqueue,
    cancelScheduledTask,
    sendNow,
    remove,
    cancelEnqueue,
    take,
    takeAll,
    reorder,
    clear,
    release,
    processPayload,
    start,
    stop, hasLiveWork: () => sending.size > 0 || timers.size > 0 || Array.from(queues.values()).some((queue) => queue.items.length > 0),
    flush: () => writePromise,
  };
}
export type { QueueSendConfig } from './send-config.js';
export type { QueuedAttachment, PublicQueuedAttachment } from './attachments.js';
export type { QueuedGoal, QueuedContextPart, QueuedItemInput, QueuedItem, PublicQueuedItem, SessionQueue, QueueRecord } from './queued-item.js';
export { hasReadableFields, isInteger, parseQueuedItemInput } from './queued-item.js';
export { registerMessageQueueRoutes } from './routes.js';
