import { create } from 'zustand';
import type { z } from 'zod';
import type { SyncEvent } from '@/lib/opencode/events';
import type { UpstreamKey } from '@/lib/locations/location';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import type { FollowUpQueueAPI, FollowUpQueueAdditionalPart, FollowUpQueueAttachment, FollowUpQueueItem, FollowUpQueueMutationResult, FollowUpQueueOperation, FollowUpQueueSendConfig, FollowUpQueueSnapshot, FollowUpQueueStatus } from '@/lib/api/types';
import {
  FOLLOW_UP_QUEUE_CLAIM_TTL_MS,
  FollowUpQueueConflictError,
  FollowUpQueueRequestError,
  FollowUpQueueUnsupportedError,
  applyFollowUpQueueOperation,
  followUpQueueItemsEqual,
  parseFollowUpQueueItem,
} from '@/lib/followUpQueue';
import { createOpenCodeIdentifier } from '@/lib/opencode/identifier';
import { normalizePath } from '@/lib/pathNormalization';
import { updateDesktopSettings } from '@/lib/persistence';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { AttachedFile } from './types/sessionTypes';
import { getSafeStorage } from './utils/safeStorage';
import { isNativeSessionId } from '@/lib/native-agents/ids';
import type { QueuedMentions } from './messageQueueMentions';
import {
  broadcastOwner,
  createMessageQueueServer,
  messageQueueUpdatedEventSchema,
  readLegacyServerQueueItem,
  serverSendConfigSchema,
  type MessageQueueUpdatedEvent,
  type ScheduledQueueTask,
  type ServerQueueSession,
} from './messageQueueServer';

export { messageQueueUpdatedEventSchema };
export type { MessageQueueUpdatedEvent };
import { isVSCodeRuntime } from '@/lib/desktop';
import type { ContextPartMetadata } from '@/lib/messages/contextParts';
import type { MessageQueueState, PendingOperation, StoredQueueLane } from './storedMessageQueue';
import {
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  normalizeFollowUpBehavior,
  isRecord,
  parseStoredLane,
  parseStoredOutboxEntry,
} from './storedMessageQueue';

export type FollowUpBehavior = 'steer' | 'queue';

type QueuedMessageStatus = FollowUpQueueStatus;

type QueuedAdditionalPart = Omit<FollowUpQueueAdditionalPart, 'attachments'> & {
    attachments?: AttachedFile[];
};

export type QueuedMessageSendConfig = FollowUpQueueSendConfig & z.infer<typeof serverSendConfigSchema>;

export interface QueuedMessage extends Omit<FollowUpQueueItem, 'attachments' | 'additionalParts' | 'goal' | 'sendConfig' | 'messageId' | 'status'>, QueuedMentions {
    messageId?: string | null;
    status?: FollowUpQueueItem['status'];
    deliveryOwner?: 'server';
    text?: string;
    sendConfig?: QueuedMessageSendConfig;
    goal?: QueuedMessageGoal | null;
    attachments?: AttachedFile[];
    additionalParts?: QueuedAdditionalPart[];
    /** Absent on a server projection item; a take brings it back. */
    context?: QueuedContextPart[];
    /** Bounded display-only context summary retained in server projections. */
    contextPreview?: string;
    /**
     * The scheduled task whose run queued this item. The server delivers it, so
     * the row offers no edit or delete and the composer leaves it out of an
     * outgoing batch. `FollowUpQueueItem` and its parser must carry the field
     * for the host projection to reach the UI.
     */
    scheduledTask?: ScheduledQueueTask;
}

/**
 * Who delivers the queue. Web, desktop, and mobile talk to an OpenChamber
 * server that owns the queue; VS Code has no server of its own, so the
 * extension UI keeps the local fallback queue.
 */
export const isServerOwnedMessageQueue = (target?: Pick<MessageQueueTarget, 'sessionId'> | null): boolean => (
    !isVSCodeRuntime() && (!target || !isNativeSessionId(target.sessionId))
);

export type NewQueuedMessage =
    Omit<QueuedMessage, 'id' | 'messageId' | 'createdAt' | 'status' | 'claim' | 'deliveryOwner'> & { status?: QueuedMessageStatus };

/**
 * "Run as goal" captured with a queued message: the goal starts when this
 * message is delivered, never with whichever message happens to go out first.
 * `objective` is present only when the arming flow supplied one (the plan
 * flow); otherwise the delivered text is the objective.
 */
export interface QueuedMessageGoal {
    objective?: string;
    tokenBudget: number | null;
}

/**
 * Context captured with a queued message: whatever the composer had attached
 * when the message was queued. It leaves the composer with the message, so
 * delivery carries it and editing the message brings it back.
 */
export type QueuedContextPart =
    | {
        /** An attached context item: a draft chip or a linked issue/PR. Restored on edit. */
        kind: 'context';
        text: string;
        metadata: ContextPartMetadata;
        /**
         * Delivered as its own synthetic part right before this one. Nothing writes it any
         * more (attached PRs no longer carry review instructions); messages queued before
         * that still do, and are delivered as they were captured.
         */
        instructions?: string;
    }
    | {
        /** Derived from the message text (the skill instruction); re-derived when the text is sent again, so never restored. */
        kind: 'instruction';
        text: string;
    }
    | {
        /** Handed to the composer by another surface (conflict resolution); restored as pending on edit. */
        kind: 'synthetic';
        text: string;
        id?: string;
    };
export type MessageQueueTarget = {
    runtimeKey: string;
    directory: string;
    sessionId: string;
};

export type MessageQueueIdentity = string | MessageQueueTarget;

export const createMessageQueueTarget = (
    sessionId: string,
    directory: string | null | undefined,
    runtimeKey: string = getRuntimeKey(),
): MessageQueueTarget | null => {
    const normalizedDirectory = normalizePath(directory);
    if (!runtimeKey || !normalizedDirectory || !sessionId) return null;
    return { runtimeKey, directory: normalizedDirectory, sessionId };
};

export const getMessageQueueKey = (target: MessageQueueTarget): string =>
    `${target.runtimeKey}\n${target.directory}\n${target.sessionId}`;

export const parseMessageQueueKey = (key: string): MessageQueueTarget | null => {
    const [runtimeKey, directory, ...sessionParts] = key.split('\n');
    return createMessageQueueTarget(sessionParts.join('\n'), directory, runtimeKey);
};

const getQueueKey = (identity: MessageQueueIdentity): string => (
    typeof identity === 'string' ? identity : getMessageQueueKey(identity)
);

const getQueueSessionId = (identity: MessageQueueIdentity): string => (
    typeof identity === 'string' ? identity : identity.sessionId
);

type QueueClaimHandle = {
    claimId: string;
    item: QueuedMessage & { messageId: string };
    context: MessageQueueRuntimeContext;
};

export type MessageQueueRuntimeContext = {
    runtimeKey: string;
    generation: number;
};

export type PendingQueueItem = { itemId: Promise<string | null>; isCurrent: () => boolean };
export type PendingQueueDrag = { id: string; item: PendingQueueItem };

interface MessageQueueActions {
    initialize: () => Promise<void>;
    watchSession: (identity: MessageQueueIdentity) => () => void;
    refreshSession: (identity: MessageQueueIdentity) => Promise<void>;
    addToQueue: (
        identity: MessageQueueIdentity,
        message: NewQueuedMessage,
    ) => Promise<QueuedMessage>;
    capturePendingQueueItem: (target: MessageQueueTarget, messageId: string, signal?: AbortSignal) => PendingQueueItem | undefined;
    removeFromQueue: (identity: MessageQueueIdentity, messageId: string) => void;
    setQueuedStatus: (identity: MessageQueueIdentity, messageId: string, status: QueuedMessageStatus) => void;
    reorderQueue: (identity: MessageQueueIdentity, fromId: string, toId: string, drag?: PendingQueueDrag) => void;
    popToInput: (identity: MessageQueueIdentity, messageId: string, signal?: AbortSignal) => QueuedMessage | null | Promise<QueuedMessage | null>;
    clearQueue: (identity: MessageQueueIdentity) => void;
    clearAllQueues: () => void;
    locateQueuedMessage: (target: MessageQueueTarget, messageId: string) => MessageQueueTarget;
    setFollowUpBehavior: (behavior: FollowUpBehavior) => void;
    getQueueForSession: (sessionId: string) => QueuedMessage[];
    getQueueForTarget: (target: MessageQueueTarget) => QueuedMessage[];
    claim: (identity: MessageQueueIdentity, itemId: string, mode: 'manual' | 'auto') => Promise<QueueClaimHandle | null>;
    complete: (identity: MessageQueueIdentity, itemId: string, claimId: string, context?: MessageQueueRuntimeContext) => Promise<boolean>;
    release: (
        identity: MessageQueueIdentity,
        itemId: string,
        claimId: string,
        status: QueuedMessageStatus,
        context?: MessageQueueRuntimeContext,
    ) => Promise<boolean>;
    handleRevisionHint: (
        scopeToken: string,
        revision: number,
        context?: MessageQueueRuntimeContext,
        reset?: boolean,
    ) => void;
    handleTransportReady: (context?: MessageQueueRuntimeContext) => void;
    dropSession: (sessionId: string, context?: MessageQueueRuntimeContext) => void;
    switchRuntime: (runtimeKey: string) => void;
    /** Drops the local projection only (the session is gone); never a server call. */
    forgetQueue: (identity: MessageQueueIdentity) => void;
    /** Re-read the authoritative queues for the active runtime. */
    hydrate: () => Promise<void>;
    /** Re-read after an event-stream gap. */
    resync: () => Promise<void>;
    refreshSpaceQueue: (spaceId: string) => Promise<void>;
    refreshUpstreamQueue: (owner: UpstreamKey) => Promise<void>;
    /** Removes the messages the composer is about to send itself and returns them in full. */
    takeForSend: (identity: MessageQueueIdentity, messageId?: string, pending?: PendingQueueItem) => Promise<QueuedMessage[]>;
    sendServerItem: ReturnType<typeof createMessageQueueServer>['sendNow'];
    applyServerSession: (session: ServerQueueSession, revision: number, expectedRuntimeKey: string, owner?: UpstreamKey) => void;
    followSessionMove: (target: MessageQueueTarget, previousDirectory?: string) => void;
    resetForRuntimeSwitch: (previousRuntimeKey: string | null | undefined) => void;
}

