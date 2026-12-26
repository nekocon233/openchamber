import { createHash } from 'node:crypto';
import { z } from 'zod';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { createSessionActivityProbe } from '../opencode/session-activity.js';
import { sessionParentId } from '../session-lineage.js';
import { NATIVE_PROVIDER_ANTIGRAVITY } from '../native-agents/ids.js';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { genericNotificationTitle, truncateNotificationText } from './message.js';
import { createPullRequestNotifier } from './pull-request-notice.js';
import { createWorkDoneQueue, readyNoticeDefaults } from './ready-notice.js';
import { hasErrorMessage, isJsonObject, isString } from './inputs.js';
import {
  buildQuestionDeepLinkUrl,
  buildSessionDeepLinkUrl,
  buildSessionNotificationData,
  createTargetMetadataReader,
  createTurnReplies,
  resolveReplyTarget,
  workflowRunOfQuestion,
} from './session-target.js';
import type { JsonValue, NotificationPayload, StoredSessionMetadata } from './contracts.js';
import { createPushTags, isPluginTag, keepNewest, OPEN_PUSH_TAGS_LIMIT, type PushClaim, type PushTagsStore } from './push-tags.js';
import { createPluginPush } from './plugin-push.js';
import { isAntigravityErrorStep, turnErrorMessage } from './turn-error.js';
import { createTurnDecisions, isPushOnly, pushesHere, type TurnPushDependencies } from './turn-push.js';
import { createTriggerSource, type TriggerSourceDependencies } from './trigger-source.js';
import { createPushFanout, type NotificationKind, type PushOptions, type TriggerPushPayload } from './push-fanout.js';
import type { NativeNotificationSessions, createNotificationTemplateRuntime, NotificationTemplateEvent, NotificationTemplateInfo } from './template-runtime.js';
import type { createNotificationEmitterRuntime } from './emitter-runtime.js';
import type { createApnsRuntime } from './apns-runtime.js';
import type { NotificationMessageSettings } from './message.js';
import type { ExtensionNotificationDelivery } from './extension-channels.js';
import type { AutoReviewOptions } from '../auto-review/runtime.js';
import type { TurnNotificationVerdict } from '../session-work/runtime.js';
import { isSafetyHoldMessage } from '../routing/safety-rules.js';
import {
  defaultNotificationTemplates,
  notificationTexts,
  withTemplateDefaults,
} from './template-locales.js';

type TemplateRuntime = ReturnType<typeof createNotificationTemplateRuntime>;
type WindowFocusResolver = () => boolean;
type JsonField = JsonValue | undefined;

type Timer = ReturnType<typeof setTimeout>;

interface PermissionPrefixes {
  [action: string]: string | { toString(): string } | undefined;
}

interface TriggerInfo extends NotificationTemplateInfo {
  id?: JsonField;
  sessionID?: JsonField;
  sessionId?: JsonField;
  directory?: JsonField;
  parentID?: JsonField;
  providerID?: JsonField;
  role?: JsonField;
  finish?: JsonField;
  summary?: JsonField;
  error?: JsonField;
}

export interface NotificationTriggerEvent extends NotificationTemplateEvent {
  properties?: NonNullable<NotificationTemplateEvent['properties']> & {
    info?: TriggerInfo;
    sessionID?: JsonField;
    sessionId?: JsonField;
    messageID?: JsonField;
    turnOutcome?: JsonField;
    status?: { type?: JsonField } | null;
    turnStartedAt?: JsonField;
    turnEnded?: JsonField;
    turnEndedAt?: number;
    form?: { id?: JsonField; title?: JsonField; fields?: JsonField } | null;
    page?: { id?: JsonField; title?: JsonField } | null;
    formID?: JsonField;
    pageID?: JsonField;
    aborted?: JsonField;
    error?: JsonField;
    requestID?: JsonField;
    requestId?: JsonField;
    id?: JsonField;
    action?: JsonField;
    resources?: JsonField;
    message?: JsonField;
  };
}

type ChannelNotice = Pick<TriggerPushPayload, 'title' | 'body' | 'tag'> & {
  kind: NotificationKind;
  sessionId?: string | undefined;
  directory?: string | undefined;
  sessionName?: string;
};

export interface ShareAnswerNotice {
  sessionId: string;
  label: string;
  title: string;
  summary: string;
}

interface ShareAnswerBatch {
  answers: (ShareAnswerNotice & { woken: boolean })[];
  firstAt: number;
  timer: Timer | null;
}

interface SettleNotice {
  sessionId: string;
  directory?: string | undefined;
  title: string;
  body: string;
}

export interface GoalSettleNotice extends SettleNotice {
  status: 'complete' | 'budgetLimited' | 'blocked';
}

interface NotificationTriggerSettings extends NotificationMessageSettings {
  locale?: JsonField;
  notificationTemplates?: JsonField;
  notificationMode?: JsonField;
  nativeNotificationsEnabled?: JsonField;
  notifyOnSubtasks?: JsonField;
  notifyOnCompletion?: JsonField;
  suppressMobilePushWhileDesktopActive?: JsonField;
  notifyOnWorkDone?: JsonField;
  notifyOnWaitingOnYou?: JsonField;
  notifyOnError?: JsonField;
  notifyOnSubagentErrors?: JsonField;
  notifyOnQuestion?: JsonField;
  notifyOnPullRequests?: JsonField;
}

export interface NotificationTriggerDependencies extends TurnPushDependencies, TriggerSourceDependencies, Pick<TemplateRuntime,
  'buildTemplateVariables' | 'extractLastMessageText' | 'fetchLastAssistantMessageText'
  | 'resolveNotificationTemplate' | 'shouldApplyResolvedTemplateMessage'> {
  readSettingsFromDisk: () => Promise<NotificationTriggerSettings>;
  nativeSessions?: NativeNotificationSessions;
  prepareNotificationLastMessage: typeof import('./message.js').prepareNotificationLastMessage;
  emitDesktopNotification: ReturnType<typeof createNotificationEmitterRuntime>['emitDesktopNotification'];
  broadcastUiNotification: ReturnType<typeof createNotificationEmitterRuntime>['broadcastUiNotification'];
  sendPushToAllUiSessions?: (payload: TriggerPushPayload, options: PushOptions) => PromiseLike<boolean | void> | boolean | void;
  sendApnsToAllUiSessions?: ReturnType<typeof createApnsRuntime>['sendApnsToAllUiSessions'];
  clearApnsNotifications?: ReturnType<typeof createApnsRuntime>['clearApnsNotifications'] | null;
  openPushTagsStore?: PushTagsStore | null;
  isAnyInteractiveClientVisible?: (includeDesktopActivity?: boolean) => boolean;
  isAnyUiVisible?: () => boolean;
  readSessionMetadata?: ((sessionId: string, options?: { signal?: AbortSignal }) => Promise<StoredSessionMetadata | undefined>) | null;
  isInAutoReview?: (sessionId: string, turnEndedAt: number) => boolean;
  deliverToExtensionChannels?: ((delivery: ExtensionNotificationDelivery) => PromiseLike<void> | void) | null;
  getIsWindowFocused?: WindowFocusResolver | null;
}

