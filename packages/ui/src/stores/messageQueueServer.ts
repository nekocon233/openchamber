import { z } from 'zod';
import { upstreamKeyOf, upstreamRootDirectory, type UpstreamKey } from '@/lib/locations/location';
import { contextPartMetadataSchema } from '@/lib/messages/contextParts';
import { getQueuedMessagePreview } from '@/lib/messages/queuedMessagePreview';
import { isNativeSessionId } from '@/lib/native-agents/ids';
import { runtimeFetch, type RuntimeFetchOptions } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, RuntimeContextChangedError } from '@/lib/runtime-switch';
import { serverAttachmentSchema, toAttachedFile, toServerAttachment, type ServerQueueAttachmentInput } from './messageQueueAttachments';
import { copyQueuedMentions, serverMentionFields, type QueuedMentions } from './messageQueueMentions';
import { createInputHistoryIdentity, createInputHistorySubmission, useInputHistoryStore } from './useInputHistoryStore';
import { createMessageQueueTarget, getMessageQueueKey, parseMessageQueueKey } from './messageQueueStore';
import type {
    MessageQueueTarget,
    NewQueuedMessage,
    PendingQueueDrag,
    PendingQueueItem,
    QueuedContextPart,
    QueuedMessage,
    QueuedMessageGoal,
    QueuedMessageSendConfig,
} from './messageQueueStore';

export const serverSendConfigSchema = z.object({
    providerID: z.string().min(1),
    modelID: z.string().min(1),
    agent: z.string().optional(),
    variant: z.string().optional(),
    keepSessionModel: z.boolean().optional(),
    keepSessionAgent: z.boolean().optional(),
});

const serverGoalSchema = z.object({
    objective: z.string().min(1).optional(),
    tokenBudget: z.number().int().positive().nullable(),
});

const serverContextPartSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('context'),
        text: z.string(),
        metadata: contextPartMetadataSchema,
        instructions: z.string().optional(),
    }),
    z.object({ kind: z.literal('instruction'), text: z.string() }),
    z.object({ kind: z.literal('synthetic'), text: z.string(), id: z.string().optional() }),
]);

const serverItemBaseSchema = z.object({
    id: z.string().min(1),
    clientKey: z.string().optional(),
    createdAt: z.number(),
    content: z.string(),
    text: z.string(),
    ...serverMentionFields,
    attachments: z.array(serverAttachmentSchema),
    context: z.array(serverContextPartSchema).optional(),
    contextPreview: z.string().optional(),
    sendConfig: serverSendConfigSchema,
    goal: serverGoalSchema.optional(),
});
const serverCompactCurrentItemSchema = serverItemBaseSchema.extend({
    action: z.literal('compact'),
    actionSelection: z.never().optional(),
    sendConfig: serverSendConfigSchema.partial(),
});
const serverCompactCapturedItemSchema = serverItemBaseSchema.extend({
    action: z.literal('compact'),
    actionSelection: z.literal('captured'),
    sendConfig: serverSendConfigSchema,
});

const scheduledTaskSchema = z.object({
    projectId: z.string().min(1),
    taskId: z.string().min(1),
});

const serverItemSchema = z.union([
    serverCompactCapturedItemSchema,
    serverCompactCurrentItemSchema,
    serverItemBaseSchema.extend({ scheduledTask: scheduledTaskSchema, sendConfig: serverSendConfigSchema.partial() }),
    serverItemBaseSchema,
]);

const serverSessionSchema = z.object({
    sessionId: z.string().min(1),
    directory: z.string(),
    items: z.array(serverItemSchema),
    sendingId: z.string().nullable(),
});

const serverSnapshotSchema = z.object({
    revision: z.number(),
    acceptsImports: z.boolean().optional(),
    sessions: z.array(serverSessionSchema),
});

export const serverSessionResponseSchema = z.object({
    revision: z.number(),
    session: serverSessionSchema,
    itemId: z.string().min(1).nullable().optional(),
});

const serverEnqueueResponseSchema = serverSessionResponseSchema.extend({
    itemId: z.string().min(1).nullable(),
});
const serverTakeResponseSchema = serverSessionResponseSchema.extend({ item: serverItemSchema });
const serverTakeAllResponseSchema = serverSessionResponseSchema.extend({ items: z.array(serverItemSchema) });

