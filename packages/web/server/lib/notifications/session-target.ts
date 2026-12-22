import { z } from 'zod';
import { isJsonObject, isString } from './inputs.js';
import { keepNewest } from './push-tags.js';
import type { ExtensionNotificationDelivery } from './extension-channels.js';
import type { JsonValue, StoredSessionMetadata } from './contracts.js';
import type { JsonObject } from '../shared/json-values.js';
import type { createSessionAssistRuntime } from '../session-assist/runtime.js';
import type { NotificationTriggerEvent } from './runtime.js';

export interface SessionDeepLinkOptions {
  messageId?: string | null | undefined;
  directory?: string | null | undefined;
}

interface NotificationSessionTarget {
  url: string;
  directory?: string;
  spaceId?: string;
  messageId?: string;
}

export const buildSessionDeepLinkUrl = (
  sessionId: string | undefined,
  options: SessionDeepLinkOptions = {},
) => {
  if (!sessionId) return '/';
  const search = new URLSearchParams({ session: sessionId });
  if (options.messageId) search.set('message', options.messageId);
  if (options.directory) search.set('directory', options.directory);
  return `/?${search}`;
};

export const buildSessionNotificationData = (
  sessionId: string | undefined,
  sessionName: string,
  type: ExtensionNotificationDelivery['notification']['kind'],
  directory?: string | null,
  spaceId?: string | null,
  messageId?: string | null,
) => {
  const target: NotificationSessionTarget = {
    url: buildSessionDeepLinkUrl(sessionId, { messageId, directory }),
  };
  if (directory) target.directory = directory;
  if (spaceId) target.spaceId = spaceId;
  if (messageId) target.messageId = messageId;
  return { ...target, sessionId, sessionName, type };
};

const PANEL_QUESTION_PAGE = /^workflow:panel:([^:]+):/;

export const workflowRunOfQuestion = (sessionId: string | undefined, askId: string | null) => (
  !sessionId && askId ? PANEL_QUESTION_PAGE.exec(askId)?.[1] : undefined
);

export const buildQuestionDeepLinkUrl = (sessionId: string | undefined, askId: string | null, directory?: string | undefined) => {
  const runId = askId ? PANEL_QUESTION_PAGE.exec(askId)?.[1] : undefined;
  if (!sessionId && runId && directory) return `/?workflowRun=${encodeURIComponent(runId)}&workflowDir=${encodeURIComponent(directory)}`;
  const url = buildSessionDeepLinkUrl(sessionId);
  return sessionId && runId ? `${url}&workflowRun=${encodeURIComponent(runId)}` : url;
};

const messageTargetOf = (info: { id?: unknown } | null | undefined): string | undefined => (
  isString(info?.id) ? info.id : undefined
);

type TargetMetadata = StoredSessionMetadata | JsonValue | undefined;

const btwSessionSchema = z.object({ openchamber: z.object({ kind: z.literal('btw'), originalSessionID: z.string().min(1) }) });

export const resolveReplyTarget = async (info: { id?: unknown } | null | undefined, readMetadata: () => Promise<TargetMetadata>): Promise<string | undefined> => {
  const messageId = messageTargetOf(info);
  if (!messageId) return undefined;
  const metadata = await readMetadata().catch(() => null);
  return metadata != null && !btwSessionSchema.safeParse(metadata).success ? messageId : undefined;
};

type ProcessAssist = ReturnType<typeof createSessionAssistRuntime>['processPayload'];
type TurnReply = { id: string; completed: boolean; verdict?: ReturnType<ProcessAssist> };

export const createTurnReplies = (
  limit: number,
  notify: (event: NotificationTriggerEvent, options: { directory: string; verdict: ReturnType<ProcessAssist> }) => Promise<void>,
) => {
  const replyBySession = new Map<string, TurnReply>();
  const remember = (sessionId: string, id: string, completed: boolean) => {
    if (!sessionId) return;
    replyBySession.delete(sessionId);
    replyBySession.set(sessionId, { id, completed });
    keepNewest(replyBySession, limit);
  };
  return {
    peek: (sessionId: string) => replyBySession.get(sessionId)?.id,
    remember,
    processNativeEvent(payload: NotificationTriggerEvent, directory: string, assist: ProcessAssist) {
      const props = payload.properties;
      if (payload.type === 'session.idle' && isString(props?.sessionID)) {
        const reply = replyBySession.get(props.sessionID);
        if (reply?.completed) return notify(payload, { directory, verdict: reply.verdict });
        return;
      }
      if (payload.type === 'session.status' && props?.status?.type === 'idle' && isString(props.sessionID)) {
        if (isJsonObject(props) && props.preparation === true) return;
        if (isString(props.messageID) && props.messageID) remember(props.sessionID, props.messageID, props.turnOutcome === 'success');
        const reply = replyBySession.get(props.sessionID);
        if (reply?.completed) {
          reply.verdict = assist(payload, directory, reply.id);
          return;
        }
      }
      assist(payload, directory);
    },
    take(sessionId: string) {
      const messageId = replyBySession.get(sessionId)?.id;
      replyBySession.delete(sessionId);
      return messageId;
    },
    forget(sessionId: string) {
      replyBySession.delete(sessionId);
    },
    forgetAll() {
      replyBySession.clear();
    },
  };
};

type MetadataRead = (sessionId: string, options?: { signal?: AbortSignal }) => Promise<StoredSessionMetadata | undefined>;
type SessionRecordRead = (sessionId: string, directory: string | undefined, spaceId: string | null) => Promise<JsonObject | null>;

export const createTargetMetadataReader = (readSessionMetadata: MetadataRead | null, fetchSessionRecord: SessionRecordRead) => (
  async (sessionId: string, directory: string | undefined, spaceId: string | null): Promise<TargetMetadata> => {
    if (!spaceId && readSessionMetadata) return (await readSessionMetadata(sessionId, { signal: AbortSignal.timeout(2000) })) ?? null;
    const record = await fetchSessionRecord(sessionId, directory, spaceId);
    return record ? (record.metadata ?? {}) : null;
  }
);