const jsonField = (value: JsonField | StoredSessionMetadata, key: string): JsonField => isJsonObject(value) ? value[key] : undefined;
const isJsonArray = (value: JsonField): value is JsonValue[] => Array.isArray(value);
const errorMessage = (cause: unknown) => hasErrorMessage(cause) ? cause.message : undefined;
const isTriggerEvent = (event: NotificationTriggerEvent | null | undefined): event is NotificationTriggerEvent =>
  event !== null && typeof event === 'object';
const localeOf = (value: JsonField) => {
  if (jsonField(value, 'trim') != null) throw new TypeError('value?.trim is not a function');
  return isString(value) ? value : undefined;
};
const templateOf = (entry: JsonField) => {
  const title = jsonField(entry, 'title');
  const message = jsonField(entry, 'message');
  if (jsonField(title, 'trim') != null || jsonField(message, 'trim') != null) throw new TypeError('candidate?.trim is not a function');
  return { title: isString(title) ? title : '', message: isString(message) ? message : '' };
};

const notificationKey = (spaceId: string | null, id: string) => spaceId
  ? `space.${createHash('sha256').update(JSON.stringify([spaceId, id])).digest('base64url')}`
  : id;

const LOCATION_SCOPED_FORM_SESSION_ID = 'global';

const SHARE_ANSWER_QUIET_MS = 2_000;
const SHARE_ANSWER_MAX_WAIT_MS = 10_000;

const sessionSummarySchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  directory: z.string().optional(),
  location: z.object({ directory: z.string().optional() }).optional(),
});