export type ScheduledQueueTask = z.infer<typeof scheduledTaskSchema>;
export type ServerQueueSession = z.infer<typeof serverSessionSchema>;
type ServerQueueItem = z.infer<typeof serverItemSchema>;
export type ServerQueueSnapshot = z.infer<typeof serverSnapshotSchema>;

const toQueuedMessage = (item: ServerQueueItem): QueuedMessage => {
    const message: QueuedMessage = {
        id: item.id,
        content: item.content,
        text: item.text,
        createdAt: item.createdAt,
        status: 'queued',
        messageId: null,
        deliveryOwner: 'server',
    };
    const selection = serverSendConfigSchema.safeParse(item.sendConfig);
    if (selection.success) message.sendConfig = selection.data;
    if (item.goal) message.goal = item.goal;
    if ('action' in item) {
        message.action = item.action;
        if (item.actionSelection) message.actionSelection = item.actionSelection;
    }
    if ('scheduledTask' in item) message.scheduledTask = item.scheduledTask;
    copyQueuedMentions(item, message);
    if (item.attachments.length > 0) message.attachments = item.attachments.map(toAttachedFile);
    if (item.context) message.context = item.context;
    if (item.contextPreview) message.contextPreview = item.contextPreview;
    return message;
};

type ServerQueueItemInput = QueuedMentions & {
    content: string;
    text: string;
    attachments: ServerQueueAttachmentInput[];
    context: QueuedContextPart[];
    contextPreview?: string;
    action?: 'compact';
    actionSelection?: 'captured';
    sendConfig?: z.infer<typeof serverSendConfigSchema>;
    goal?: QueuedMessageGoal;
};

type ServerQueueRequestBody =
    | { directory: string; item: ServerQueueItemInput; clientKey?: string; importKey?: string }
    | { itemIds: string[] };

const QUEUE_REQUEST_BUDGET_BYTES = 40 * 1024 * 1024;

const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;

const withOriginalsWithinBudget = (item: ServerQueueItemInput): ServerQueueItemInput => {
    const originals = item.attachments.map((attachment) => attachment.original);
    const attachments = item.attachments.map(({ original: _original, ...attachment }) => attachment);
    let bytes = jsonBytes({ ...item, attachments });
    const kept = attachments.map((attachment, index) => {
        const original = originals[index];
        if (!original) return attachment;
        const cost = jsonBytes({ original });
        if (bytes + cost > QUEUE_REQUEST_BUDGET_BYTES) return attachment;
        bytes += cost;
        return { ...attachment, original };
    });
    return { ...item, attachments: kept };
};

const toServerItemInput = (message: NewQueuedMessage, sendConfig?: QueuedMessageSendConfig): ServerQueueItemInput => {
    const item: ServerQueueItemInput = {
        content: message.content,
        text: message.text ?? message.content,
        attachments: (message.attachments ?? []).filter((file) => Boolean(file.dataUrl)).map(toServerAttachment),
        context: message.context ?? [],
        ...(sendConfig && { sendConfig: serverSendConfigSchema.parse(sendConfig) }),
        ...(message.action && { action: message.action }),
        ...(message.actionSelection && { actionSelection: message.actionSelection }),
    };
    copyQueuedMentions(message, item);
    if (message.goal) item.goal = message.goal;
    const contextPreview = getQueuedMessagePreview({ content: '', context: message.context });
    if (contextPreview) item.contextPreview = contextPreview;
    return withOriginalsWithinBudget(item);
};

const requestJson = async <T,>(schema: z.ZodType<T>, path: string, init?: RuntimeFetchOptions): Promise<T> => {
    const response = await runtimeFetch(path, init);
    if (!response.ok) {
        const error: Error & { status?: number } = new Error(`Message queue request failed (${response.status})`);
        error.status = response.status;
        throw error;
    }
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) throw new Error('Invalid message queue response');
    return parsed.data;
};

const jsonInit = (method: string, body?: ServerQueueRequestBody): RequestInit => {
    if (body === undefined) return { method };
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
};

const sessionPath = (sessionId: string) => `/api/message-queue/sessions/${encodeURIComponent(sessionId)}`;

export const broadcastOwner = (spaceId: string | undefined, nodeId: string | undefined): UpstreamKey => {
    if (spaceId) return `space:${spaceId}`;
    if (nodeId) return `node:${nodeId}`;
    return 'host';
};