type MessageQueueStore = MessageQueueState & MessageQueueActions;

type QueueLane = {
    key: string;
    identity: MessageQueueIdentity;
    storageId: string;
    runtimeKey: string;
    generation: number;
    sessionId: string;
    baseSnapshot: FollowUpQueueSnapshot | null;
    localItems: FollowUpQueueItem[];
    localRevision: number;
    legacyItemIds: string[];
    pending: PendingOperation[];
    embeddedPending: StoredQueueLane['pending'];
    hintedRevision: number;
    loadedForGeneration: boolean;
    loadInFlight: Promise<void> | null;
    drainInFlight: Promise<void> | null;
    retryDelayMs: number;
    cancelRetry: (() => void) | null;
    refreshScheduled: boolean;
    refreshQueued: boolean;
    resetHinted: boolean;
    visibleItems: FollowUpQueueItem[];
    visibleMessages: QueuedMessage[];
};

type MessageQueueStoreDependencies = {
    serverOwnsQueue: typeof isServerOwnedMessageQueue;
    getAPI: () => FollowUpQueueAPI | null;
    getRuntimeKey: () => string;
    storage: Storage;
    now: () => number;
    createItemId: () => string;
    createMessageId: () => string;
    createMutationId: () => string;
    createClaimId: () => string;
    verifyStorageWrite: (key: string, value: string) => boolean;
    runWithLocalLock: <T>(key: string, task: () => Promise<T> | T) => Promise<T>;
    hasCrossContextLocalLock: () => boolean;
    subscribeStorage: (listener: (key: string, newValue: string | null) => void) => () => void;
    schedule: (callback: () => void) => void;
    scheduleRetry: (callback: () => void, delayMs: number) => () => void;
};

const LANE_STORAGE_PREFIX = 'oc.followUpQueue.v1';
const OUTBOX_STORAGE_PREFIX = 'oc.followUpQueue.outbox.v1';
const SETTINGS_STORAGE_KEY = 'oc.followUpQueue.settings.v1';
const LEGACY_STORAGE_KEY = 'message-queue-store';
const LEGACY_OWNER_KEY = 'oc.followUpQueue.legacyOwner.v1';
const TARGET_OWNER_PREFIX = 'oc.followUpQueue.targetOwner.v1';
const LOCAL_SCOPE_TOKEN = '0'.repeat(64);
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

const normalizeRuntimeKey = (value: string): string => value.trim() || 'default';
const targetOwnerKey = (runtimeKey: string, sessionId: string): string => (
    `${TARGET_OWNER_PREFIX}:${encodeURIComponent(normalizeRuntimeKey(runtimeKey))}:${encodeURIComponent(sessionId)}`
);
const laneStorageKey = (runtimeKey: string, sessionId: string): string => (
    `${LANE_STORAGE_PREFIX}:${encodeURIComponent(normalizeRuntimeKey(runtimeKey))}:${encodeURIComponent(sessionId)}`
);
const laneDeletionKey = (runtimeKey: string, sessionId: string): string => (
    `${laneStorageKey(runtimeKey, sessionId)}:deleted`
);
const outboxStoragePrefix = (runtimeKey: string, sessionId: string): string => (
    `${OUTBOX_STORAGE_PREFIX}:${encodeURIComponent(normalizeRuntimeKey(runtimeKey))}:${encodeURIComponent(sessionId)}:`
);
const outboxStorageKey = (runtimeKey: string, sessionId: string, clientMutationId: string): string => (
    `${outboxStoragePrefix(runtimeKey, sessionId)}${encodeURIComponent(clientMutationId)}`
);