export const createNotificationTriggerRuntime = (deps: NotificationTriggerDependencies) => {
  const {
    readSettingsFromDisk,
    prepareNotificationLastMessage,
    buildTemplateVariables,
    extractLastMessageText,
    fetchLastAssistantMessageText,
    resolveNotificationTemplate,
    shouldApplyResolvedTemplateMessage,
    emitDesktopNotification,
    broadcastUiNotification,
    sendPushToAllUiSessions,
    sendApnsToAllUiSessions,
    clearApnsNotifications = null,
    openPushTagsStore = null,
    isAnyInteractiveClientVisible,
    isAnyUiVisible = () => false,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    readSessionMetadata = null,
    nativeSessions,
    getSpacesHost = () => null, gateTurnPush = null, subscribeRemoteTurnEnds = null,
    isInAutoReview = () => false,
    deliverToExtensionChannels = null,
  } = deps;
  const { hostSource, sourceFor } = createTriggerSource(deps);
  const hostActivityProbe = createSessionActivityProbe({ ...hostSource, timeoutMs: 2000 });

  const isPausedForSubagents = async (sessionId: string, spaceId: string | null) => {
    if (!spaceId && nativeSessions?.isNativeSessionId(sessionId)) return false;
    const activityProbe = spaceId ? createSessionActivityProbe({ ...sourceFor(spaceId), timeoutMs: 2000 }) : hostActivityProbe;
    const backgroundJobs = await activityProbe.fetchRunningBackgroundJobs(sessionId);
    if (backgroundJobs?.some((job) => job.kind !== 'shell')) return true;
    const statuses = await activityProbe.fetchActiveSessionStatuses();
    if (!statuses) return false;
    return (await activityProbe.hasWorkingChildren(sessionId, statuses)) === true;
  };

  const pushTags = createPushTags(openPushTagsStore, clearApnsNotifications);
  const {
    claimTag: claimPushTag, release: releaseClaim, clearTag: clearPushTag, clearPendingBadge: clearPendingPushBadge, isCurrent: isClaimCurrent,
  } = pushTags;
  const sessionClearRevisions = new Map<string, number>();
  let clearRevision = 0;
  const wasHandled = (sessionKey: string, revision: number) => (sessionClearRevisions.get(sessionKey) ?? 0) > revision;
  const turnDecisions = createTurnDecisions(gateTurnPush, subscribeRemoteTurnEnds, (payload, spaceId) => { void maybeSendPushForTrigger(payload, { spaceId }); });
  const pendingWorkDone = createWorkDoneQueue();
  let connectionGeneration = 0;

  let shareAnswerBatch: ShareAnswerBatch | null = null;

  const dropPendingShareAnswers = (sessionId: string, turnStart: boolean) => {
    const batch = shareAnswerBatch;
    if (!batch) return;
    batch.answers = batch.answers.filter((answer) => {
      if (answer.sessionId !== sessionId) return true;
      if (turnStart && !answer.woken) {
        answer.woken = true;
        return true;
      }
      return false;
    });
    if (batch.answers.length > 0) return;
    if (batch.timer !== null) clearTimeout(batch.timer);
    shareAnswerBatch = null;
  };

  const clearSessionPushNotifications = async (
    sessionId: string,
    { turnStart = false, viewed = false, spaceId }: { turnStart?: boolean; viewed?: boolean; spaceId?: string | null } = {},
  ) => {
    if (!sessionId) return;
    const effectiveSpaceId = spaceId !== undefined ? spaceId : (getSpacesHost()?.index?.claimedBy(sessionId) ?? null);
    const sessionKey = notificationKey(effectiveSpaceId, sessionId);
    sessionClearRevisions.delete(sessionKey);
    sessionClearRevisions.set(sessionKey, ++clearRevision);
    keepNewest(sessionClearRevisions, OPEN_PUSH_TAGS_LIMIT);
    dropPendingShareAnswers(sessionId, turnStart);
    pendingWorkDone.cancel(sessionId);
    await pushTags.restored;
    const tags = [];
    for (const [tag, open] of pushTags.open) {
      if (open.sessionId !== sessionId || (turnStart && isPluginTag(tag))) continue;
      if ((open.spaceId ?? null) !== effectiveSpaceId) continue;
      if (turnStart && open.skipTurnStart) {
        open.skipTurnStart = false;
        pushTags.persist();
        continue;
      }
      tags.push(tag);
    }
    pushTags.clear(tags);
    if (viewed) await clearDescendantPushNotifications(sessionId, spaceId);
  };

  const fanoutPush = createPushFanout({ pushTags, isAnyInteractiveClientVisible, readSettings: readSettingsFromDisk, sendPushToAllUiSessions, sendApnsToAllUiSessions });
  const phoneBodyOf = (prefix: PermissionPrefixes[string], text: string) => {
    const detail = truncateNotificationText((text ?? '').trim());
    if (!detail) return '';
    return prefix ? `${prefix}: ${detail}` : detail;
  };

  const PERMISSION_PREFIX_BY_ACTION: PermissionPrefixes = {
    bash: 'Wants to run',
    edit: 'Wants to edit',
    read: 'Wants to read',
  };

  const showInOpenClients = (payload: NotificationPayload) => {
    if (payload.requireHidden && isAnyUiVisible()) return;
    const desktopNotificationDelivered = emitDesktopNotification(payload);
    broadcastUiNotification(payload, { desktopNotificationDelivered });
  };

  const sendToChannels = ({ kind, title, body, tag, sessionId, directory, sessionName }: ChannelNotice, settings: NotificationTriggerSettings) => {
    if (!deliverToExtensionChannels) return;
    const enterprise = isEnterpriseMode();
    const notification = {
      kind,
      title: enterprise ? genericNotificationTitle(kind) : title,
      body: enterprise ? '' : body,
      tag,
      at: Date.now(),
      sessionId: sessionId || null,
      sessionName: enterprise ? null : (sessionName?.trim() || null),
      directory: enterprise ? null : (directory || null),
      url: sessionId ? buildSessionDeepLinkUrl(sessionId, { directory: enterprise ? null : directory }) : null,
    };
    Promise.resolve(deliverToExtensionChannels({ notification, requireHidden: settings?.notificationMode !== 'always' })).catch((error) => {
      console.warn('[Notification] extension channel delivery failed:', errorMessage(error) ?? error);
    });
  };

  let getIsWindowFocused = deps.getIsWindowFocused ?? null;

  const setGetIsWindowFocused = (cb: WindowFocusResolver | null | undefined) => {
    getIsWindowFocused = cb ?? null;
  };

  const PUSH_READY_COOLDOWN_MS = 5000;
  const PUSH_QUESTION_DEBOUNCE_MS = 500;
  const PUSH_PERMISSION_DEBOUNCE_MS = 500;
  const pushQuestionDebounceTimers = new Map<string, { timer: Timer; cause: JsonValue }>();
  const pushPermissionDebounceTimers = new Map<string, { timer: Timer; requestKey: string | null }>();
  const notifiedPermissionRequests = new Set<string>();
  const lastReadyNotificationAt = new Map<string, number>();
  const lastErrorNotificationAt = new Map<string, number>();

  const sessionParentIdCache = new Map<string, { parentID: string | null; at: number }>();
  const SESSION_PARENT_CACHE_TTL_MS = 60 * 1000;

  const getSessionParentCacheKey = (sessionId: string, directory: string | undefined, spaceId: string | null) => `${spaceId || ''}\0${directory || ''}\0${sessionId}`;

  const getCachedSessionParentId = (sessionId: string, directory: string | undefined, spaceId: string | null) => {
    const cacheKey = getSessionParentCacheKey(sessionId, directory, spaceId);
    const entry = sessionParentIdCache.get(cacheKey);
    if (!entry) return undefined;
    if (Date.now() - entry.at > SESSION_PARENT_CACHE_TTL_MS) {
      sessionParentIdCache.delete(cacheKey);
      return undefined;
    }
    return entry.parentID;
  };

  const setCachedSessionParentId = (sessionId: string, directory: string | undefined, spaceId: string | null, parentID: string | null) => {
    sessionParentIdCache.set(getSessionParentCacheKey(sessionId, directory, spaceId), { parentID: parentID ?? null, at: Date.now() });
  };

  const getParentIdFromPayload = (payload: NotificationTriggerEvent) => {
    if (!isTriggerEvent(payload)) return undefined;
    if (payload.type !== 'session.created' && payload.type !== 'session.updated') return undefined;
    const parentID = payload.properties?.info?.parentID;
    if (isString(parentID) && parentID.length > 0) return parentID;
    return payload.type === 'session.created' ? null : undefined;
  };

  const ASSISTANT_STEP_CACHE_LIMIT = 500;
  const assistantStepMeta = new Map<string, { agent: string; modelID: string }>();
  const turnReplies = createTurnReplies(ASSISTANT_STEP_CACHE_LIMIT, (event, options) => maybeSendPushForTrigger(event, options));
  const rememberAssistantStep = (info: TriggerInfo | undefined, spaceId: string | null, sessionKey: string) => {
    if (info?.role !== 'assistant' || !isString(info.id) || !info.id) return;
    const completed = info.providerID !== NATIVE_PROVIDER_ANTIGRAVITY && info.finish === 'stop' && !info.error && !info.summary;
    turnReplies.remember(sessionKey, info.id, completed);
    const agent = String(info.agent ?? info.mode ?? '');
    const modelID = String(info.modelID ?? '');
    if (!agent && !modelID) return;
    const messageKey = notificationKey(spaceId, info.id);
    assistantStepMeta.delete(messageKey);
    assistantStepMeta.set(messageKey, { agent, modelID });
    keepNewest(assistantStepMeta, ASSISTANT_STEP_CACHE_LIMIT);
  };
  const withRememberedStep = (info: TriggerInfo | undefined, spaceId: string | null) => {
    const remembered = info ? assistantStepMeta.get(notificationKey(spaceId, String(info.id ?? ''))) : undefined;
    if (!remembered || !info) return info;
    const merged = { ...info };
    if (!merged.agent && !merged.mode) {
      merged.agent = remembered.agent;
      merged.mode = remembered.agent;
    }
    if (!merged.modelID) merged.modelID = remembered.modelID;
    return merged;
  };

  const maybeCacheSessionParentFromPayload = (payload: NotificationTriggerEvent, directory: string | undefined, spaceId: string | null) => {
    const sessionId = extractSessionIdFromPayload(payload);
    if (!sessionId) return;
    const parentID = getParentIdFromPayload(payload);
    if (parentID === undefined) return;
    setCachedSessionParentId(sessionId, directory, spaceId, parentID);
  };

  const fetchSessionRecord = async (sessionId: string, directory: string | undefined, spaceId: string | null, signal = AbortSignal.timeout(2000)) => {
    try {
      if (!spaceId && nativeSessions?.isNativeSessionId(sessionId)) {
        if (!directory) return null;
        const session = await nativeSessions.getSession(sessionId, directory);
        return isJsonObject(session) ? session : null;
      }
      const source = sourceFor(spaceId);
      const base = source.buildOpenCodeUrl(`/api/session/${encodeURIComponent(sessionId)}`, '');
      const url = directory && !spaceId ? `${base}?directory=${encodeURIComponent(directory)}` : base;
      const response = await source.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...source.getOpenCodeAuthHeaders(),
        },
        signal,
      });
      if (!response.ok) return null;
      const session: JsonField = unwrapOpenCodeResponse(await response.json().catch(() => null));
      return isJsonObject(session) ? session : null;
    } catch {
      return null;
    }
  };

  const clearDescendantPushNotifications = async (sessionId: string, explicitSpaceId?: string | null) => {
    const spaceIndex = getSpacesHost()?.index;
    const spaceId = explicitSpaceId !== undefined ? explicitSpaceId : (spaceIndex?.claimedBy(sessionId) ?? null);
    const claims = new Map<JsonValue, PushClaim>();
    for (const [tag, claim] of pushTags.open) {
      if (claim.sessionId !== sessionId && (claim.nid || claim.nativeNid)
        && (claim.spaceId ?? spaceIndex?.claimedBy(claim.sessionId) ?? null) === spaceId) {
        claims.set(tag, { ...claim });
      }
    }
    if (claims.size === 0) return;

    const signal = AbortSignal.timeout(2000);
    const parents = new Map<string, Promise<string | null>>();
    const isDescendant = async (id: string) => {
      const seen = new Set<string>();
      let current: string | null = id;
      while (current && !seen.has(current) && !signal.aborted) {
        if (current === sessionId) return true;
        seen.add(current);
        let pendingParent = parents.get(current);
        if (!pendingParent) {
          const childId: string = current;
          pendingParent = fetchSessionRecord(childId, undefined, spaceId, signal)
            .then((child) => child && child.id === childId ? sessionParentId(child) : null);
          parents.set(current, pendingParent);
        }
        current = await pendingParent;
      }
      return false;
    };
    const candidates = [...new Set([...claims.values()].map(({ sessionId: id }) => id))];
    const descendants = new Set<string>();
    for (let offset = 0; offset < candidates.length && !signal.aborted; offset += 8) {
      await Promise.all(candidates.slice(offset, offset + 8).map(async (id) => {
        if (await isDescendant(id)) descendants.add(id);
      }));
    }
    pushTags.clear([...claims].filter(([, claim]) => descendants.has(claim.sessionId)).map(([tag]) => tag), claims);
  };

  const fetchSessionParentId = async (sessionId: string, directory: string | undefined, spaceId: string | null = null) => {
    if (!sessionId) return undefined;

    const cached = getCachedSessionParentId(sessionId, directory, spaceId);
    if (cached !== undefined) return cached;

    const session = await fetchSessionRecord(sessionId, directory, spaceId);
    if (!session) return undefined;
    const parentID = sessionParentId(session);
    setCachedSessionParentId(sessionId, directory, spaceId, parentID);
    return parentID;
  };

  const readFormAsk = (payload: NotificationTriggerEvent) => {
    const form = payload.properties?.form;
    const header = isString(form?.title) ? form.title.trim() : '';
    const firstField = isJsonArray(form?.fields) ? form.fields[0] : null;
    const title = jsonField(firstField, 'title');
    const description = jsonField(firstField, 'description');
    const fieldTitle = isString(title) ? title.trim() : '';
    const fieldDescription = isString(description) ? description.trim() : '';
    const id = form?.id || null;
    return { id, header, questionText: fieldDescription || fieldTitle };
  };

  const readPageAsk = (payload: NotificationTriggerEvent) => {
    const { id, title } = payload.properties?.page ?? {};
    return {
      id: id || null,
      header: '',
      questionText: String(title ?? '').trim(),
    };
  };

  const extractSessionIdFromPayload = (payload: NotificationTriggerEvent) => {
    if (!isTriggerEvent(payload)) return null;
    const props = payload.properties;
    const info = props?.info;
    const sessionId =
      info?.sessionID ??
      info?.sessionId ??
      props?.sessionID ??
      props?.sessionId ??
      props?.session ??
      null;
    return isString(sessionId) && sessionId.length > 0 ? sessionId : null;
  };

  const extractDirectoryFromPayload = (payload: NotificationTriggerEvent) => {
    if (!isTriggerEvent(payload)) return undefined;
    const props = payload.properties;
    const directory = props?.directory ?? props?.info?.directory;
    if (!isString(directory)) return undefined;
    const trimmed = directory.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };

  const readTargetMetadata = createTargetMetadataReader(readSessionMetadata, fetchSessionRecord);
  const hasActiveSessionGoal = async (sessionId: string, directory: string | undefined, spaceId: string | null) => {
    if (!sessionId) return false;
    const isNative = !spaceId && nativeSessions?.isNativeSessionId(sessionId) === true;
    if (!spaceId && !isNative && !readSessionMetadata) return false;
    try {
      const metadata = spaceId || isNative
        ? (await fetchSessionRecord(sessionId, directory, spaceId))?.metadata
        : await readSessionMetadata?.(sessionId);
      const goal = jsonField(jsonField(metadata, 'openchamber'), 'goal');
      return isJsonObject(goal) && goal.status === 'active';
    } catch {
      return false;
    }
  };

  const maybeSendPushForTrigger = async (
    payload: NotificationTriggerEvent | null | undefined,
    options: string | {
      spaceId?: string | null | undefined;
      directory?: string | null | undefined;
      verdict?: Promise<TurnNotificationVerdict | null> | undefined;
      workDoneElapsed?: boolean;
      generation?: number;
      clearRevision?: number;
    } = {},
  ) => {
    if (!isTriggerEvent(payload)) return;
    const revision = isString(options) ? clearRevision : (options.clearRevision ?? clearRevision);
    const spaceId = isString(options) ? null : (options.spaceId ?? null);
    const verdict = isString(options) ? undefined : options.verdict;
    const workDoneElapsed = isString(options) ? false : (options.workDoneElapsed ?? false);
    const generation = isString(options) ? connectionGeneration : (options.generation ?? connectionGeneration);
    const hint = (isString(options) ? options : options.directory)?.trim();
    const notificationDirectory = hint && hint !== 'global' ? hint : extractDirectoryFromPayload(payload);
    const origin = sourceFor(spaceId);
    const source = !spaceId && notificationDirectory ? { ...origin, directory: notificationDirectory } : origin;
    maybeCacheSessionParentFromPayload(payload, notificationDirectory, spaceId);
    const sessionId = extractSessionIdFromPayload(payload);
    const sessionKey = sessionId ? notificationKey(spaceId, sessionId) : '';

    if (payload.type === 'session.status' && sessionId && payload.properties?.status?.type === 'busy') {
      if (!Number.isFinite(payload.properties.turnStartedAt) && (spaceId || !nativeSessions?.isNativeSessionId(sessionId))) return;
      turnReplies.forget(sessionKey);
      await clearSessionPushNotifications(sessionId, { turnStart: true, spaceId });
      return;
    }

    const settledAskId = payload.type === 'form.settled' ? payload.properties?.formID
      : payload.type === 'openchamber:page-settled' ? payload.properties?.pageID
        : undefined;
    if (settledAskId !== undefined && sessionId) {
      const cause = settledAskId || null;
      const pending = pushQuestionDebounceTimers.get(sessionKey);
      if (pending && (cause === null || pending.cause === null || pending.cause === cause)) {
        clearTimeout(pending.timer);
        pushQuestionDebounceTimers.delete(sessionKey);
      }
      await clearPushTag(`question-${sessionId}`, cause);
      return;
    }

    if (payload.type === 'session.idle' && payload.properties?.aborted === true) {
      if (sessionId) turnReplies.forget(sessionKey);
      return;
    }

    if ((payload.type === 'session.idle' || payload.type === 'session.error') && sessionId) {
      const turnEndedAt = Date.now();
      const replyId = turnReplies.take(sessionKey);
      if (payload.type === 'session.idle' && !isPushOnly(payload) && await isPausedForSubagents(sessionId, spaceId)) {
        return;
      }
      const errorText = turnErrorMessage(payload.properties?.error);
      const info: TriggerInfo = {
        id: turnDecisions.start(payload, sessionId, spaceId, turnEndedAt, () => replyId),
        sessionID: sessionId,
        role: 'assistant',
        finish: payload.type === 'session.error' ? 'error' : 'stop',
      };
      if (errorText) info.parts = [{ type: 'text', text: errorText }];
      await maybeSendPushForTrigger({
        ...payload,
        type: 'message.updated',
        properties: {
          ...payload.properties,
          turnEnded: true,
          turnEndedAt,
          info,
        },
      }, { spaceId, directory: notificationDirectory, verdict, generation, clearRevision: revision });
      return;
    }

    if (payload.type === 'message.updated') {
      if (isAntigravityErrorStep(payload, sessionId)) {
        if (!turnReplies.peek(sessionKey)) rememberAssistantStep(payload.properties?.info, spaceId, sessionKey);
        return;
      }
      if (payload.properties?.turnEnded !== true) rememberAssistantStep(payload.properties?.info, spaceId, sessionKey);
      const info = withRememberedStep(payload.properties?.info, spaceId);
      if (info?.role === 'assistant' && info?.finish === 'stop' && sessionId && payload.properties?.turnEnded === true) {
        payload = { ...payload, properties: { ...payload.properties, info } };
        const settings = await readSettingsFromDisk();

        if (settings.notifyOnSubtasks === false) {
          const parentIDFromPayload = getParentIdFromPayload(payload);
          const parentID = parentIDFromPayload
            ? parentIDFromPayload
            : await fetchSessionParentId(sessionId, notificationDirectory, spaceId);

          if (parentID || (spaceId && parentID === undefined)) {
            return;
          }
        }

        if (await hasActiveSessionGoal(sessionId, notificationDirectory, spaceId)) {
          return;
        }

        if (!spaceId && isInAutoReview(sessionId, payload.properties?.turnEndedAt ?? Date.now())) {
          return;
        }

        const classified = verdict ? await verdict : null;
        if (verdict && generation !== connectionGeneration) return;
        const endedAt = payload.properties?.turnEndedAt ?? Date.now();
        const activeVerdict = classified?.isCurrent() && info.id === classified.messageId ? classified : null;
        let event: 'completion' | 'workDone' | 'waitingOnYou' = 'completion';
        if (activeVerdict?.kind === 'waitingOnYou' && settings.notifyOnWaitingOnYou === true) event = 'waitingOnYou';
        if (activeVerdict?.kind === 'workDone' && settings.notifyOnWorkDone === true) event = 'workDone';
        if (workDoneElapsed && event !== 'workDone') return;
        if (event === 'completion' && settings.notifyOnCompletion === false) return;
        if (wasHandled(sessionKey, revision)) return;

        if (event === 'workDone' && !workDoneElapsed) {
          pendingWorkDone.schedule(sessionId, endedAt, () => {
            void maybeSendPushForTrigger(payload, { spaceId, directory: notificationDirectory, verdict, workDoneElapsed: true, generation, clearRevision: revision })
              .catch((error) => console.warn('[Notification] Work completion delivery failed:', errorMessage(error) ?? error));
          });
          return;
        }

        if (settings.notificationMode !== 'always' && getIsWindowFocused?.()) {
          return;
        }

        const now = Date.now();
        const lastAt = lastReadyNotificationAt.get(sessionKey) ?? 0;
        if (!isPushOnly(payload) && event === 'completion' && now - lastAt < PUSH_READY_COOLDOWN_MS) {
          return;
        }
        if (!isPushOnly(payload)) lastReadyNotificationAt.set(sessionKey, now);
        const readyTag = `ready-${sessionId}`;
        const claim = pushesHere(spaceId, payload) ? await claimPushTag(readyTag, { sessionId, spaceId }) : undefined;
        if (wasHandled(sessionKey, revision)) {
          if (claim) releaseClaim(readyTag, claim);
          return;
        }

        const initial = readyNoticeDefaults(localeOf(settings.locale), event, info);
        const { defaults, scenarioTitle } = initial;
        let { title, body } = initial;
        let sessionName = '';
        let reply = '';

        try {
          const templates = settings.notificationTemplates;
          const isSubtask = await fetchSessionParentId(sessionId, notificationDirectory, spaceId);
          const usesSubtaskTemplate = event === 'completion' && Boolean(isSubtask) && settings.notifyOnSubtasks !== false;
          const completion = jsonField(templates, 'completion');
          const completionTemplate = withTemplateDefaults(
            templateOf(usesSubtaskTemplate ? (jsonField(templates, 'subtask') ?? completion) : jsonField(templates, event)),
            usesSubtaskTemplate ? defaults.subtask : defaults[event],
          );

          const variables = await buildTemplateVariables(payload, sessionId, source, completionTemplate);
          sessionName = isString(variables.session_name) ? variables.session_name : sessionName;

          let lastMessage = extractLastMessageText(payload);
          if (!lastMessage) {
            lastMessage = await fetchLastAssistantMessageText(sessionId, info?.id, undefined, source);
          }

          variables.last_message = await prepareNotificationLastMessage({
            message: lastMessage,
            settings,
          });
          reply = variables.last_message;

          const resolvedTitle = resolveNotificationTemplate(completionTemplate.title, variables);
          const resolvedBody = resolveNotificationTemplate(completionTemplate.message, variables);
          if (resolvedTitle) title = resolvedTitle;
          if (shouldApplyResolvedTemplateMessage(completionTemplate.message, resolvedBody, variables)) body = resolvedBody;
        } catch (error) {
          console.warn('[Notification] Template resolution failed, using defaults:', errorMessage(error) || error);
        }

        const replyTarget = await resolveReplyTarget(info, () => readTargetMetadata(sessionId, notificationDirectory, spaceId));
        if ((verdict && generation !== connectionGeneration) || (event !== 'completion' && !activeVerdict?.isCurrent())) {
          if (claim) releaseClaim(readyTag, claim);
          return;
        }
        if (claim && !isClaimCurrent(readyTag, claim)) return;

        if (settings.nativeNotificationsEnabled && !isPushOnly(payload)) {
          const notificationPayload = {
            title,
            body,
            tag: readyTag,
            kind: 'ready',
            sessionId,
            messageId: replyTarget,
            directory: notificationDirectory,
            requireHidden: settings.notificationMode !== 'always',
          };
          showInOpenClients(notificationPayload);
        }

        await turnDecisions.push(payload, sessionId, spaceId, (deadlineAt) => fanoutPush(
          {
            title,
            body,
            phoneBody: event === 'completion' ? phoneBodyOf('', reply) : phoneBodyOf('', body ? `${title}: ${body}` : title),
            scenarioTitle,
            claim,
            tag: readyTag,
            data: buildSessionNotificationData(sessionId, sessionName, 'ready', isEnterpriseMode() ? null : notificationDirectory, spaceId, replyTarget),
          },
          { requireNoSse: true, deadlineAt },
        ));
        if (!isPushOnly(payload)) sendToChannels({ kind: 'ready', title, body, tag: readyTag, sessionId, directory: notificationDirectory, sessionName }, settings);
      }

      if (info?.role === 'assistant' && info?.finish === 'error' && sessionId && payload.properties?.turnEnded === true) {
        if (jsonField(info.error, 'type') === 'aborted') return;

        const settings = await readSettingsFromDisk();
        if (settings.notifyOnError === false) return;
        if (settings.notifyOnSubagentErrors !== true && await fetchSessionParentId(sessionId, notificationDirectory, spaceId)) return;

        const now = Date.now();
        const lastAt = lastErrorNotificationAt.get(sessionKey) ?? 0;
        if (!isPushOnly(payload) && now - lastAt < PUSH_READY_COOLDOWN_MS) return;
        if (!isPushOnly(payload)) lastErrorNotificationAt.set(sessionKey, now);

        if (settings.notificationMode !== 'always' && getIsWindowFocused?.()) {
          return;
        }

        const errorTag = `error-${sessionId}`;
        const claim = pushesHere(spaceId, payload) ? await claimPushTag(errorTag, { sessionId, spaceId }) : undefined;
        if (wasHandled(sessionKey, revision)) {
          if (claim) releaseClaim(errorTag, claim);
          return;
        }

        const texts = notificationTexts(localeOf(settings.locale));
        let title = texts.errorTitle;
        let body = texts.errorBody;
        let sessionName = '';
        let errorText = '';

        try {
          const errorTemplate = withTemplateDefaults(
            templateOf(jsonField(settings.notificationTemplates, 'error')),
            defaultNotificationTemplates(localeOf(settings.locale)).error,
          );
          const variables = await buildTemplateVariables(payload, sessionId, source, errorTemplate);
          sessionName = isString(variables.session_name) ? variables.session_name : sessionName;
          const nativeFailure = payload.properties?.turnEnded === true && nativeSessions?.isNativeSessionId(sessionId);
          const lastMessage = extractLastMessageText(payload)
            || (nativeFailure ? '' : await fetchLastAssistantMessageText(sessionId, info?.id, undefined, source));

          variables.last_message = await prepareNotificationLastMessage({
            message: lastMessage,
            settings,
          });
          errorText = variables.last_message;

          const resolvedTitle = resolveNotificationTemplate(errorTemplate.title, variables);
          const resolvedBody = resolveNotificationTemplate(errorTemplate.message, variables);
          if (resolvedTitle) title = resolvedTitle;
          if (shouldApplyResolvedTemplateMessage(errorTemplate.message, resolvedBody, variables)) body = resolvedBody;
        } catch (error) {
          console.warn('[Notification] Error template resolution failed, using defaults:', errorMessage(error) || error);
        }

        const replyTarget = await resolveReplyTarget(info, () => readTargetMetadata(sessionId, notificationDirectory, spaceId));
        if (claim && !isClaimCurrent(errorTag, claim)) return;

        if (settings.nativeNotificationsEnabled && !isPushOnly(payload)) {
          const notificationPayload = {
            title,
            body,
            tag: errorTag,
            kind: 'error',
            sessionId,
            messageId: replyTarget,
            directory: notificationDirectory,
            requireHidden: settings.notificationMode !== 'always',
          };
          showInOpenClients(notificationPayload);
        }

        await turnDecisions.push(payload, sessionId, spaceId, (deadlineAt) => fanoutPush(
          {
            title,
            body,
            phoneBody: phoneBodyOf('Error', errorText),
            claim,
            tag: errorTag,
            data: buildSessionNotificationData(sessionId, sessionName, 'error', isEnterpriseMode() ? null : notificationDirectory, spaceId, replyTarget),
          },
          { requireNoSse: true, deadlineAt },
        ));
        if (!isPushOnly(payload)) sendToChannels({ kind: 'error', title, body, tag: errorTag, sessionId, directory: notificationDirectory, sessionName }, settings);
      }

      return;
    }

    const ask = payload.type === 'form.created' ? readFormAsk(payload)
      : payload.type === 'openchamber:page-waiting' ? readPageAsk(payload)
        : null;
    if (ask && sessionId) {
      const existingTimer = pushQuestionDebounceTimers.get(sessionKey);
      if (existingTimer) {
        clearTimeout(existingTimer.timer);
      }

      const timer = setTimeout(async () => {
        pushQuestionDebounceTimers.delete(sessionKey);
        const questionTag = `question-${sessionId}`;
        const claim = await claimPushTag(questionTag, { sessionId, cause: ask.id, spaceId });
        if (wasHandled(sessionKey, revision)) {
          releaseClaim(questionTag, claim);
          return;
        }

        const settings = await readSettingsFromDisk();
        if (settings.notifyOnQuestion === false
          || (settings.notificationMode !== 'always' && getIsWindowFocused?.())) {
          releaseClaim(questionTag, claim);
          return;
        }

        const { header, questionText } = ask;
        const formSessionId = sessionId === LOCATION_SCOPED_FORM_SESSION_ID || sessionId.startsWith('workflow-run:') ? undefined : sessionId;

        const texts = notificationTexts(localeOf(settings.locale));
        let title = /plan\s*mode/i.test(header)
          ? texts.planModeTitle
          : /build\s*agent/i.test(header)
            ? texts.buildModeTitle
            : header || texts.questionTitle;
        let body = questionText || texts.questionBody;
        let sessionName = '';

        try {
          const templates = settings.notificationTemplates;
          const questionTemplate = withTemplateDefaults(
            templateOf(jsonField(templates, 'question')),
            defaultNotificationTemplates(localeOf(settings.locale)).question,
          );
          const variables = await buildTemplateVariables(payload, formSessionId, source, questionTemplate);
          sessionName = isString(variables.session_name) ? variables.session_name : sessionName;
          variables.last_message = questionText || header || '';

          const resolvedTitle = resolveNotificationTemplate(questionTemplate.title, variables);
          const resolvedBody = resolveNotificationTemplate(questionTemplate.message, variables);
          if (resolvedTitle) title = resolvedTitle;
          if (shouldApplyResolvedTemplateMessage(questionTemplate.message, resolvedBody, variables)) body = resolvedBody;
        } catch (error) {
          console.warn('[Notification] Question template resolution failed, using defaults:', errorMessage(error) || error);
        }

        if (!isClaimCurrent(questionTag, claim)) return;

        const askId = isString(ask.id) ? ask.id : null;
        if (settings.nativeNotificationsEnabled) {
          const workflowRunId = workflowRunOfQuestion(formSessionId, askId);
          const notificationPayload = {
            kind: 'question',
            title,
            body,
            tag: questionTag,
            sessionId: formSessionId,
            directory: notificationDirectory,
            workflowRunId,
            requireHidden: settings.notificationMode !== 'always',
          };
          showInOpenClients(notificationPayload);
        }

        const questionDirectory = isEnterpriseMode() ? null : notificationDirectory;
        const questionUrl = buildQuestionDeepLinkUrl(formSessionId, askId, questionDirectory ?? undefined);
        const questionBase = buildSessionNotificationData(formSessionId, sessionName, 'question', questionDirectory, spaceId);
        const questionData = questionUrl !== buildSessionDeepLinkUrl(formSessionId)
          ? { ...questionBase, url: questionUrl }
          : questionBase;
        void fanoutPush(
          {
            title,
            body,
            phoneBody: phoneBodyOf('Question', questionText || header),
            claim,
            tag: questionTag,
            data: questionData,
          },
          { requireNoSse: true },
        );
        sendToChannels({ kind: 'question', title, body, tag: questionTag, sessionId: formSessionId, directory: notificationDirectory, sessionName }, settings);
      }, PUSH_QUESTION_DEBOUNCE_MS);

      pushQuestionDebounceTimers.set(sessionKey, { timer, cause: ask.id });
      return;
    }

    if (payload.type === 'permission.replied' && sessionId) {
      const requestId = payload.properties?.requestID ?? payload.properties?.requestId ?? payload.properties?.id;
      const requestKey = requestId ? `${sessionKey}:${requestId}` : null;
      if (requestKey) notifiedPermissionRequests.add(requestKey);
      await clearPushTag(`permission-${sessionId}`, requestKey);
      const pendingNotification = pushPermissionDebounceTimers.get(sessionKey);
      if (!pendingNotification) {
        return;
      }

      if (!requestKey || !pendingNotification.requestKey || pendingNotification.requestKey === requestKey) {
        clearTimeout(pendingNotification.timer);
        pushPermissionDebounceTimers.delete(sessionKey);
      }
      return;
    }

    if (payload.type === 'permission.asked' && sessionId) {
      const requestId = payload.properties?.id ?? payload.properties?.requestID ?? payload.properties?.requestId;
      const permissionAction = isString(payload.properties?.action) ? payload.properties.action.trim() : '';
      const permissionResource = isJsonArray(payload.properties?.resources)
        ? String(payload.properties.resources[0] ?? '').trim()
        : '';
      const permissionMessage = isString(payload.properties?.message) && !isSafetyHoldMessage(payload.properties.message) ? payload.properties.message.trim() : '';
      const permission = permissionMessage
        || (permissionAction && permissionResource ? `${permissionAction}: ${permissionResource}` : permissionAction);
      const permissionPrefix = PERMISSION_PREFIX_BY_ACTION[permissionAction];
      const permissionPhoneBody = permissionPrefix && permissionResource
        ? phoneBodyOf(permissionPrefix, permissionResource)
        : phoneBodyOf('Wants permission', permission);
      const requestKey = isString(requestId) ? `${sessionKey}:${requestId}` : null;
      if (requestKey && notifiedPermissionRequests.has(requestKey)) {
        return;
      }
      const isHandledSince = () => (requestKey !== null && notifiedPermissionRequests.has(requestKey))
        || wasHandled(sessionKey, revision);

      if (isHandledSince()) return;

      const existingTimer = pushPermissionDebounceTimers.get(sessionKey);
      if (existingTimer) {
        clearTimeout(existingTimer.timer);
      }

      const timer = setTimeout(async () => {
        pushPermissionDebounceTimers.delete(sessionKey);
        const permissionTag = `permission-${sessionId}`;
        const claim = await claimPushTag(permissionTag, { sessionId, cause: requestKey, spaceId });
        if (isHandledSince()) {
          releaseClaim(permissionTag, claim);
          return;
        }

        const settings = await readSettingsFromDisk();

        if (settings.notifyOnQuestion === false
          || (settings.notificationMode !== 'always' && getIsWindowFocused?.())) {
          releaseClaim(permissionTag, claim);
          return;
        }

        const sessionTitle = payload.properties?.sessionTitle;
        const texts = notificationTexts(localeOf(settings.locale));
        const fallbackMessage = permission
          || (isString(sessionTitle) && sessionTitle.trim().length > 0 ? sessionTitle.trim() : '')
          || texts.permissionBody;

        let title = texts.permissionTitle;
        let body = fallbackMessage;
        let sessionName = '';

        try {
          const templates = settings.notificationTemplates;
          const questionDefaults = defaultNotificationTemplates(localeOf(settings.locale)).question;
          const questionTemplate = withTemplateDefaults(
            templateOf(jsonField(templates, 'question')),
            { ...questionDefaults, title: texts.permissionTitle },
          );
          const variables = await buildTemplateVariables(payload, sessionId, source, questionTemplate);
          sessionName = isString(variables.session_name) ? variables.session_name : sessionName;
          variables.last_message = fallbackMessage;

          const resolvedTitle = resolveNotificationTemplate(questionTemplate.title, variables);
          const resolvedBody = resolveNotificationTemplate(questionTemplate.message, variables);
          if (resolvedTitle) title = resolvedTitle;
          if (shouldApplyResolvedTemplateMessage(questionTemplate.message, resolvedBody, variables)) body = resolvedBody;
        } catch (error) {
          console.warn('[Notification] Permission template resolution failed, using defaults:', errorMessage(error) || error);
        }

        if (!isClaimCurrent(permissionTag, claim)) {
          if (requestKey) notifiedPermissionRequests.add(requestKey);
          return;
        }

        if (settings.nativeNotificationsEnabled) {
          const notificationPayload = {
            kind: 'permission',
            title,
            body,
            tag: requestKey ? `permission-${requestKey}` : permissionTag,
            sessionId,
            directory: notificationDirectory,
            requireHidden: settings.notificationMode !== 'always',
          };
          showInOpenClients(notificationPayload);
        }

        if (requestKey) {
          notifiedPermissionRequests.add(requestKey);
        }

        void fanoutPush(
          {
            title,
            body,
            phoneBody: permissionPhoneBody,
            claim,
            tag: permissionTag,
            data: buildSessionNotificationData(sessionId, sessionName, 'permission', isEnterpriseMode() ? null : notificationDirectory, spaceId),
          },
          { requireNoSse: true },
        );
        sendToChannels({ kind: 'permission', title, body, tag: permissionTag, sessionId, directory: notificationDirectory, sessionName }, settings);
      }, PUSH_PERMISSION_DEBOUNCE_MS);

      pushPermissionDebounceTimers.set(sessionKey, { timer, requestKey });
    }
  };

  const sendSettlePush = async ({ sessionId, directory, type, tag, title, body }: SettleNotice & { type: NotificationKind; tag: string }) => {
    const claim = await claimPushTag(tag, { sessionId });
    const session = await fetchSessionRecord(sessionId, directory || undefined, null);
    const titleField = session?.title;
    const sessionName = isString(titleField) ? titleField.trim() : '';
    await fanoutPush(
      {
        title,
        body,
        phoneBody: phoneBodyOf(title, body) || title,
        claim,
        tag,
        data: buildSessionNotificationData(sessionId, sessionName, type, isEnterpriseMode() ? null : directory),
      },
      { requireNoSse: true },
    );
    if (deliverToExtensionChannels) {
      sendToChannels({ kind: type, title, body, tag, sessionId, directory, sessionName }, await readSettingsFromDisk());
    }
  };

  const sendGoalSettlePush = ({ sessionId, directory, status, title, body }: GoalSettleNotice) => sendSettlePush({
    sessionId,
    directory,
    type: status === 'complete' ? 'goal_complete' : (status === 'budgetLimited' ? 'goal_budget' : 'goal_blocked'),
    tag: `goal-${sessionId}`,
    title,
    body,
  });

  const notifyAutoReviewEnded = async ({ sessionId, directory, status, error }: Parameters<NonNullable<AutoReviewOptions['onRunEnded']>>[0]) => {
    const settings = await readSettingsFromDisk();
    if (settings.notifyOnCompletion === false) return;
    if (settings.notificationMode !== 'always' && getIsWindowFocused?.()) return;
    const texts = notificationTexts(localeOf(settings.locale));
    const { title, body } = {
      clean: { title: texts.reviewCleanTitle, body: texts.reviewCleanBody },
      disputed: { title: texts.reviewDisputedTitle, body: texts.reviewDisputedBody },
      limit: { title: texts.reviewLimitTitle, body: texts.reviewLimitBody },
      failed: { title: texts.reviewFailedTitle, body: truncateNotificationText(error ?? '', 240) },
    }[status] ?? {};
    if (!title) return;
    const tag = `review-${sessionId}`;
    if (settings.nativeNotificationsEnabled) {
      const payload = { title, body, tag, kind: 'review', sessionId, directory, requireHidden: settings.notificationMode !== 'always' };
      showInOpenClients(payload);
    }
    await sendSettlePush({ sessionId, directory, type: 'review', tag, title, body });
  };

  const notifyPullRequest = createPullRequestNotifier({
    readSettings: readSettingsFromDisk, isWindowFocused: () => getIsWindowFocused?.() === true, showInOpenClients, fanoutPush, sendToChannels,
  });

  const readSessionSummary = async (sessionId: string) => {
    try {
      const response = await fetch(buildOpenCodeUrl(`/api/session/${encodeURIComponent(sessionId)}`, ''), {
        method: 'GET',
        headers: { Accept: 'application/json', ...getOpenCodeAuthHeaders() },
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return { found: false, name: '', directory: '' };
      const session = sessionSummarySchema.safeParse(unwrapOpenCodeResponse(await response.json().catch(() => null)));
      if (!session.success) return { found: false, name: '', directory: '' };
      return { found: session.data.id === sessionId, name: session.data.title?.trim() ?? '', directory: session.data.location?.directory ?? session.data.directory ?? '' };
    } catch {
      return { found: false, name: '', directory: '' };
    }
  };

  const pushPluginNotification = createPluginPush({
    pushTags,
    fanoutPush,
    readSettings: readSettingsFromDisk, isWindowFocused: () => getIsWindowFocused?.() === true,
    readSessionSummary,
    phoneBodyOf,
    buildSessionDeepLinkUrl,
  });

  const announceShareAnswers = async (answers: ShareAnswerBatch['answers']) => {
    const settings = await readSettingsFromDisk();
    if (settings.notifyOnCompletion === false) return;
    const texts = notificationTexts(localeOf(settings.locale));
    const newest = answers.at(-1);
    if (!newest) throw new TypeError('Missing newest share answer');
    const labels = [...new Set(answers.map((answer) => answer.label))];
    const title = answers.length === 1
      ? texts.shareAnswerTitle.replace('{label}', () => newest.label).replace('{title}', () => newest.title)
      : texts.shareAnswersTitle.replace('{count}', () => String(answers.length));
    const body = truncateNotificationText(answers.length === 1 ? newest.summary : labels.join(', '), 240);
    const { sessionId } = newest;
    const tag = `share-${sessionId}`;
    const claim = await claimPushTag(tag, { sessionId });
    claim.skipTurnStart = !answers.some((answer) => answer.sessionId === sessionId && answer.woken);
    const { name: sessionName, directory } = await readSessionSummary(sessionId);
    const awayOnly = settings.notificationMode !== 'always';
    const osAllowed = settings.nativeNotificationsEnabled === true && !(awayOnly && (isAnyUiVisible() || getIsWindowFocused?.() === true));
    const payload = { title, body, tag, kind: 'share-answer', sessionId, directory, requireHidden: awayOnly };
    const desktopNotificationDelivered = osAllowed ? emitDesktopNotification(payload) : false;
    broadcastUiNotification({ ...payload, showWhenFocused: true, toastOnly: !osAllowed }, { desktopNotificationDelivered });
    await fanoutPush({
      title,
      body,
      phoneBody: phoneBodyOf(title, body) || title,
      claim,
      tag,
      data: buildSessionNotificationData(sessionId, sessionName, 'share-answer'),
    }, { requireNoSse: true });
    sendToChannels({ kind: 'share-answer', title, body, tag, sessionId, directory, sessionName }, settings);
  };

  const notifyShareAnswer = (answer: ShareAnswerNotice) => {
    const batch: ShareAnswerBatch = shareAnswerBatch ?? { answers: [], firstAt: Date.now(), timer: null };
    shareAnswerBatch = batch;
    batch.answers.push({ ...answer, woken: false });
    if (batch.timer !== null) clearTimeout(batch.timer);
    const wait = Math.max(0, Math.min(SHARE_ANSWER_QUIET_MS, batch.firstAt + SHARE_ANSWER_MAX_WAIT_MS - Date.now()));
    batch.timer = setTimeout(() => {
      if (shareAnswerBatch === batch) shareAnswerBatch = null;
      announceShareAnswers(batch.answers).catch((error) => {
        console.warn('[Notification] shared page answer notification failed:', errorMessage(error) ?? error);
      });
    }, wait);
    batch.timer.unref?.();
  };

  return {
    notifyShareAnswer,
    maybeSendPushForTrigger,
    processNativeEvent: turnReplies.processNativeEvent,
    peekTurnReply: turnReplies.peek,
    forgetTurnReplies: () => {
      connectionGeneration += 1;
      turnReplies.forgetAll();
      pendingWorkDone.clear();
    },
    setGetIsWindowFocused,
    clearPendingPushBadge,
    clearSessionPushNotifications,
    sendGoalSettlePush,
    notifyAutoReviewEnded,
    notifyPullRequest,
    pushPluginNotification,
  };
};