const queueOwnerOf = (directory: string): UpstreamKey => upstreamKeyOf(directory);
const ownerRevisionKey = (runtimeKey: string, owner: UpstreamKey): string => `${runtimeKey}\n${owner}`;
const sessionRevisionKey = (runtimeKey: string, owner: UpstreamKey, sessionId: string): string => (
    JSON.stringify([runtimeKey, owner, sessionId])
);
const queueRowKey = (queueKey: string, id: string): string => `${queueKey}\0${id}`;
const cancelHandle = (runtimeKey: string, sessionId: string, clientKey = ''): string => (
    `${runtimeKey}\n${sessionId}\0${clientKey}`
);

const readOwnerSnapshot = (owner: UpstreamKey, signal?: AbortSignal) => requestJson(
    serverSnapshotSchema,
    '/api/message-queue',
    { directory: upstreamRootDirectory(owner), signal },
);

export const readLegacyServerQueueItem = (value: unknown): QueuedMessage | null => {
    if (!value || typeof value !== 'object' || !('content' in value) || typeof value.content !== 'string') return null;
    if ('status' in value && value.status !== 'queued') return null;
    const result = serverItemSchema.safeParse({ text: value.content, attachments: [], ...value });
    return result.success ? toQueuedMessage(result.data) : null;
};

export const messageQueueUpdatedEventSchema = z.object({
    type: z.literal('openchamber:message-queue.updated'),
    properties: z.object({
        revision: z.number(),
        session: serverSessionSchema,
        spaceId: z.string().optional(),
        nodeId: z.string().optional(),
    }),
});
export type MessageQueueUpdatedEvent = z.infer<typeof messageQueueUpdatedEventSchema>;
export type ServerQueueProjection = {
    queuedMessages: Record<string, QueuedMessage[]>;
    sendingIds: Record<string, string[]>;
};