const randomId = (prefix: string): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `${prefix}-${crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const getQueueStorage = (): Storage => {
    if (typeof window !== 'undefined') {
        try {
            return window.localStorage;
        } catch {
            // Non-browser tests and restricted webviews use the safe fallback.
        }
    }
    return getSafeStorage();
};

const defaultDependencies: MessageQueueStoreDependencies = {
    serverOwnsQueue: isServerOwnedMessageQueue,
    getAPI: () => getRegisteredRuntimeAPIs()?.followUpQueue ?? null,
    getRuntimeKey,
    storage: getQueueStorage(),
    now: Date.now,
    createItemId: () => randomId('queue'),
    createMessageId: () => createOpenCodeIdentifier('msg'),
    createMutationId: () => randomId('follow-up'),
    createClaimId: () => randomId('claim'),
    verifyStorageWrite: (key, value) => {
        if (typeof window === 'undefined') return true;
        try {
            return window.localStorage.getItem(key) === value;
        } catch {
            return false;
        }
    },
    runWithLocalLock: async (key, task) => {
        if (typeof navigator !== 'undefined' && navigator.locks?.request) {
            return navigator.locks.request(`openchamber:follow-up-queue:${key}`, task);
        }
        return task();
    },
    hasCrossContextLocalLock: () => Boolean(
        typeof navigator !== 'undefined' && navigator.locks?.request
    ),
    subscribeStorage: (listener) => {
        if (typeof window === 'undefined') return () => {};
        let localStorage: Storage;
        try {
            localStorage = window.localStorage;
        } catch {
            return () => {};
        }
        const onStorage = (event: StorageEvent) => {
            if (event.storageArea !== localStorage || !event.key) return;
            listener(event.key, event.newValue);
        };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    },
    schedule: (callback) => queueMicrotask(callback),
    scheduleRetry: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => clearTimeout(timer);
    },
};

const isAbortError = (error: unknown): boolean => (
    error instanceof DOMException && error.name === 'AbortError'
    || (isRecord(error) && error.name === 'AbortError')
);

const cloneAttachmentDTO = (attachment: FollowUpQueueAttachment): FollowUpQueueAttachment => ({ ...attachment });

const toAttachmentDTO = (attachment: AttachedFile): FollowUpQueueAttachment => ({
    id: attachment.id,
    dataUrl: attachment.dataUrl,
    mimeType: attachment.mimeType,
    filename: attachment.filename,
    size: attachment.size,
    source: attachment.source,
    ...(attachment.serverPath !== undefined ? { serverPath: attachment.serverPath } : {}),
    ...(attachment.vscodePath !== undefined ? { vscodePath: attachment.vscodePath } : {}),
    ...(attachment.vscodeSource !== undefined ? { vscodeSource: attachment.vscodeSource } : {}),
});

const toFollowUpSendConfig = (sendConfig: QueuedMessageSendConfig): FollowUpQueueSendConfig => {
    const { keepSessionModel: _keepSessionModel, keepSessionAgent: _keepSessionAgent, ...rest } = sendConfig;
    void _keepSessionModel;
    void _keepSessionAgent;
    return rest;
};

const createPlaceholderFile = (attachment: FollowUpQueueAttachment): File => {
    if (typeof File === 'function') return new File([], attachment.filename, { type: attachment.mimeType });
    return {
        name: attachment.filename,
        type: attachment.mimeType,
        size: 0,
        lastModified: 0,
    } as File;
};

const toAttachedFile = (attachment: FollowUpQueueAttachment): AttachedFile => ({
    ...cloneAttachmentDTO(attachment),
    file: createPlaceholderFile(attachment),
});

const toQueuedAdditionalPart = (part: FollowUpQueueAdditionalPart): QueuedAdditionalPart => {
    const { attachments, ...rest } = part;
    const queued: QueuedAdditionalPart = { ...rest };
    if (attachments) queued.attachments = attachments.map(toAttachedFile);
    return queued;
};

const toAdditionalPartDTO = (part: QueuedAdditionalPart): FollowUpQueueAdditionalPart => {
    const { attachments, ...rest } = part;
    const dto: FollowUpQueueAdditionalPart = { ...rest };
    if (attachments) dto.attachments = attachments.map(toAttachmentDTO);
    return dto;
};

const toQueuedMessage = (item: FollowUpQueueItem): QueuedMessage => {
    const { attachments, additionalParts, ...rest } = item;
    return {
        ...rest,
        ...(attachments ? {
            attachments: attachments.map(toAttachedFile),
        } : {}),
        ...(additionalParts ? {
            additionalParts: additionalParts.map(toQueuedAdditionalPart),
        } : {}),
        ...(item.sendConfig ? { sendConfig: structuredClone(item.sendConfig) } : {}),
        ...(item.claim ? { claim: { ...item.claim } } : {}),
    };
};

const itemListsEqual = (left: FollowUpQueueItem[], right: FollowUpQueueItem[]): boolean => (
    left === right
    || (left.length === right.length && left.every((item, index) => followUpQueueItemsEqual(item, right[index])))
);

const assignedMessageIdsMatch = (left: string | null, right: string | null): boolean => (
    left !== null && right !== null && left === right
);

const readLegacyEnvelope = (storage: Storage): Record<string, unknown> | null => {
    try {
        const value = JSON.parse(storage.getItem(LEGACY_STORAGE_KEY) ?? 'null') as unknown;
        if (!isRecord(value) || !isRecord(value.state)) return null;
        return value;
    } catch {
        return null;
    }
};

const readInitialFollowUpBehavior = (storage: Storage): FollowUpBehavior => {
    try {
        const settings = JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY) ?? 'null') as unknown;
        if (isRecord(settings)) return normalizeFollowUpBehavior(settings.followUpBehavior);
    } catch {
        // Fall through to the concrete legacy persisted consumer.
    }
    const legacy = readLegacyEnvelope(storage)?.state;
    if (!isRecord(legacy)) return DEFAULT_FOLLOW_UP_BEHAVIOR;
    return normalizeFollowUpBehavior(legacy.followUpBehavior, legacy.queueModeEnabled as boolean | null | undefined);
};

const toLegacyAttachment = (value: unknown): FollowUpQueueAttachment | null => {
    if (!isRecord(value)) return null;
    const attachment = {
        id: value.id,
        dataUrl: value.dataUrl,
        mimeType: value.mimeType,
        filename: value.filename,
        size: value.size,
        source: value.source,
        ...(value.serverPath !== undefined ? { serverPath: value.serverPath } : {}),
        ...(value.vscodePath !== undefined ? { vscodePath: value.vscodePath } : {}),
        ...(value.vscodeSource !== undefined ? { vscodeSource: value.vscodeSource } : {}),
    };
    try {
        const parsed = parseFollowUpQueueItem({
            id: 'attachment-probe-item',
            messageId: 'attachment-probe-message',
            content: '',
            attachments: [attachment],
            createdAt: 0,
            status: 'staged',
        });
        return parsed.attachments?.[0] ?? null;
    } catch {
        return null;
    }
};

const runtimeChangedError = (): Error => new Error('Follow-up queue operation cancelled because the runtime changed');

export const createMessageQueueStore = (
    overrides: Partial<MessageQueueStoreDependencies> = {},
) => {
    const dependencies = { ...defaultDependencies, ...overrides };
    const startupRuntimeKey = normalizeRuntimeKey(dependencies.getRuntimeKey());
    const lanes = new Map<string, QueueLane>();
    const watchCounts = new Map<string, number>();
    const watchIdentities = new Map<string, MessageQueueIdentity>();
    const canonicalTargetOwners = new Map<string, string>();
    let activeController = new AbortController();
    let runtimeSupported: boolean | null = dependencies.getAPI()?.supported === false ? false : null;
    let outboxSequence = 0;
    let settleUnsupportedInFlight: Promise<void> | null = null;
    let handleStorageChange: (key: string, newValue: string | null) => void = () => {};

    const useStore = create<MessageQueueStore>((set, get) => {
        const locateQueuedMessage = (target: MessageQueueTarget, messageId: string): MessageQueueTarget => {
            const { queuedMessages, sendingIds } = get();
            for (const key of new Set([...Object.keys(queuedMessages), ...Object.keys(sendingIds)])) {
                const parsed = parseMessageQueueKey(key);
                if (parsed?.runtimeKey !== target.runtimeKey || parsed.sessionId !== target.sessionId) continue;
                if (queuedMessages[key]?.some((message) => message.id === messageId) || sendingIds[key]?.includes(messageId)) return parsed;
            }
            return target;
        };
        const server = createMessageQueueServer({
            read: get,
            update: set,
            runtimeKey: dependencies.getRuntimeKey,
            generateId: dependencies.createItemId,
            locateQueuedMessage,
            legacyItems: (runtimeKey) => {
                const envelope = readLegacyEnvelope(dependencies.storage);
                const state = envelope?.state;
                if (!isRecord(state) || !isRecord(state.queuedMessages)) return [];
                return Object.entries(state.queuedMessages).flatMap(([key, value]) => {
                    const target = parseMessageQueueKey(key);
                    if (target?.runtimeKey !== runtimeKey || !dependencies.serverOwnsQueue(target) || !Array.isArray(value)) return [];
                    return value.flatMap((raw) => {
                        const item = readLegacyServerQueueItem(raw);
                        if (!item) return [];
                        const retire = () => {
                            const latest = readLegacyEnvelope(dependencies.storage);
                            const latestState = latest?.state;
                            if (!latest || !isRecord(latestState) || !isRecord(latestState.queuedMessages)) return;
                            const queue = latestState.queuedMessages[key];
                            if (!Array.isArray(queue)) return;
                            const saved = JSON.stringify(raw);
                            const queuedMessages = { ...latestState.queuedMessages, [key]: queue.filter((entry) => JSON.stringify(entry) !== saved) };
                            dependencies.storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ ...latest, state: { ...latestState, queuedMessages } }));
                        };
                        return [{ target, item, retire }];
                    });
                });
            },
        });
        const isServerTarget = (identity: MessageQueueIdentity): identity is MessageQueueTarget => (
            typeof identity !== 'string' && dependencies.serverOwnsQueue(identity)
        );
        const isServerItem = (identity: MessageQueueIdentity, itemId: string): boolean => (
            !!get().queuedMessages[getQueueKey(identity)]?.some((item) => item.id === itemId && item.deliveryOwner === 'server')
        );
        const contextIsCurrent = (context: MessageQueueRuntimeContext): boolean => (
            get().runtimeKey === context.runtimeKey
            && get().generation === context.generation
            && normalizeRuntimeKey(dependencies.getRuntimeKey()) === context.runtimeKey
        );

        const laneIsCurrent = (lane: QueueLane): boolean => (
            lanes.get(lane.key) === lane
            && contextIsCurrent({ runtimeKey: lane.runtimeKey, generation: lane.generation })
        );

        const identityIsCurrent = (identity: MessageQueueIdentity): boolean => (
            typeof identity === 'string'
            || normalizeRuntimeKey(identity.runtimeKey) === get().runtimeKey
        );

        const persistLane = (lane: QueueLane): boolean => {
            const stored: StoredQueueLane = {
                version: 1,
                baseSnapshot: lane.baseSnapshot,
                localItems: lane.localItems,
                localRevision: lane.localRevision,
                legacyItemIds: lane.legacyItemIds,
                pending: lane.embeddedPending,
            };
            try {
                const key = laneStorageKey(lane.runtimeKey, lane.storageId);
                if (dependencies.storage.getItem(laneDeletionKey(lane.runtimeKey, lane.storageId)) === '1') {
                    return false;
                }
                const serialized = JSON.stringify(stored);
                dependencies.storage.setItem(key, serialized);
                if (dependencies.verifyStorageWrite(key, serialized)) return true;
                return false;
            } catch {
                return false;
            }
        };

        const persistOutboxEntry = (lane: QueueLane, entry: PendingOperation): boolean => {
            const key = outboxStorageKey(lane.runtimeKey, lane.storageId, entry.clientMutationId);
            const serialized = JSON.stringify({
                version: 1,
                clientMutationId: entry.clientMutationId,
                operation: entry.operation,
                projectionNow: entry.projectionNow,
                outboxOrder: entry.outboxOrder,
                ...(entry.claimExpiresAt !== undefined ? { claimExpiresAt: entry.claimExpiresAt } : {}),
            });
            try {
                if (dependencies.storage.getItem(laneDeletionKey(lane.runtimeKey, lane.storageId)) === '1') {
                    return false;
                }
                dependencies.storage.setItem(key, serialized);
                if (dependencies.verifyStorageWrite(key, serialized)) return true;
                dependencies.storage.removeItem(key);
                return false;
            } catch {
                try {
                    dependencies.storage.removeItem(key);
                } catch {
                    // The caller still fails closed instead of accepting an unverified outbox.
                }
                return false;
            }
        };

        const removeOutboxEntry = (lane: QueueLane, clientMutationId: string): void => {
            try {
                dependencies.storage.removeItem(outboxStorageKey(
                    lane.runtimeKey,
                    lane.storageId,
                    clientMutationId,
                ));
            } catch {
                // A restart may replay the same mutation ID, which the host deduplicates.
            }
        };

        const readOutboxEntries = (runtimeKey: string, sessionId: string): PendingOperation[] => {
            const prefix = outboxStoragePrefix(runtimeKey, sessionId);
            const entries: PendingOperation[] = [];
            const seen = new Set<string>();
            try {
                const keys = Array.from(
                    { length: dependencies.storage.length },
                    (_, index) => dependencies.storage.key(index),
                ).filter((key): key is string => Boolean(key?.startsWith(prefix))).sort();
                for (const key of keys) {
                    const entry = parseStoredOutboxEntry(dependencies.storage.getItem(key));
                    if (!entry || seen.has(entry.clientMutationId)) continue;
                    seen.add(entry.clientMutationId);
                    entries.push(entry);
                    outboxSequence = Math.max(outboxSequence, entry.outboxOrder);
                }
            } catch {
                // Readable entries remain available on the next initialization attempt.
            }
            return entries.sort((left, right) => (
                left.projectionNow - right.projectionNow
                || left.outboxOrder - right.outboxOrder
                || left.clientMutationId.localeCompare(right.clientMutationId)
            ));
        };

        const removeSessionOutbox = (runtimeKey: string, sessionId: string): void => {
            const prefix = outboxStoragePrefix(runtimeKey, sessionId);
            try {
                const keys = Array.from(
                    { length: dependencies.storage.length },
                    (_, index) => dependencies.storage.key(index),
                ).filter((key): key is string => Boolean(key?.startsWith(prefix)));
                for (const key of keys) dependencies.storage.removeItem(key);
            } catch {
                // The deletion tombstone prevents any surviving entry from being replayed.
            }
        };

        const readLegacyItems = (lane: QueueLane): FollowUpQueueItem[] => {
            const envelope = readLegacyEnvelope(dependencies.storage);
            const state = envelope?.state;
            if (!isRecord(state) || !isRecord(state.queuedMessages)) return [];
            const explicit = typeof lane.identity !== 'string' ? state.queuedMessages[lane.key] : undefined;
            const scoped = Array.isArray(explicit) && !dependencies.serverOwnsQueue(
                typeof lane.identity === 'string' ? null : lane.identity,
            );
            if (!scoped && lane.runtimeKey !== startupRuntimeKey) return [];
            let owner: string | null = null;
            try {
                owner = dependencies.storage.getItem(LEGACY_OWNER_KEY);
                if (!owner) {
                    dependencies.storage.setItem(LEGACY_OWNER_KEY, startupRuntimeKey);
                    owner = startupRuntimeKey;
                }
            } catch {
                return [];
            }
            if (!scoped && owner !== startupRuntimeKey) return [];
            const rawItems = scoped ? explicit : state.queuedMessages[lane.sessionId];
            if (!Array.isArray(rawItems)) return [];

            const items: FollowUpQueueItem[] = [];
            const seenIds = new Set<string>();
            const seenMessageIds = new Set<string>();
            for (const raw of rawItems) {
                if (!isRecord(raw) || typeof raw.content !== 'string') continue;
                const attachments = Array.isArray(raw.attachments)
                    ? raw.attachments.map(toLegacyAttachment).filter((entry): entry is FollowUpQueueAttachment => entry !== null)
                    : undefined;
                const id = typeof raw.id === 'string' && raw.id ? raw.id : dependencies.createItemId();
                const messageId = typeof raw.messageId === 'string' && raw.messageId
                    ? raw.messageId
                    : dependencies.createMessageId();
                if (seenIds.has(id) || seenMessageIds.has(messageId)) continue;
                const candidate = {
                    id,
                    messageId,
                    content: typeof raw.text === 'string' ? raw.text : raw.content,
                    ...(attachments && attachments.length > 0 ? { attachments } : {}),
                    ...(Array.isArray(raw.additionalParts) ? { additionalParts: raw.additionalParts } : {}),
                    ...(raw.agentMentionName !== undefined ? { agentMentionName: raw.agentMentionName } : {}),
                    createdAt: Number.isSafeInteger(raw.createdAt) && Number(raw.createdAt) >= 0
                        ? Number(raw.createdAt)
                        : dependencies.now(),
                    status: raw.status === 'queued' ? 'queued' : 'staged',
                    ...(isRecord(raw.sendConfig) ? { sendConfig: raw.sendConfig } : {}),
                };
                try {
                    const item = parseFollowUpQueueItem(candidate, { allowClaim: false });
                    seenIds.add(item.id);
                    if (item.messageId !== null) seenMessageIds.add(item.messageId);
                    items.push(item);
                } catch {
                    // Invalid legacy data remains in its original key and is never deleted.
                }
            }
            return items;
        };

        const removeLegacySession = (sessionId: string, scopedKey?: string): void => {
            const envelope = readLegacyEnvelope(dependencies.storage);
            const state = envelope?.state;
            if (!envelope || !isRecord(state) || !isRecord(state.queuedMessages)) return;
            const queues = { ...state.queuedMessages };
            delete queues[sessionId];
            if (scopedKey) delete queues[scopedKey];
            try {
                dependencies.storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({
                    ...envelope,
                    state: { ...state, queuedMessages: queues },
                }));
            } catch {
                // The runtime-scoped cache remains authoritative for retry.
            }
        };

        const removeConfirmedLegacySession = (lane: QueueLane): void => {
            removeLegacySession(lane.sessionId, typeof lane.identity !== 'string' ? lane.key : undefined);
        };

        const deriveSnapshot = (lane: QueueLane): FollowUpQueueSnapshot => {
            let snapshot: FollowUpQueueSnapshot = lane.baseSnapshot ?? {
                scopeToken: LOCAL_SCOPE_TOKEN,
                revision: lane.localRevision,
                items: [],
            };
            if (lane.localItems.length > 0) {
                for (const item of lane.localItems) {
                    try {
                        snapshot = applyFollowUpQueueOperation(snapshot, { type: 'add', item }).snapshot;
                    } catch {
                        // Host identity wins while conflicting local migration data stays persisted.
                    }
                }
            }
            for (const pending of lane.pending) {
                try {
                    snapshot = applyFollowUpQueueOperation(snapshot, pending.operation, {
                        now: pending.projectionNow,
                        claimExpiresAt: pending.claimExpiresAt,
                    }).snapshot;
                } catch {
                    // The host will reject an intent that cannot be replayed semantically.
                }
            }
            return snapshot;
        };

        const publishLane = (lane: QueueLane): void => {
            if (!laneIsCurrent(lane)) return;
            const nextItems = deriveSnapshot(lane).items;
            if (itemListsEqual(lane.visibleItems, nextItems)) return;
            lane.visibleItems = nextItems;
            lane.visibleMessages = nextItems.map(toQueuedMessage);
            set((state) => {
                const hosted = (state.queuedMessages[lane.key] ?? []).filter((item) => item.deliveryOwner === 'server');
                return {
                    queuedMessages: {
                        ...state.queuedMessages,
                        [lane.key]: hosted.length ? [...lane.visibleMessages, ...hosted] : lane.visibleMessages,
                    },
                };
            });
        };

        const adoptLegacyItems = (lane: QueueLane): void => {
            if (lane.legacyItemIds.length > 0) return;
            const legacyItems = readLegacyItems(lane);
            if (legacyItems.length === 0) return;
            const knownIds = new Set([
                ...lane.localItems.map((item) => item.id),
                ...(lane.baseSnapshot?.items.map((item) => item.id) ?? []),
                ...lane.pending.flatMap((entry) => entry.operation.type === 'add' ? [entry.operation.item.id] : []),
            ]);
            const adopted = legacyItems.filter((item) => !knownIds.has(item.id));
            lane.localItems.push(...adopted);
            lane.legacyItemIds = legacyItems.map((item) => item.id);
            persistLane(lane);
        };

        const createLane = (identity: MessageQueueIdentity): QueueLane => {
            const runtimeKey = get().runtimeKey;
            if (typeof identity !== 'string' && normalizeRuntimeKey(identity.runtimeKey) !== runtimeKey) {
                throw runtimeChangedError();
            }
            const key = getQueueKey(identity);
            const sessionId = getQueueSessionId(identity);
            let storageId = sessionId;
            if (typeof identity !== 'string') {
                const ownerKey = `${runtimeKey}\n${sessionId}`;
                let owner = canonicalTargetOwners.get(ownerKey);
                if (owner === undefined) {
                    try {
                        const persistedOwner = dependencies.storage.getItem(targetOwnerKey(runtimeKey, sessionId));
                        if (persistedOwner) {
                            owner = persistedOwner;
                        } else {
                            dependencies.storage.setItem(targetOwnerKey(runtimeKey, sessionId), key);
                            owner = dependencies.storage.getItem(targetOwnerKey(runtimeKey, sessionId)) ?? key;
                        }
                    } catch {
                        owner = key;
                    }
                    canonicalTargetOwners.set(ownerKey, owner);
                }
                if (owner !== key) storageId = `target:${key}`;
            }
            const deleted = dependencies.storage.getItem(laneDeletionKey(runtimeKey, storageId)) === '1';
            const stored = deleted
                ? null
                : parseStoredLane(dependencies.storage.getItem(laneStorageKey(runtimeKey, storageId)));
            const durablePending = deleted ? [] : readOutboxEntries(runtimeKey, storageId);
            const knownMutationIds = new Set(durablePending.map((entry) => entry.clientMutationId));
            const embeddedPending: StoredQueueLane['pending'] = [];
            const migratedPending: PendingOperation[] = [];
            const lane: QueueLane = {
                key,
                identity,
                storageId,
                runtimeKey,
                generation: get().generation,
                sessionId,
                baseSnapshot: stored?.baseSnapshot ?? null,
                localItems: stored?.localItems ?? [],
                localRevision: stored?.localRevision ?? 0,
                legacyItemIds: stored?.legacyItemIds ?? [],
                pending: durablePending,
                embeddedPending,
                hintedRevision: stored?.baseSnapshot?.revision ?? -1,
                loadedForGeneration: false,
                loadInFlight: null,
                drainInFlight: null,
                retryDelayMs: INITIAL_RETRY_MS,
                cancelRetry: null,
                refreshScheduled: false,
                refreshQueued: false,
                resetHinted: false,
                visibleItems: [],
                visibleMessages: [],
            };
            lanes.set(key, lane);
            if (!deleted) {
                for (const entry of stored?.pending ?? []) {
                    if (knownMutationIds.has(entry.clientMutationId)) continue;
                    const candidate: PendingOperation = {
                        ...entry,
                        outboxOrder: ++outboxSequence,
                        orphaned: true,
                    };
                    migratedPending.push(candidate);
                    if (persistOutboxEntry(lane, candidate)) {
                        knownMutationIds.add(candidate.clientMutationId);
                    } else {
                        embeddedPending.push(entry);
                    }
                }
                lane.pending.push(...migratedPending);
            }
            adoptLegacyItems(lane);
            persistLane(lane);
            return lane;
        };

        const getLane = (identity: MessageQueueIdentity): QueueLane => {
            const key = getQueueKey(identity);
            return lanes.get(key) ?? createLane(identity);
        };

        const cancelRetry = (lane: QueueLane): void => {
            lane.cancelRetry?.();
            lane.cancelRetry = null;
        };

        const clearCurrentSessionLane = (sessionId: string): void => {
            const removedKeys: string[] = [];
            for (const lane of lanes.values()) {
                if (lane.sessionId !== sessionId) continue;
                cancelRetry(lane);
                for (const pending of lane.pending) {
                    pending.reject?.(new Error('Follow-up queue operation cancelled because the session was deleted'));
                }
                lanes.delete(lane.key);
                removedKeys.push(lane.key);
            }
            for (const key of removedKeys) {
                watchCounts.delete(key);
                watchIdentities.delete(key);
            }
            set((state) => {
                const queuedMessages = { ...state.queuedMessages };
                let changed = false;
                for (const [key] of Object.entries(queuedMessages)) {
                    const target = parseMessageQueueKey(key);
                    if (key !== sessionId && target?.sessionId !== sessionId) continue;
                    delete queuedMessages[key];
                    changed = true;
                }
                if (!changed) return state;
                return { queuedMessages };
            });
        };

        const scheduleRetry = (lane: QueueLane): void => {
            if (!laneIsCurrent(lane) || lane.cancelRetry || runtimeSupported === false) return;
            if ((watchCounts.get(lane.key) ?? 0) === 0 && lane.pending.length === 0) return;
            const delayMs = lane.retryDelayMs;
            lane.retryDelayMs = Math.min(lane.retryDelayMs * 2, MAX_RETRY_MS);
            lane.cancelRetry = dependencies.scheduleRetry(() => {
                lane.cancelRetry = null;
                if (!laneIsCurrent(lane)) return;
                void initializeLane(lane);
            }, delayMs);
        };

        const localResult = (
            lane: QueueLane,
            entry: PendingOperation,
        ): FollowUpQueueMutationResult => {
            const before: FollowUpQueueSnapshot = {
                scopeToken: LOCAL_SCOPE_TOKEN,
                revision: lane.localRevision,
                items: lane.localItems,
            };
            const operation = entry.operation;
            const claimedItem = operation.type === 'claim'
                ? before.items.find((item) => item.id === operation.itemId)
                : undefined;
            const applied = applyFollowUpQueueOperation(before, operation, {
                now: entry.projectionNow,
                claimExpiresAt: entry.claimExpiresAt,
                ...(claimedItem?.messageId === null ? { messageId: dependencies.createMessageId() } : {}),
            });
            if (applied.applied) lane.localRevision += 1;
            lane.localItems = applied.snapshot.items;
            return {
                snapshot: { ...applied.snapshot, revision: lane.localRevision },
                applied: applied.applied,
                deduplicated: false,
                mutationRevision: applied.applied ? lane.localRevision : null,
            };
        };

        const applyLocalOperation = (
            lane: QueueLane,
            entry: PendingOperation,
        ): Promise<FollowUpQueueMutationResult> => dependencies.runWithLocalLock(
            laneStorageKey(lane.runtimeKey, lane.storageId),
            async () => {
                if (!laneIsCurrent(lane) || runtimeSupported !== false) throw runtimeChangedError();
                const stored = parseStoredLane(dependencies.storage.getItem(
                    laneStorageKey(lane.runtimeKey, lane.storageId),
                ));
                if (stored && stored.pending.length === 0 && stored.localRevision >= lane.localRevision) {
                    lane.localItems = stored.localItems;
                    lane.localRevision = stored.localRevision;
                }
                const previousItems = lane.localItems;
                const previousRevision = lane.localRevision;
                const result = localResult(lane, entry);
                if (!persistLane(lane)) {
                    lane.localItems = previousItems;
                    lane.localRevision = previousRevision;
                    throw new Error('Failed to persist follow-up queue operation');
                }
                publishLane(lane);
                return result;
            },
        );

        const settleUnsupported = (): Promise<void> => {
            if (settleUnsupportedInFlight) return settleUnsupportedInFlight;
            runtimeSupported = false;
            set({ supported: false });
            const request = (async () => {
                for (const lane of lanes.values()) {
                    if (!laneIsCurrent(lane)) continue;
                    await dependencies.runWithLocalLock(
                        laneStorageKey(lane.runtimeKey, lane.storageId),
                        async () => {
                            if (!laneIsCurrent(lane)) return;
                            cancelRetry(lane);
                            const ownPending = [...lane.pending];
                            const stored = parseStoredLane(dependencies.storage.getItem(
                                laneStorageKey(lane.runtimeKey, lane.storageId),
                            ));
                            if (
                                stored?.baseSnapshot
                                && (!lane.baseSnapshot || stored.baseSnapshot.revision >= lane.baseSnapshot.revision)
                            ) lane.baseSnapshot = stored.baseSnapshot;
                            if (stored && stored.localRevision >= lane.localRevision) {
                                lane.localItems = stored.localItems;
                                lane.localRevision = stored.localRevision;
                            }
                            const durablePending = readOutboxEntries(lane.runtimeKey, lane.storageId);
                            const embeddedPending = (stored?.pending ?? []).map((entry) => ({
                                ...entry,
                                outboxOrder: ++outboxSequence,
                                orphaned: true,
                            }));
                            const pendingById = new Map<string, PendingOperation>();
                            for (const entry of [...durablePending, ...embeddedPending]) {
                                if (!pendingById.has(entry.clientMutationId)) {
                                    pendingById.set(entry.clientMutationId, entry);
                                }
                            }
                            const previous = {
                                baseSnapshot: lane.baseSnapshot,
                                localItems: lane.localItems,
                                localRevision: lane.localRevision,
                                loadedForGeneration: lane.loadedForGeneration,
                                pending: lane.pending,
                                embeddedPending: lane.embeddedPending,
                            };
                            lane.pending = [...pendingById.values()].sort((left, right) => (
                                left.projectionNow - right.projectionNow
                                || left.outboxOrder - right.outboxOrder
                                || left.clientMutationId.localeCompare(right.clientMutationId)
                            ));
                            const projected = deriveSnapshot(lane);
                            lane.baseSnapshot = null;
                            lane.localItems = projected.items;
                            lane.localRevision = Math.max(lane.localRevision, projected.revision);
                            lane.loadedForGeneration = true;
                            lane.pending = [];
                            lane.embeddedPending = [];
                            if (!persistLane(lane)) {
                                lane.baseSnapshot = previous.baseSnapshot;
                                lane.localItems = previous.localItems;
                                lane.localRevision = previous.localRevision;
                                lane.loadedForGeneration = previous.loadedForGeneration;
                                lane.pending = previous.pending;
                                lane.embeddedPending = previous.embeddedPending;
                                publishLane(lane);
                                return;
                            }
                            for (const entry of durablePending) {
                                removeOutboxEntry(lane, entry.clientMutationId);
                            }
                            const result: FollowUpQueueMutationResult = {
                                snapshot: {
                                    scopeToken: LOCAL_SCOPE_TOKEN,
                                    revision: lane.localRevision,
                                    items: lane.localItems,
                                },
                                applied: true,
                                deduplicated: false,
                                mutationRevision: lane.localRevision,
                            };
                            for (const entry of ownPending) entry.resolve?.(result);
                            publishLane(lane);
                        },
                    );
                }
            })();
            settleUnsupportedInFlight = request;
            void request.finally(() => {
                if (settleUnsupportedInFlight === request) settleUnsupportedInFlight = null;
            });
            return request;
        };

        const reconcileLocalItems = (lane: QueueLane, snapshot: FollowUpQueueSnapshot): void => {
            const legacyIds = new Set(lane.legacyItemIds);
            const allLegacyConfirmed = lane.legacyItemIds.length > 0 && lane.legacyItemIds.every((id) => {
                const local = lane.localItems.find((item) => item.id === id);
                const remote = snapshot.items.find((item) => item.id === id);
                return Boolean(local && remote && followUpQueueItemsEqual(local, remote));
            });
            if (allLegacyConfirmed) {
                removeConfirmedLegacySession(lane);
                lane.localItems = lane.localItems.filter((item) => !legacyIds.has(item.id));
                lane.legacyItemIds = [];
            }
            lane.localItems = lane.localItems.filter((local) => {
                if (legacyIds.has(local.id) && !allLegacyConfirmed) return true;
                const remote = snapshot.items.find(
                    (item) => item.id === local.id || assignedMessageIdsMatch(item.messageId, local.messageId),
                );
                return !remote || !followUpQueueItemsEqual(local, remote);
            });
        };

        const ensureLocalAdds = (lane: QueueLane): void => {
            if (runtimeSupported !== true || !lane.baseSnapshot) return;
            const additions: PendingOperation[] = [];
            for (const item of lane.localItems) {
                const remote = lane.baseSnapshot.items.find(
                    (candidate) => candidate.id === item.id || assignedMessageIdsMatch(candidate.messageId, item.messageId),
                );
                if (remote && followUpQueueItemsEqual(remote, item)) continue;
                const alreadyPending = lane.pending.some(
                    (entry) => entry.operation.type === 'add'
                        && (
                            entry.operation.item.id === item.id
                            || assignedMessageIdsMatch(entry.operation.item.messageId, item.messageId)
                        ),
                );
                if (alreadyPending) continue;
                additions.push({
                    clientMutationId: dependencies.createMutationId(),
                    operation: { type: 'add', item },
                    projectionNow: dependencies.now(),
                    outboxOrder: ++outboxSequence,
                    orphaned: true,
                });
            }
            if (additions.length > 0) {
                const persisted = additions.filter((entry) => persistOutboxEntry(lane, entry));
                lane.pending = [...persisted, ...lane.pending];
                persistLane(lane);
                publishLane(lane);
            }
        };

        const installSnapshot = (
            lane: QueueLane,
            snapshot: FollowUpQueueSnapshot,
            options: { allowRevisionReset?: boolean } = {},
        ): boolean => {
            if (!laneIsCurrent(lane)) return false;
            const isOlderRevision = Boolean(
                lane.baseSnapshot
                && snapshot.revision < lane.baseSnapshot.revision
            );
            if (isOlderRevision && !options.allowRevisionReset) return false;
            lane.baseSnapshot = snapshot;
            lane.loadedForGeneration = true;
            lane.hintedRevision = isOlderRevision
                ? snapshot.revision
                : Math.max(lane.hintedRevision, snapshot.revision);
            lane.retryDelayMs = INITIAL_RETRY_MS;
            cancelRetry(lane);
            reconcileLocalItems(lane, snapshot);
            persistLane(lane);
            publishLane(lane);
            return true;
        };

        const refreshLane = async (lane: QueueLane): Promise<void> => {
            if (lane.loadInFlight) {
                lane.refreshQueued = true;
                return lane.loadInFlight;
            }
            if (!laneIsCurrent(lane)) return;
            const api = dependencies.getAPI();
            if (!api) return;
            if (!api.supported) {
                await settleUnsupported();
                return;
            }
            const context = { runtimeKey: lane.runtimeKey, generation: lane.generation };
            const allowRevisionReset = !lane.loadedForGeneration || lane.resetHinted;
            lane.resetHinted = false;
            const request = (async () => {
                try {
                    const snapshot = await api.load(lane.sessionId, {
                        signal: activeController.signal,
                        expectedRuntimeKey: lane.runtimeKey,
                    });
                    if (!contextIsCurrent(context) || !laneIsCurrent(lane)) return;
                    if (!snapshot) {
                        await settleUnsupported();
                        return;
                    }
                    runtimeSupported = true;
                    set({ supported: true });
                    installSnapshot(lane, snapshot, { allowRevisionReset });
                    ensureLocalAdds(lane);
                    if (snapshot.revision < lane.hintedRevision) scheduleRetry(lane);
                } catch (error) {
                    if (!contextIsCurrent(context) || !laneIsCurrent(lane) || isAbortError(error)) return;
                    if (error instanceof FollowUpQueueUnsupportedError) {
                        await settleUnsupported();
                        return;
                    }
                    scheduleRetry(lane);
                }
            })();
            lane.loadInFlight = request;
            await request.finally(() => {
                if (lane.loadInFlight === request) lane.loadInFlight = null;
                if (lane.refreshQueued && laneIsCurrent(lane)) {
                    lane.refreshQueued = false;
                    void refreshLane(lane);
                }
            });
        };

        const removePending = (lane: QueueLane, entry: PendingOperation): boolean => {
            const index = lane.pending.indexOf(entry);
            if (index < 0) return false;
            lane.pending.splice(index, 1);
            lane.embeddedPending = lane.embeddedPending.filter(
                (candidate) => candidate.clientMutationId !== entry.clientMutationId,
            );
            removeOutboxEntry(lane, entry.clientMutationId);
            persistLane(lane);
            publishLane(lane);
            return true;
        };

        const enqueueOrphanRelease = (lane: QueueLane, entry: PendingOperation, result: FollowUpQueueMutationResult): void => {
            if (!entry.orphaned || entry.operation.type !== 'claim') return;
            const operation = entry.operation;
            const item = result.snapshot.items.find((candidate) => candidate.id === operation.itemId);
            if (item?.claim?.id !== operation.claimId) return;
            const release: PendingOperation = {
                clientMutationId: dependencies.createMutationId(),
                operation: {
                    type: 'release',
                    itemId: item.id,
                    claimId: operation.claimId,
                    status: item.status,
                },
                projectionNow: dependencies.now(),
                outboxOrder: ++outboxSequence,
                orphaned: true,
            };
            if (persistOutboxEntry(lane, release)) lane.pending.unshift(release);
        };

        const drainLane = async (lane: QueueLane): Promise<void> => {
            if (lane.drainInFlight) return lane.drainInFlight;
            const request = (async () => {
                let conflictCount = 0;
                while (lane.pending.length > 0 && laneIsCurrent(lane)) {
                    if (runtimeSupported === false) return;
                    if (!lane.baseSnapshot) {
                        await refreshLane(lane);
                        if (!lane.baseSnapshot || runtimeSupported !== true) return;
                    }
                    const entry = lane.pending[0];
                    const api = dependencies.getAPI();
                    if (!api?.supported) {
                        await settleUnsupported();
                        return;
                    }
                    try {
                        const result = await api.mutate({
                            sessionId: lane.sessionId,
                            baseRevision: lane.baseSnapshot.revision,
                            clientMutationId: entry.clientMutationId,
                            operation: entry.operation,
                        }, {
                            signal: activeController.signal,
                            expectedRuntimeKey: lane.runtimeKey,
                        });
                        if (!laneIsCurrent(lane) || lane.pending[0] !== entry) return;
                        if (!result) {
                            await settleUnsupported();
                            return;
                        }
                        const installed = installSnapshot(lane, result.snapshot);
                        if (!laneIsCurrent(lane)) return;
                        const effectiveResult = installed || !lane.baseSnapshot
                            ? result
                            : { ...result, snapshot: lane.baseSnapshot };
                        const addOperation = entry.operation.type === 'add' ? entry.operation : null;
                        const missingAppliedAdd = addOperation !== null
                            && !effectiveResult.snapshot.items.some((item) => (
                                item.id === addOperation.item.id
                                || assignedMessageIdsMatch(item.messageId, addOperation.item.messageId)
                            ));
                        removePending(lane, entry);
                        if (missingAppliedAdd && addOperation) {
                            lane.localItems = lane.localItems.filter((item) => (
                                item.id !== addOperation.item.id
                                && !assignedMessageIdsMatch(item.messageId, addOperation.item.messageId)
                            ));
                            lane.legacyItemIds = lane.legacyItemIds.filter((id) => id !== addOperation.item.id);
                            persistLane(lane);
                            if (!entry.orphaned) {
                                entry.reject?.(new Error('The host rejected the follow-up because the session is no longer active'));
                            }
                            publishLane(lane);
                            conflictCount = 0;
                            continue;
                        }
                        enqueueOrphanRelease(lane, entry, effectiveResult);
                        entry.resolve?.(effectiveResult);
                        conflictCount = 0;
                        ensureLocalAdds(lane);
                        persistLane(lane);
                        publishLane(lane);
                    } catch (error) {
                        if (!laneIsCurrent(lane) || lane.pending[0] !== entry) return;
                        if (isAbortError(error)) return;
                        if (error instanceof FollowUpQueueUnsupportedError) {
                            await settleUnsupported();
                            return;
                        }
                        if (error instanceof FollowUpQueueConflictError) {
                            installSnapshot(lane, error.latestSnapshot, { allowRevisionReset: true });
                            conflictCount += 1;
                            if (conflictCount < 8) continue;
                            scheduleRetry(lane);
                            return;
                        }
                        if (error instanceof FollowUpQueueRequestError && error.permanent) {
                            removePending(lane, entry);
                            entry.reject?.(error);
                            conflictCount = 0;
                            continue;
                        }
                        scheduleRetry(lane);
                        return;
                    }
                }
            })();
            lane.drainInFlight = request;
            await request.finally(() => {
                if (lane.drainInFlight === request) lane.drainInFlight = null;
            });
        };

        const initializeLane = async (lane: QueueLane): Promise<void> => {
            if (!laneIsCurrent(lane)) return;
            if (runtimeSupported === false) {
                await settleUnsupported();
                publishLane(lane);
                return;
            }
            if (!lane.loadedForGeneration) await refreshLane(lane);
            if (runtimeSupported === true) {
                ensureLocalAdds(lane);
                await drainLane(lane);
            }
        };

        const enqueueOperation = (
            identity: MessageQueueIdentity,
            operation: FollowUpQueueOperation,
        ): Promise<FollowUpQueueMutationResult> => {
            const lane = getLane(identity);
            const projectionNow = dependencies.now();
            const entry: PendingOperation = {
                clientMutationId: dependencies.createMutationId(),
                operation,
                projectionNow,
                outboxOrder: ++outboxSequence,
                ...(operation.type === 'claim' ? {
                    claimExpiresAt: projectionNow + FOLLOW_UP_QUEUE_CLAIM_TTL_MS,
                } : {}),
                orphaned: false,
            };
            applyFollowUpQueueOperation(deriveSnapshot(lane), operation, {
                now: entry.projectionNow,
                claimExpiresAt: entry.claimExpiresAt,
            });

            if (runtimeSupported === false) {
                return settleUnsupported().then(() => applyLocalOperation(lane, entry));
            }

            let resolveEntry!: (result: FollowUpQueueMutationResult) => void;
            let rejectEntry!: (error: Error) => void;
            const completion = new Promise<FollowUpQueueMutationResult>((resolve, reject) => {
                resolveEntry = resolve;
                rejectEntry = reject;
            });
            entry.resolve = resolveEntry;
            entry.reject = rejectEntry;
            if (!persistOutboxEntry(lane, entry)) {
                throw new Error('Failed to persist follow-up queue operation');
            }
            lane.pending.push(entry);
            persistLane(lane);
            publishLane(lane);
            void initializeLane(lane);
            return completion;
        };

        const fireAndPersist = (identity: MessageQueueIdentity, operation: FollowUpQueueOperation): void => {
            void enqueueOperation(identity, operation).catch(() => {});
        };

        const switchRuntime = (runtimeKey: string): void => {
            const normalized = normalizeRuntimeKey(runtimeKey);
            activeController.abort();
            activeController = new AbortController();
            server.reset();
            for (const lane of lanes.values()) {
                cancelRetry(lane);
                for (const pending of lane.pending) pending.reject?.(runtimeChangedError());
            }
            lanes.clear();
            canonicalTargetOwners.clear();
            runtimeSupported = dependencies.getAPI()?.supported === false ? false : null;
            set((state) => ({
                runtimeKey: normalized,
                generation: state.generation + 1,
                supported: runtimeSupported,
                queuedMessages: {},
                sendingIds: {},
            }));
            for (const [key, count] of watchCounts) {
                if (count <= 0) continue;
                const identity = watchIdentities.get(key);
                if (!identity || (typeof identity !== 'string' && identity.runtimeKey !== normalized)) continue;
                const lane = getLane(identity);
                publishLane(lane);
                void initializeLane(lane);
            }
        };

        handleStorageChange = (key, newValue) => {
            if (runtimeSupported !== false) return;
            const deletedLane = [...lanes.values()].find((candidate) => (
                laneIsCurrent(candidate)
                && laneDeletionKey(candidate.runtimeKey, candidate.storageId) === key
            ));
            if (deletedLane && newValue === '1') {
                removeLegacySession(deletedLane.sessionId);
                clearCurrentSessionLane(deletedLane.sessionId);
                return;
            }
            if (newValue === null) return;
            const lane = [...lanes.values()].find((candidate) => (
                laneIsCurrent(candidate)
                && laneStorageKey(candidate.runtimeKey, candidate.storageId) === key
            ));
            if (!lane) return;
            const stored = parseStoredLane(newValue);
            if (!stored || stored.pending.length > 0 || stored.localRevision < lane.localRevision) return;
            lane.localItems = stored.localItems;
            lane.localRevision = stored.localRevision;
            publishLane(lane);
        };

        return {
            queuedMessages: {},
            sendingIds: {},
            quarantinedLegacyMessages: {},
            followUpBehavior: readInitialFollowUpBehavior(dependencies.storage),
            runtimeKey: startupRuntimeKey,
            generation: 0,
            supported: runtimeSupported,

            initialize: async () => {
                const runtimeKey = normalizeRuntimeKey(dependencies.getRuntimeKey());
                if (runtimeKey !== get().runtimeKey) {
                    switchRuntime(runtimeKey);
                    return;
                }
                const work: Promise<void>[] = [];
                for (const [key, count] of watchCounts) {
                    const identity = watchIdentities.get(key);
                    // A watch from a replaced runtime stays registered until its
                    // watcher re-renders. Skipping it keeps one retired entry
                    // from aborting initialization for every current lane.
                    if (count > 0 && identity && identityIsCurrent(identity)) {
                        work.push(initializeLane(getLane(identity)));
                    }
                }
                await Promise.all(work);
            },

            watchSession: (identity) => {
                if (!getQueueSessionId(identity)) return () => {};
                // A watcher renders against the runtime the store published and
                // subscribes one commit later, so the runtime can be replaced in
                // between. That watch has no lane left to observe and the next
                // render re-subscribes against the current runtime, which makes
                // this an expected lifecycle event rather than a caller error.
                if (!identityIsCurrent(identity)) return () => {};
                const key = getQueueKey(identity);
                watchIdentities.set(key, identity);
                watchCounts.set(key, (watchCounts.get(key) ?? 0) + 1);
                const lane = getLane(identity);
                publishLane(lane);
                void initializeLane(lane);
                let active = true;
                return () => {
                    if (!active) return;
                    active = false;
                    const next = Math.max(0, (watchCounts.get(key) ?? 1) - 1);
                    if (next === 0) {
                        watchCounts.delete(key);
                        watchIdentities.delete(key);
                    } else {
                        watchCounts.set(key, next);
                    }
                    const currentLane = lanes.get(key);
                    if (next === 0 && currentLane?.pending.length === 0) cancelRetry(currentLane);
                };
            },

            refreshSession: async (identity) => {
                const lane = getLane(identity);
                await refreshLane(lane);
                if (runtimeSupported === true) await drainLane(lane);
            },

            addToQueue: (identity, message) => {
                if (isServerTarget(identity)) return server.add(identity, message);
                const item = parseFollowUpQueueItem({
                    id: dependencies.createItemId(),
                    messageId: null,
                    content: message.content,
                    ...(message.attachments && message.attachments.length > 0 ? {
                        attachments: message.attachments.map(toAttachmentDTO),
                    } : {}),
                    ...(message.additionalParts && message.additionalParts.length > 0 ? {
                        additionalParts: message.additionalParts.map(toAdditionalPartDTO),
                    } : {}),
                    ...(message.agentMentionName !== undefined ? {
                        agentMentionName: message.agentMentionName,
                    } : {}),
                    createdAt: dependencies.now(),
                    status: message.status ?? 'staged',
                    ...(message.goal ? { goal: message.goal } : {}),
                    ...(message.sendConfig ? { sendConfig: toFollowUpSendConfig(message.sendConfig) } : {}),
                }, { allowClaim: false });
                return enqueueOperation(identity, { type: 'add', item }).then((result) => {
                    const persisted = result.snapshot.items.find((candidate) => candidate.id === item.id);
                    if (!persisted) throw new Error('The host rejected the follow-up');
                    return toQueuedMessage(persisted);
                });
            },

            capturePendingQueueItem: (target, messageId, signal) => (
                isServerTarget(target) ? server.capturePending(target, messageId, signal) : undefined
            ),

            removeFromQueue: (identity, messageId) => {
                if (isServerTarget(identity) && (server.capturePending(identity, messageId) || isServerItem(identity, messageId))) {
                    server.remove(identity, messageId);
                    return;
                }
                fireAndPersist(identity, { type: 'remove', itemId: messageId });
            },

            setQueuedStatus: (identity, messageId, status) => {
                if (isServerItem(identity, messageId)) return;
                fireAndPersist(identity, { type: 'set-status', itemId: messageId, status });
            },

            reorderQueue: (identity, fromId, toId, drag) => {
                if (fromId === toId) return;
                if (isServerTarget(identity) && (drag?.id === fromId || server.capturePending(identity, fromId) || isServerItem(identity, fromId))) {
                    server.reorder(identity, fromId, toId, drag);
                    return;
                }
                if (isServerItem(identity, toId)) return;
                const items = (get().queuedMessages[getQueueKey(identity)] ?? []).filter((item) => item.deliveryOwner !== 'server');
                const fromIndex = items.findIndex((item) => item.id === fromId);
                const toIndex = items.findIndex((item) => item.id === toId);
                if (fromIndex < 0 || toIndex < 0) return;
                const reordered = items.slice();
                const [moved] = reordered.splice(fromIndex, 1);
                reordered.splice(toIndex, 0, moved);
                const movedIndex = reordered.findIndex((item) => item.id === fromId);
                fireAndPersist(identity, {
                    type: 'move',
                    itemId: fromId,
                    beforeId: reordered[movedIndex + 1]?.id ?? null,
                });
            },

            popToInput: (identity, messageId, signal) => {
                if (isServerTarget(identity)) {
                    const pending = server.capturePending(identity, messageId, signal);
                    if (pending || isServerItem(identity, messageId)) {
                        return server.take(identity, messageId, pending).then(([message]) => message ?? null);
                    }
                }
                const message = (get().queuedMessages[getQueueKey(identity)] ?? []).find((item) => item.id === messageId) ?? null;
                if (message) fireAndPersist(identity, { type: 'remove', itemId: messageId });
                return message;
            },

            clearQueue: (identity) => {
                const items = get().queuedMessages[getQueueKey(identity)] ?? [];
                if (isServerTarget(identity)) server.clear(identity);
                for (const item of items) {
                    if (item.deliveryOwner !== 'server') fireAndPersist(identity, { type: 'remove', itemId: item.id });
                }
            },

            clearAllQueues: () => {
                for (const lane of lanes.values()) {
                    for (const item of get().queuedMessages[lane.key] ?? []) {
                        fireAndPersist(lane.identity, { type: 'remove', itemId: item.id });
                    }
                }
            },

            locateQueuedMessage,

            setFollowUpBehavior: (behavior) => {
                set({ followUpBehavior: behavior });
                try {
                    dependencies.storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ followUpBehavior: behavior }));
                } catch {
                    // Desktop settings remain the second persistence authority.
                }
                void updateDesktopSettings({ followUpBehavior: behavior });
            },

            getQueueForSession: (sessionId) => get().queuedMessages[sessionId] ?? [],
            getQueueForTarget: (target) => get().queuedMessages[getMessageQueueKey(target)] ?? [],

            forgetQueue: (identity) => {
                if (typeof identity !== 'string') server.forget(identity);
                const key = getQueueKey(identity);
                set((state) => {
                    const queuedMessages = { ...state.queuedMessages };
                    const sendingIds = { ...state.sendingIds };
                    delete queuedMessages[key];
                    delete sendingIds[key];
                    return { queuedMessages, sendingIds };
                });
            },

            hydrate: async () => {
                const work = [get().initialize()];
                if (dependencies.serverOwnsQueue()) work.push(server.hydrate());
                await Promise.all(work);
            },

            resync: async () => {
                const work = [get().initialize()];
                if (dependencies.serverOwnsQueue()) work.push(server.resync());
                await Promise.all(work);
            },

            refreshSpaceQueue: async (spaceId) => {
                await get().refreshUpstreamQueue(`space:${spaceId}`);
            },

            refreshUpstreamQueue: async (owner) => {
                if (dependencies.serverOwnsQueue()) await server.read(owner).catch(() => undefined);
            },

            sendServerItem: server.sendNow,
            applyServerSession: (session, revision, key, owner) => {
                if (key !== dependencies.getRuntimeKey()) return;
                if (get().runtimeKey !== key) switchRuntime(key);
                server.applySession(session, revision, key, owner);
            },

            takeForSend: async (identity, messageId, pending) => {
                if (isServerTarget(identity)) return server.take(identity, messageId, pending);
                // A local row leaves only under its claim (`sendClaimedFollowUp`), so a
                // composer send never takes one another panel may be delivering.
                return [];
            },

            followSessionMove: (target, previousDirectory) => {
                if (dependencies.serverOwnsQueue(target) || !previousDirectory) return;
                const source = createMessageQueueTarget(target.sessionId, previousDirectory, target.runtimeKey);
                if (!source) return;
                const oldKey = getMessageQueueKey(source);
                const nextKey = getMessageQueueKey(target);
                if (oldKey === nextKey) return;
                const lane = lanes.get(oldKey);
                if (!lane) return;
                canonicalTargetOwners.set(`${target.runtimeKey}\n${target.sessionId}`, nextKey);
                lanes.delete(oldKey);
                lane.key = nextKey;
                lane.identity = target;
                lanes.set(nextKey, lane);
                set((state) => {
                    const queuedMessages = { ...state.queuedMessages, [nextKey]: lane.visibleMessages };
                    delete queuedMessages[oldKey];
                    return { queuedMessages };
                });
            },

            resetForRuntimeSwitch: (previousRuntimeKey) => {
                server.reset(previousRuntimeKey);
                if (!previousRuntimeKey) return;
                set((state) => ({
                    queuedMessages: Object.fromEntries(Object.entries(state.queuedMessages).filter(([key]) => (
                        parseMessageQueueKey(key)?.runtimeKey !== previousRuntimeKey
                    ))),
                    sendingIds: Object.fromEntries(Object.entries(state.sendingIds).filter(([key]) => (
                        parseMessageQueueKey(key)?.runtimeKey !== previousRuntimeKey
                    ))),
                }));
            },

            claim: async (identity, itemId, mode) => {
                const context = { runtimeKey: get().runtimeKey, generation: get().generation };
                if (
                    mode === 'auto'
                    && runtimeSupported === false
                    && !dependencies.hasCrossContextLocalLock()
                ) return null;
                const claimId = dependencies.createClaimId();
                const result = await enqueueOperation(identity, { type: 'claim', itemId, claimId, mode });
                if (!contextIsCurrent(context)) return null;
                const item = result.snapshot.items.find((candidate) => candidate.id === itemId);
                if (item?.claim?.id !== claimId || item.messageId === null) return null;
                return {
                    claimId,
                    item: toQueuedMessage(item) as QueuedMessage & { messageId: string },
                    context,
                };
            },

            complete: async (identity, itemId, claimId, context) => {
                if (context && !contextIsCurrent(context)) return false;
                const result = await enqueueOperation(identity, { type: 'complete', itemId, claimId });
                if (context && !contextIsCurrent(context)) return false;
                return !result.snapshot.items.some((item) => item.id === itemId);
            },

            release: async (identity, itemId, claimId, status, context) => {
                if (context && !contextIsCurrent(context)) return false;
                const result = await enqueueOperation(identity, { type: 'release', itemId, claimId, status });
                if (context && !contextIsCurrent(context)) return false;
                const item = result.snapshot.items.find((candidate) => candidate.id === itemId);
                return Boolean(item && !item.claim && item.status === status);
            },

            handleRevisionHint: (scopeToken, revision, context, reset = false) => {
                if (context && !contextIsCurrent(context)) return;
                if (!/^[\da-f]{64}$/.test(scopeToken) || !Number.isSafeInteger(revision) || revision < 0) return;
                for (const lane of lanes.values()) {
                    if (!laneIsCurrent(lane) || (watchCounts.get(lane.key) ?? 0) === 0) continue;
                    const unknownScope = lane.baseSnapshot === null;
                    if (!unknownScope && lane.baseSnapshot?.scopeToken !== scopeToken) continue;
                    if (!reset && !unknownScope && (lane.baseSnapshot?.revision ?? -1) >= revision) continue;
                    if (reset) {
                        lane.loadedForGeneration = false;
                        lane.hintedRevision = revision;
                        lane.resetHinted = true;
                    }
                    if (unknownScope) {
                        if (lane.loadInFlight) lane.refreshQueued = true;
                    } else if (!reset) {
                        lane.hintedRevision = Math.max(lane.hintedRevision, revision);
                    }
                    if (lane.refreshScheduled) continue;
                    lane.refreshScheduled = true;
                    dependencies.schedule(() => {
                        lane.refreshScheduled = false;
                        if (!laneIsCurrent(lane)) return;
                        if (
                            lane.baseSnapshot
                            && lane.baseSnapshot.scopeToken === scopeToken
                            && lane.baseSnapshot.revision >= lane.hintedRevision
                            && !lane.resetHinted
                        ) return;
                        void refreshLane(lane).then(() => {
                            if (!laneIsCurrent(lane) || lane.pending.length === 0) return;
                            void drainLane(lane);
                        });
                    });
                }
            },

            handleTransportReady: (context) => {
                if (context && !contextIsCurrent(context)) return;
                const api = dependencies.getAPI();
                if (!api) return;
                if (!api.supported) {
                    void settleUnsupported();
                    return;
                }
                runtimeSupported = null;
                set({ supported: null });
                for (const lane of lanes.values()) {
                    if (!laneIsCurrent(lane)) continue;
                    cancelRetry(lane);
                    lane.retryDelayMs = INITIAL_RETRY_MS;
                    lane.loadedForGeneration = false;
                    if ((watchCounts.get(lane.key) ?? 0) > 0 || lane.pending.length > 0 || lane.localItems.length > 0) {
                        void initializeLane(lane);
                    }
                }
            },

            dropSession: (sessionId, context) => {
                const runtimeKey = context?.runtimeKey ?? get().runtimeKey;
                const storageIds = new Set([sessionId]);
                for (const lane of lanes.values()) {
                    if (lane.runtimeKey === runtimeKey && lane.sessionId === sessionId) {
                        storageIds.add(lane.storageId);
                    }
                }
                let tombstoneWritten = false;
                for (const storageId of storageIds) {
                    try {
                        dependencies.storage.setItem(laneDeletionKey(runtimeKey, storageId), '1');
                        if (storageId === sessionId) tombstoneWritten = true;
                    } catch {
                        // Removing the larger lane can free enough quota for a retry below.
                    }
                    try {
                        dependencies.storage.removeItem(laneStorageKey(runtimeKey, storageId));
                    } catch {
                        // In-memory cleanup still prevents deleted content from remaining visible.
                    }
                    removeSessionOutbox(runtimeKey, storageId);
                }
                if (!tombstoneWritten) {
                    try {
                        dependencies.storage.setItem(laneDeletionKey(runtimeKey, sessionId), '1');
                    } catch {
                        // The lane was still removed independently where storage allowed it.
                    }
                }
                if (runtimeKey === startupRuntimeKey) removeLegacySession(sessionId);
                try {
                    dependencies.storage.removeItem(targetOwnerKey(runtimeKey, sessionId));
                } catch {
                    // Session content was already removed independently.
                }
                if (runtimeKey !== get().runtimeKey) return;
                clearCurrentSessionLane(sessionId);
            },

            switchRuntime,
        };
    });

    dependencies.subscribeStorage((key, newValue) => handleStorageChange(key, newValue));

    return useStore;
};

export const useMessageQueueStore = createMessageQueueStore();

export const handleFollowUpQueueGlobalEvent = (
    value: unknown,
    context?: MessageQueueRuntimeContext,
): void => {
    if (!isRecord(value)) return;
    if (value.type === 'openchamber:notification-stream-ready') {
        useMessageQueueStore.getState().handleTransportReady(context);
        return;
    }
    if (value.type !== 'openchamber:follow-up-queue.changed' || !isRecord(value.properties)) return;
    if (typeof value.properties.scopeToken !== 'string' || typeof value.properties.revision !== 'number') return;
    useMessageQueueStore.getState().handleRevisionHint(
        value.properties.scopeToken,
        value.properties.revision,
        context,
        value.properties.reset === true,
    );
};

export const notifyFollowUpQueueTransportReady = (context?: MessageQueueRuntimeContext): void => {
    useMessageQueueStore.getState().handleTransportReady(context);
};

export const applyMessageQueueUpdatedEvent = (payload: SyncEvent | MessageQueueUpdatedEvent, expectedRuntimeKey: string): void => {
    if (!isServerOwnedMessageQueue()) return;
    const parsed = messageQueueUpdatedEventSchema.safeParse(payload);
    if (!parsed.success) return;
    const { session, revision, spaceId, nodeId } = parsed.data.properties;
    useMessageQueueStore.getState().applyServerSession(session, revision, expectedRuntimeKey, broadcastOwner(spaceId, nodeId));
};

export { migrateMessageQueueState } from './storedMessageQueue';