export function createMessageQueueServer({
    read,
    update,
    runtimeKey,
    generateId,
    legacyItems,
    locateQueuedMessage,
}: {
    read: () => ServerQueueProjection;
    update: (change: (state: ServerQueueProjection) => ServerQueueProjection) => void;
    runtimeKey: () => string;
    generateId: () => string;
    legacyItems: (runtimeKey: string) => Array<{ target: MessageQueueTarget; item: QueuedMessage; retire: () => void }>;
    locateQueuedMessage: (target: MessageQueueTarget, messageId: string) => MessageQueueTarget;
}) {
    const snapshotRevisions = new Map<string, number>();
    const sessionRevisions = new Map<string, number>();
    const pendingEnqueues = new Map<string, Promise<string | null>>();
    const removedEnqueues = new Set<string>();
    const cancellingEnqueues = new Set<string>();
    const reorderRequests = new Map<string, symbol>();
    let controller = new AbortController();
    let resetGeneration = 0;
    let hydration: { runtimeKey: string; promise: Promise<void> } | null = null;
    let resyncRequested = false;
    let migration: Promise<void> | null = null;

    const capture = () => {
        const key = runtimeKey();
        const isRuntime = captureRuntimeInstance();
        const signal = controller.signal;
        const capturedReset = resetGeneration;
        return {
            key,
            signal,
            valid: () => !signal.aborted && isRuntime() && capturedReset === resetGeneration && key === runtimeKey(),
        };
    };

    const newestSessionRevision = (key: string, owner: UpstreamKey, sessionId: string): number => (
        sessionRevisions.get(sessionRevisionKey(key, owner, sessionId)) ?? -1
    );

    const visibleQueue = (session: ServerQueueSession, key: string): QueuedMessage[] => (
        session.items
            .filter((item) => !cancellingEnqueues.has(cancelHandle(key, session.sessionId, item.clientKey)))
            .map(toQueuedMessage)
    );

    const replaceSession = (
        state: ServerQueueProjection,
        key: string,
        owner: UpstreamKey,
        session: ServerQueueSession,
    ): ServerQueueProjection => {
        const next = { queuedMessages: { ...state.queuedMessages }, sendingIds: { ...state.sendingIds } };
        for (const queueKey of new Set([...Object.keys(next.queuedMessages), ...Object.keys(next.sendingIds)])) {
            const target = parseMessageQueueKey(queueKey);
            if (target?.runtimeKey !== key || target.sessionId !== session.sessionId || queueOwnerOf(target.directory) !== owner) continue;
            const retained = next.queuedMessages[queueKey]?.filter((message) => message.deliveryOwner !== 'server') ?? [];
            if (retained.length) next.queuedMessages[queueKey] = retained;
            else delete next.queuedMessages[queueKey];
            delete next.sendingIds[queueKey];
        }
        const target = createMessageQueueTarget(session.sessionId, session.directory, key);
        if (!target) return next;
        const queueKey = getMessageQueueKey(target);
        const queue = visibleQueue(session, key);
        if (queue.length) {
            next.queuedMessages[queueKey] = [...(next.queuedMessages[queueKey] ?? []), ...queue];
        }
        if (session.sendingId) next.sendingIds[queueKey] = [session.sendingId];
        return next;
    };

    const applySession = (session: ServerQueueSession, revision: number, key: string, owner: UpstreamKey = 'host') => {
        if (key !== runtimeKey() || isNativeSessionId(session.sessionId)) return;
        if (!session.directory) {
            if (session.items.length > 0) return;
        } else if (queueOwnerOf(session.directory) !== owner) {
            return;
        }
        const ownerKey = ownerRevisionKey(key, owner);
        const revisionKey = sessionRevisionKey(key, owner, session.sessionId);
        if (revision < Math.max(snapshotRevisions.get(ownerKey) ?? -1, sessionRevisions.get(revisionKey) ?? -1)) return;
        sessionRevisions.set(revisionKey, revision);
        update((state) => replaceSession(state, key, owner, session));
    };

    const applySnapshot = (snapshot: ServerQueueSnapshot, key: string, owner: UpstreamKey) => {
        const ownerKey = ownerRevisionKey(key, owner);
        if (snapshot.revision < (snapshotRevisions.get(ownerKey) ?? -1)) return;
        snapshotRevisions.set(ownerKey, snapshot.revision);
        const scopes = new Map(snapshot.sessions
            .filter((session) => !isNativeSessionId(session.sessionId) && queueOwnerOf(session.directory) === owner)
            .map((session) => [session.sessionId, session]));
        for (const keyInStore of new Set([...Object.keys(read().queuedMessages), ...Object.keys(read().sendingIds)])) {
            const target = parseMessageQueueKey(keyInStore);
            if (target?.runtimeKey !== key || queueOwnerOf(target.directory) !== owner || scopes.has(target.sessionId)) continue;
            if (!read().queuedMessages[keyInStore]?.some((message) => message.deliveryOwner === 'server') && !read().sendingIds[keyInStore]) continue;
            scopes.set(target.sessionId, { sessionId: target.sessionId, directory: target.directory, items: [], sendingId: null });
        }
        for (const session of scopes.values()) applySession(session, snapshot.revision, key, owner);
    };

    const refresh = async (owner: UpstreamKey = 'host') => {
        const context = capture();
        const snapshot = await readOwnerSnapshot(owner, AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]));
        if (context.valid()) applySnapshot(snapshot, context.key, owner);
    };

    const refreshSession = async (target: MessageQueueTarget): Promise<boolean> => {
        if (target.runtimeKey !== runtimeKey()) return false;
        const context = capture();
        const owner = queueOwnerOf(target.directory);
        try {
            const snapshot = await readOwnerSnapshot(owner, AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]));
            if (!context.valid()) return false;
            const session = snapshot.sessions.find((entry) => entry.sessionId === target.sessionId)
                ?? { sessionId: target.sessionId, directory: target.directory, items: [], sendingId: null };
            applySession(session, snapshot.revision, target.runtimeKey, owner);
            return true;
        } catch {
            return false;
        }
    };

    const hydrate = (): Promise<void> => {
        const currentKey = runtimeKey();
        if (hydration?.runtimeKey === currentKey) return hydration.promise;
        const context = capture();
        const request = (async () => {
            do {
                resyncRequested = false;
                try {
                    await migrateLegacy(context);
                    if (context.valid()) await refresh('host');
                } catch (error) {
                    if (!context.valid()) return;
                    if (!resyncRequested) throw error;
                }
            } while (resyncRequested && context.valid());
        })();
        const run = { runtimeKey: currentKey, promise: request };
        hydration = run;
        const release = () => { if (hydration === run) hydration = null; };
        void request.then(release, release);
        return request;
    };

    const mutate = async <T extends z.infer<typeof serverSessionResponseSchema>>(
        target: MessageQueueTarget,
        path: string,
        init: RequestInit,
        schema: z.ZodType<T>,
    ): Promise<T> => {
        const context = capture();
        if (context.key !== target.runtimeKey) throw new RuntimeContextChangedError();
        const result = await requestJson(schema, path, {
            ...init,
            directory: target.directory,
            signal: AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]),
        });
        if (context.valid()) applySession(result.session, result.revision, context.key, queueOwnerOf(target.directory));
        return result;
    };

    const serverMutation = async (
        target: MessageQueueTarget,
        path: string,
        init: RequestInit,
    ): Promise<boolean> => {
        const context = capture();
        try {
            await mutate(target, path, init, serverSessionResponseSchema);
            return false;
        } catch (error) {
            console.warn('[queue] server update failed:', error);
            if (!context.valid()) return false;
            const refreshed = await refreshSession(target);
            return refreshed && error instanceof Error && 'status' in error && error.status === 400;
        }
    };

    function migrateLegacy(context: ReturnType<typeof capture>): Promise<void> {
        if (migration) return migration;
        const request = (async () => {
            const candidates = legacyItems(context.key);
            if (!candidates.length) return;
            const support = new Map<UpstreamKey, boolean>();
            for (const { target, item, retire } of candidates) {
                if (!context.valid()) return;
                if (!item.sendConfig) continue;
                try {
                    const owner = queueOwnerOf(target.directory);
                    if (!support.has(owner)) {
                        const snapshot = await readOwnerSnapshot(owner, AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]));
                        support.set(owner, snapshot.acceptsImports === true);
                    }
                    if (!context.valid() || !support.get(owner)) continue;
                    const result = await mutate(target, `${sessionPath(target.sessionId)}/items`, jsonInit('POST', {
                        directory: target.directory,
                        importKey: `local:${item.id}`,
                        item: toServerItemInput(item, item.sendConfig),
                    }), serverSessionResponseSchema);
                    if (result.itemId?.startsWith('imported-')) retire();
                } catch {
                    // The old record stays in storage until that exact item has been accepted.
                }
            }
        })();
        migration = request;
        const release = () => { if (migration === request) migration = null; };
        void request.then(release, release);
        return request;
    }

    const editRows = (target: MessageQueueTarget, edit: (items: QueuedMessage[]) => QueuedMessage[]) => {
        const key = getMessageQueueKey(target);
        update((state) => {
            const items = edit(state.queuedMessages[key] ?? []);
            const queuedMessages = { ...state.queuedMessages };
            if (items.length) queuedMessages[key] = items;
            else delete queuedMessages[key];
            return { ...state, queuedMessages };
        });
    };

    const capturePending = (target: MessageQueueTarget, messageId: string, signal?: AbortSignal): PendingQueueItem | undefined => {
        const itemId = pendingEnqueues.get(queueRowKey(getMessageQueueKey(target), messageId));
        if (!itemId) return undefined;
        const isRuntime = captureRuntimeInstance();
        const capturedReset = resetGeneration;
        return {
            itemId,
            isCurrent: () => !signal?.aborted && isRuntime() && capturedReset === resetGeneration && target.runtimeKey === runtimeKey(),
        };
    };

    const add = async (target: MessageQueueTarget, message: NewQueuedMessage): Promise<QueuedMessage> => {
        if (target.runtimeKey !== runtimeKey()) throw new RuntimeContextChangedError();
        if (!message.sendConfig && message.action !== 'compact') throw new Error('A queued message needs a provider and model to be delivered later.');
        const context = capture();
        const key = getMessageQueueKey(target);
        const optimistic: QueuedMessage = {
            ...message,
            id: generateId(),
            text: message.text ?? message.content,
            messageId: null,
            status: 'queued',
            createdAt: Date.now(),
            deliveryOwner: 'server',
        };
        editRows(target, (items) => [...items, optimistic]);
        const historyIdentity = createInputHistoryIdentity(target.runtimeKey, target.directory, target.sessionId);
        const history = createInputHistorySubmission(message.content, message.attachments ?? []);
        const enqueueKey = queueRowKey(key, optimistic.id);
        let settledItem: QueuedMessage = optimistic;
        try {
            const receipt = requestJson(
                serverEnqueueResponseSchema,
                `${sessionPath(target.sessionId)}/items`,
                {
                    ...jsonInit('POST', {
                        directory: target.directory,
                        item: toServerItemInput(message, message.sendConfig),
                        clientKey: optimistic.id,
                    }),
                    directory: target.directory,
                    signal: AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]),
                },
            ).then((result) => {
                editRows(target, (items) => items.filter((item) => item.id !== optimistic.id));
                const owner = queueOwnerOf(target.directory);
                if (context.valid() && newestSessionRevision(target.runtimeKey, owner, target.sessionId) < result.revision) {
                    applySession(result.session, result.revision, target.runtimeKey, owner);
                }
                if (historyIdentity && !message.action) useInputHistoryStore.getState().appendSubmissions(historyIdentity, [history]);
                const accepted = result.itemId ? result.session.items.find((item) => item.id === result.itemId) : undefined;
                if (accepted) settledItem = toQueuedMessage(accepted);
                return result.itemId;
            });
            pendingEnqueues.set(enqueueKey, receipt.catch(() => null));
            await receipt;
            return settledItem;
        } catch (error) {
            editRows(target, (items) => items.filter((item) => item.id !== optimistic.id));
            if (context.valid()) void refreshSession(target);
            if (!removedEnqueues.has(enqueueKey)) throw error;
            return optimistic;
        } finally {
            pendingEnqueues.delete(enqueueKey);
            removedEnqueues.delete(enqueueKey);
        }
    };

    const remove = (target: MessageQueueTarget, itemId: string) => {
        if (target.runtimeKey !== runtimeKey()) return;
        const key = getMessageQueueKey(target);
        const pending = capturePending(target, itemId);
        const removeConfirmed = (id: string, rowTarget: MessageQueueTarget = target) => {
            if (read().sendingIds[getMessageQueueKey(rowTarget)]?.includes(id)) return;
            editRows(rowTarget, (items) => items.filter((item) => item.id !== id));
            void serverMutation(target, `${sessionPath(target.sessionId)}/items/${encodeURIComponent(id)}`, jsonInit('DELETE'));
        };
        if (!pending) {
            removeConfirmed(itemId);
            return;
        }
        editRows(target, (items) => items.filter((item) => item.id !== itemId));
        removedEnqueues.add(queueRowKey(key, itemId));
        const handle = cancelHandle(target.runtimeKey, target.sessionId, itemId);
        cancellingEnqueues.add(handle);
        const owner = queueOwnerOf(target.directory);
        void requestJson(
            serverSessionResponseSchema,
            `${sessionPath(target.sessionId)}/enqueues/${encodeURIComponent(itemId)}`,
            { ...jsonInit('DELETE'), directory: target.directory },
        ).then((result) => {
            cancellingEnqueues.delete(handle);
            applySession(result.session, result.revision, target.runtimeKey, owner);
        }, (error: unknown) => {
            cancellingEnqueues.delete(handle);
            console.warn('[queue] failed to cancel a queued message:', error);
            if (error instanceof Error && 'status' in error && error.status === 409) {
                void refreshSession(target);
                return;
            }
            void pending.itemId.then((acceptedId) => {
                if (!acceptedId || !pending.isCurrent()) {
                    void refreshSession(target);
                    return;
                }
                const row = locateQueuedMessage(target, acceptedId);
                removeConfirmed(acceptedId, queueOwnerOf(row.directory) === owner ? row : target);
            });
        });
    };

    const reorder = (target: MessageQueueTarget, fromId: string, toId: string, drag?: PendingQueueDrag) => {
        if (target.runtimeKey !== runtimeKey() || fromId === toId) return;
        const key = getMessageQueueKey(target);
        const currentQueue = read().queuedMessages[key];
        if (!currentQueue) return;
        const start = drag?.id === fromId ? drag : undefined;
        const listed = (id: string) => currentQueue.some((item) => item.id === id && item.deliveryOwner === 'server');
        if (!(start || listed(fromId)) || !listed(toId)) return;

        const request = Symbol();
        reorderRequests.set(key, request);
        const finish = () => {
            if (reorderRequests.get(key) === request) reorderRequests.delete(key);
        };
        const move = (from: string, to: string, retry = false) => {
            if (reorderRequests.get(key) !== request) return;
            const queue = (read().queuedMessages[key] ?? []).filter((item) => item.deliveryOwner === 'server');
            const fromIndex = queue.findIndex((item) => item.id === from);
            const toIndex = queue.findIndex((item) => item.id === to);
            if (fromIndex === -1 || toIndex === -1) return finish();
            const newQueue = queue.filter(({ id }) => id !== from);
            newQueue.splice(toIndex, 0, queue[fromIndex]);
            editRows(target, (current) => [...current.filter((item) => item.deliveryOwner !== 'server'), ...newQueue]);
            const itemIds = newQueue.map(({ id }) => id).filter((id) => !pendingEnqueues.has(queueRowKey(key, id)));
            const context = capture();
            const mayHaveUnseenItem = !retry && [...pendingEnqueues.keys()].some((entryKey) => entryKey.startsWith(`${key}\0`));
            void serverMutation(target, `${sessionPath(target.sessionId)}/order`, jsonInit('PUT', { itemIds })).then((invalidOrder) => {
                if (invalidOrder && mayHaveUnseenItem && context.valid()) move(from, to, true);
                else finish();
            });
        };
        const from = start?.item ?? capturePending(target, fromId);
        const to = capturePending(target, toId);
        if (!from && !to) {
            move(fromId, toId);
            return;
        }
        void Promise.all([from?.itemId ?? fromId, to?.itemId ?? toId]).then(([source, destination]) => {
            if (source && destination && (!from || from.isCurrent()) && (!to || to.isCurrent())) move(source, destination);
            else finish();
        });
    };

    const take = async (target: MessageQueueTarget, itemId?: string, capturedItem?: PendingQueueItem): Promise<QueuedMessage[]> => {
        const context = capture();
        try {
            const path = sessionPath(target.sessionId);
            if (itemId !== undefined) {
                const pending = capturedItem ?? capturePending(target, itemId);
                const resolvedId = pending ? await pending.itemId : itemId;
                if (!resolvedId || (pending && !pending.isCurrent())) return [];
                const result = await mutate(
                    target,
                    `${path}/items/${encodeURIComponent(resolvedId)}/take`,
                    jsonInit('POST'),
                    serverTakeResponseSchema,
                );
                return [toQueuedMessage(result.item)];
            }
            const result = await mutate(target, `${path}/take`, jsonInit('POST'), serverTakeAllResponseSchema);
            return result.items.map(toQueuedMessage);
        } catch (error) {
            if (context.valid()) await refreshSession(target);
            throw error;
        }
    };

    const forget = (target: MessageQueueTarget) => {
        const owner = queueOwnerOf(target.directory);
        sessionRevisions.delete(sessionRevisionKey(target.runtimeKey, owner, target.sessionId));
    };

    const reset = (previousRuntimeKey?: string | null) => {
        resetGeneration += 1;
        controller.abort();
        controller = new AbortController();
        pendingEnqueues.clear();
        removedEnqueues.clear();
        cancellingEnqueues.clear();
        reorderRequests.clear();
        hydration = null;
        migration = null;
        resyncRequested = false;
        if (previousRuntimeKey) {
            for (const key of snapshotRevisions.keys()) {
                if (key.startsWith(`${previousRuntimeKey}\n`)) snapshotRevisions.delete(key);
            }
            for (const key of sessionRevisions.keys()) {
                if (key.startsWith(`["${previousRuntimeKey}",`) || key.startsWith(`[${JSON.stringify(previousRuntimeKey)},`)) {
                    sessionRevisions.delete(key);
                }
            }
        } else {
            snapshotRevisions.clear();
            sessionRevisions.clear();
        }
    };

    return {
        add,
        capturePending,
        read: refresh,
        hydrate,
        resync: () => {
            if (hydration?.runtimeKey === runtimeKey()) resyncRequested = true;
            return hydrate();
        },
        applySession,
        sendNow: async (target: MessageQueueTarget, itemId: string): Promise<void> => {
            await mutate(target, `${sessionPath(target.sessionId)}/items/${encodeURIComponent(itemId)}/send`, jsonInit('POST'), serverSessionResponseSchema);
        },
        take,
        remove,
        clear: (target: MessageQueueTarget) => {
            if (target.runtimeKey !== runtimeKey()) return;
            const sending = read().sendingIds[getMessageQueueKey(target)];
            editRows(target, (items) => items.filter((item) => item.deliveryOwner !== 'server' || sending?.includes(item.id)));
            void serverMutation(target, sessionPath(target.sessionId), jsonInit('DELETE'));
        },
        reorder,
        forget,
        reset,
    };
}
