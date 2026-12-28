import type { AttachedFile } from '@/stores/types/sessionTypes';
import { isNativeSessionId, isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import { NativeAgentsRequestError } from '@/lib/native-agents/errors';
import { nativeAgentConfigurationOf, type NativeAgentModel } from '@/lib/native-agents/combinations';
import { isNativeLocalCommand } from '@/sync/native-send';
import { sendClaimedFollowUp } from '@/hooks/useQueuedMessageAutoSend';
import type { useComposerRuntime } from './useComposerRuntime';
import type { useI18n } from '@/lib/i18n';
import { isChatActionUnavailable } from '@/components/connection/connectionRecovery';
import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerSessionLifecycle } from './useComposerSessionLifecycle';
import type { useComposerSendAvailability } from './useComposerSendAvailability';
import type { useComposerSelection } from './useComposerSelection';
import type { useComposerReferenceDrafts } from './useComposerReferenceDrafts';
import type { useComposerQueueState } from './useComposerQueueState';
import type { useComposerPreferences } from './useComposerPreferences';
import type { useComposerMentionAttachments } from './useComposerMentionAttachments';
import type { useComposerLanguage } from './useComposerLanguage';
import type { useComposerInlineContext } from './useComposerInlineContext';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import type { useComposerDraftHistory } from './useComposerDraftHistory';
import type { useComposerAttachmentWork } from './useComposerAttachmentWork';
import type { useComposerLargePasteState } from './useComposerLargePasteState';
import type { MobileComposerShell } from '../state/useMobileComposerShell';
import { beginPreparation, type ComposerSendHandlers } from './composerSendHandlers';
import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import {
  isServerOwnedMessageQueue,
  useMessageQueueStore,
  type QueuedContextPart,
  type QueuedMessage,
  type QueuedMessageGoal,
} from '@/stores/messageQueueStore';
import { withOriginalAttachment } from '@/stores/messageQueueAttachments';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { holdForDraft, takeOwnPendingParts } from '@/stores/useHeldQueuedSendStore';
import { useSelectionStore } from '@/sync/selection-store';
import { isSessionModelChosen } from '@/sync/session-selection';
import { prepareUserMessageResume } from '@/sync/user-message-resume';
import { attachedFilesForModel, AttachmentPathSaveError, directAttachmentInputs } from '@/sync/model-attachment-paths';
import { useInputStore, type SyntheticContextPart } from '@/sync/input-store';
import { withContextIds } from '@/sync/synthetic-context-part';
import { useInlineCommentDraftStore, type InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';
import { useSnippetsStore } from '@/stores/useSnippetsStore';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { getChatDraftIdentityKey } from '@/lib/chatDraftPersistence';
import { parseAgentMentions } from '@/lib/messages/agentMentions';
import { CONTEXT_METADATA_KEY, draftFromContextPayload } from '@/lib/messages/contextParts';
import { toast } from '@/components/ui';
import { collectRunningActions, planRunningActionsNote } from '../../lib/runningActionsNote';
import { composerReferenceKey, toContextReference, withComposerReferences, type ComposerReference } from '../../composer/composerReferences';
import { connectedComposerReferences } from '../../composer/linkedReferenceDrafts';
import { markSharedPages, referencesLinkedIn, restoreSharedPageLinks, withSharedPageMarkers, withReferencesFromText } from '../../composer/referenceLinks';
import { type SessionReference } from '../../composer/sessionReferences';
import { routeGuestSlashCommand } from '../../composer/submit/guestCommands';
import { opencodeClient } from '@/lib/opencode/client';
import { withMissingCitations } from '@/lib/attachmentIdentity';
import { filterMissingInlineAttachments } from '../../composer/attachments/inlineMentionAttachments';
import { buildComposerContext, expandCommentSnippets, queuedContextToParts } from '../../composer/submit/buildOutgoingMessage';
import { planLocalSlashCommand } from '../../composer/submit/slashCommands';
import { withoutShareLinkKeys } from '@/lib/received-pages/link';
import { blockedSharedPage } from '../../sharePages/received/takeShareLink';
import { collectInlineSkillMentions } from './composerMentionTokens';
import { recordLinkedReferences } from './recordLinkedReferences';
import { saveAttachmentsHeldForSend } from './saveAttachmentsHeldForSend';
import { isShownDraft } from './keepPresetText';
import { saveCommentEditsForSend } from '@/components/comments/openCommentEdits';
import { pendingVideoOffer, videoDraftKey } from './useComposerFileIntake';
import { isAutoModel } from '@/lib/routing/autoModel';

type QueuedContextOwner = {
    runtimeKey: string;
    inlineDraftTarget: InlineCommentDraftTarget | null;
    updateReferences: (update: (current: ComposerReference[]) => ComposerReference[]) => void;
};

type Dependencies = {
    runtime?: Pick<ReturnType<typeof useComposerRuntime>, 'nativeAgents'>;
    inlineContext: Pick<ReturnType<typeof useComposerInlineContext>, 'isMobileCommentOpen' | 'hasDrafts' | 'attachmentsToSend' | 'inlineDraftTarget' | 'consumeDrafts'>;
    attachmentWork: Pick<ReturnType<typeof useComposerAttachmentWork>, 'waitForPendingAttachments'>;
    largePasteState: Pick<ReturnType<typeof useComposerLargePasteState>, 'largeTextPasteOffer'>;
    i18n: Pick<ReturnType<typeof useI18n>, 't'>;
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'setMessage' | 'currentChatDraftIdentityRef'>;
    draftHistory: Pick<ReturnType<typeof useComposerDraftHistory>, 'restoreDraft' | 'clearDraft'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    sendHandlers: Pick<ComposerSendHandlers, 'handleSubmitRef' | 'handleQueueMessageRef' | 'preparationsRef'>;
    sendAvailability: Pick<ReturnType<typeof useComposerSendAvailability>, 'getCurrentInputSnapshot'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'currentSessionId' | 'inputMode' | 'sendHeldByMissingFolderRef' | 'consumePendingSyntheticParts' | 'projectActionsRef' | 'clearAttachedFiles' | 'chatDraftIdentity'>;
    sessionLifecycle: Pick<ReturnType<typeof useComposerSessionLifecycle>, 'nativeRelayRunning'>;
    queueState: Pick<ReturnType<typeof useComposerQueueState>, 'messageQueueTarget' | 'queueActionScope' | 'addToQueue' | 'popQueuedToInput'>;
    language: Pick<ReturnType<typeof useComposerLanguage>, 'guestCommands' | 'readSessionMentionsBeforeSend' | 'linkedReferences' | 'availableSkills' | 'referenceLinksIn' | 'sessionMentionsIn' | 'rememberSessionMentions' | 'setOpenSharedPageKey'>;
    selection: Pick<ReturnType<typeof useComposerSelection>, 'currentProviderId' | 'currentModelId' | 'mailboxTarget' | 'currentAgentName' | 'currentVariant' | 'currentModelMetadata'>;
    mentionAttachments: Pick<ReturnType<typeof useComposerMentionAttachments>, 'sanitizeAttachmentsForSend' | 'prepareReadOnSendMentions' | 'mentionableAgents' | 'extractInlineFileMentions'>;
    referenceDrafts: Pick<ReturnType<typeof useComposerReferenceDrafts>, 'setLinkedReferencesFor' | 'updateLinkedReferencesFor' | 'updateLinkedReferences'>;
    preferences: Pick<ReturnType<typeof useComposerPreferences>, 'isMobile'>;
    mobileShell: { mobileShell: Pick<MobileComposerShell, 'holdSend'> };
};

export function useComposerQueueActions({
    runtime, inlineContext, attachmentWork, largePasteState, i18n, draftText, draftHistory, editorState, sendHandlers, sendAvailability,
    sessionScope, sessionLifecycle, queueState, language, selection, mentionAttachments, referenceDrafts,
    preferences, mobileShell: mobile,
}: Dependencies) {
    const { isMobileCommentOpen, hasDrafts, attachmentsToSend, inlineDraftTarget, consumeDrafts } = inlineContext;
    const { waitForPendingAttachments } = attachmentWork;
    const { largeTextPasteOffer } = largePasteState;
    const { t } = i18n;
    const { setMessage, currentChatDraftIdentityRef } = draftText;
    const { restoreDraft, clearDraft } = draftHistory;
    const { composerRef } = editorState;
    const { handleSubmitRef, handleQueueMessageRef, preparationsRef } = sendHandlers;
    const { getCurrentInputSnapshot } = sendAvailability;
    const {
        currentSessionId, inputMode, sendHeldByMissingFolderRef, consumePendingSyntheticParts,
        projectActionsRef, clearAttachedFiles, chatDraftIdentity,
    } = sessionScope;
    const { nativeRelayRunning } = sessionLifecycle;
    const { messageQueueTarget, queueActionScope, addToQueue, popQueuedToInput } = queueState;
    const {
        guestCommands, readSessionMentionsBeforeSend, linkedReferences, availableSkills,
        referenceLinksIn, sessionMentionsIn, rememberSessionMentions, setOpenSharedPageKey,
    } = language;
    const { currentProviderId, currentModelId, mailboxTarget, currentAgentName, currentVariant } = selection;
    const {
        sanitizeAttachmentsForSend, prepareReadOnSendMentions, mentionableAgents,
        extractInlineFileMentions,
    } = mentionAttachments;
    const { setLinkedReferencesFor, updateLinkedReferencesFor, updateLinkedReferences } = referenceDrafts;
    const { isMobile } = preferences;
    const { holdSend } = mobile.mobileShell;

    const queueComposerRef = React.useRef<(end: () => void, draft: string | null, asked: boolean) => Promise<boolean>>(async () => false);
    const queueComposer = React.useCallback(async (
        endPreparation: () => void,
        startedInDraft?: string | null,
        captured?: {
            message: string; hasContent: boolean; attachments: AttachedFile[];
            originalMessage?: string;
            selection?: QueuedMessage['sendConfig'];
        },
        panelAsked = false,
    ): Promise<boolean> => {
        if (isChatActionUnavailable() || isMobileCommentOpen()) return false;
        const draftKey = chatDraftIdentity ? getChatDraftIdentityKey(chatDraftIdentity) : null;
        if (startedInDraft !== undefined && startedInDraft !== draftKey) return false;
        if (largeTextPasteOffer || pendingVideoOffer(composerRef, videoDraftKey(chatDraftIdentity, null))) return false;
        const pendingPartsAtStart = useInputStore.getState().getPendingSyntheticParts(mailboxTarget) ?? [];
        const edits = hasDrafts ? await saveCommentEditsForSend({ target: inlineDraftTarget, attachments: chatDraftIdentity, t, panelAsked }) : 'ready';
        if (edits === 'held' || (edits === 'waited' && !isShownDraft(chatDraftIdentity, currentChatDraftIdentityRef.current))) return false;
        if (edits === 'waited') return queueComposerRef.current(endPreparation, draftKey, true);
        if (!captured) {
            const composer = composerRef.current;
            if (isMobile && composer) holdSend(true);
            const input = await composer?.waitForPendingInput().finally(() => { if (isMobile) holdSend(false); });
            if (input === 'gone') return false;
            if (input === 'read') {
                return queueComposerRef.current(endPreparation, draftKey, false);
            }
            if (await waitForPendingAttachments()) {
                return queueComposerRef.current(endPreparation, draftKey, false);
            }
            if (isChatActionUnavailable()) return false;
            const sent = attachmentsToSend(getCurrentInputSnapshot().message);
            const held = await saveAttachmentsHeldForSend(chatDraftIdentity, messageQueueTarget?.directory ?? undefined, sent, t, directAttachmentInputs(selection.currentModelMetadata));
            if (held === 'stopped') return false;
            if (held === 'saved') {
                return queueComposerRef.current(endPreparation, draftKey, false);
            }
        }
        const inputSnapshot = captured ?? getCurrentInputSnapshot();
        if (!inputSnapshot.hasContent || !currentSessionId || !messageQueueTarget) return false;

        const { providerID, modelID, agent, variant } = captured?.selection ?? {
            providerID: currentProviderId, modelID: currentModelId, agent: currentAgentName, variant: currentVariant,
        };
        const native = isNativeSessionId(currentSessionId);
        const blocked = blockedSharedPage(inputSnapshot.message, linkedReferences);
        if (blocked) {
            setOpenSharedPageKey(blocked);
            toast.error(t('chat.sharedPage.chip.blocked'));
            return false;
        }
        const command = planLocalSlashCommand(inputSnapshot.message, inputMode, hasDrafts, true);
        if (!native && command?.command.name === 'compact') {
            const text = inputSnapshot.message.replace(/^\n+|\n+$/g, '');
            const concreteModel = Boolean(currentProviderId && currentModelId && !isAutoModel(currentProviderId, currentModelId));
            const modelExplicitlyPicked = Boolean(
                concreteModel && currentProviderId && currentModelId
                && isSessionModelChosen(currentSessionId, currentProviderId, currentModelId),
            );
            const capturesModel = concreteModel
                && (modelExplicitlyPicked || Boolean(useSelectionStore.getState().getSessionAgentPick(currentSessionId)));
            const settleModelPick = modelExplicitlyPicked
                ? useSelectionStore.getState().captureSessionModelPickSettlement(
                    currentSessionId, currentProviderId, currentModelId, getRuntimeKey(),
                )
                : undefined;
            if (capturesModel) {
                useSelectionStore.getState().markSessionModelQueued(currentSessionId, `${currentProviderId}/${currentModelId}#${currentVariant ?? ''}`);
            }
            endPreparation();
            clearDraft(chatDraftIdentity, inputSnapshot.message);
            try {
                await addToQueue(messageQueueTarget, {
                    action: 'compact',
                    content: text,
                    text: '',
                    ...(capturesModel && currentProviderId && currentModelId && {
                        actionSelection: 'captured',
                        sendConfig: { providerID: currentProviderId, modelID: currentModelId, variant: currentVariant ?? undefined },
                    }),
                });
                settleModelPick?.();
            } catch (error) {
                console.warn('[queue] failed to queue compaction:', error);
                toast.error(t('chat.queuedMessage.toast.queueFailed'));
                restoreDraft(chatDraftIdentity, inputSnapshot.message, new Set());
                return false;
            }
            return true;
        }
        if ((command && (!native || isNativeLocalCommand(command.command.name, currentSessionId)))
            || (!native && routeGuestSlashCommand(inputSnapshot.message, inputMode, guestCommands))) {
            endPreparation();
            void handleSubmitRef.current({ startedInDraft: draftKey });
            return false;
        }
        if (sendHeldByMissingFolderRef.current()) return false;
        const queueRuntimeKey = getRuntimeKey();
        const isQueueRuntime = captureRuntimeInstance();
        const queueTarget = messageQueueTarget;
        const queueSessionId = currentSessionId;
        const inputAttachments = captured?.attachments ?? attachmentsToSend(inputSnapshot.message);
        let subagentModel: NativeAgentModel | null | undefined;
        if (native && runtime?.nativeAgents) {
            try {
                if ((await runtime.nativeAgents.capabilities()).agentCombinations) {
                    const session = await runtime.nativeAgents.getSession(queueSessionId, queueTarget.directory);
                    subagentModel = nativeAgentConfigurationOf(session.metadata)?.subagent ?? null;
                }
            } catch {
                toast.error(t('chat.queuedMessage.toast.queueFailed'));
                return false;
            }
            if (!isQueueRuntime()) return false;
        }
        const keepSessionAgent = !(agent && useSelectionStore.getState().getSessionAgentPick(queueSessionId) === agent);
        const keepSessionModel = keepSessionAgent && !(providerID && modelID && isSessionModelChosen(queueSessionId, providerID, modelID));
        const settleModelPick = useSelectionStore.getState().captureSessionModelPickSettlement(
            queueSessionId, providerID, modelID, queueRuntimeKey,
        );
        const resumeAfterQueue = prepareUserMessageResume(queueSessionId, queueRuntimeKey);
        const messageToQueue = withoutShareLinkKeys(inputSnapshot.message.replace(/^\n+|\n+$/g, ''));
        if (!(await readSessionMentionsBeforeSend(messageToQueue))) return false;
        const composerAttachments = sanitizeAttachmentsForSend(inputAttachments);

        const readOnSendMentions = await prepareReadOnSendMentions(
            [messageToQueue],
            new Set(composerAttachments.map((attachment) => attachment.filename)),
            queueRuntimeKey,
            composerAttachments,
        );
        if (isChatActionUnavailable() || readOnSendMentions.status === 'runtime-changed') return false;
        if (readOnSendMentions.status === 'failed') {
            toast.error(t('chat.chatInput.toast.attachNamedFailed', { name: readOnSendMentions.filename }));
            return false;
        }
        const linked = referencesLinkedIn(messageToQueue, connectedComposerReferences(linkedReferences));
        const linkedToQueue = markSharedPages(withReferencesFromText(linked, referenceLinksIn(messageToQueue)));
        const markedMessage = withSharedPageMarkers(messageToQueue, linkedToQueue);
        const agentMention = parseAgentMentions(markedMessage, mentionableAgents());
        const { attachments: extractedMentionAttachments } = extractInlineFileMentions(markedMessage, readOnSendMentions.prepared, composerAttachments);
        // external: #3898 OpenCode rejects the entire prompt when an inline file mention does not exist.
        const { sendable: mentionAttachments } = await filterMissingInlineAttachments(
            extractedMentionAttachments,
            opencodeClient,
        );
        if (!isQueueRuntime() || isChatActionUnavailable()) return false;
        let attachmentsToQueue = [...composerAttachments, ...mentionAttachments];
        try {
            if (providerID && modelID) {
                attachmentsToQueue = await attachedFilesForModel(
                    { providerID, modelID }, attachmentsToQueue, queueTarget.directory, isQueueRuntime,
                );
            }
        } catch (error) {
            if (!isQueueRuntime()) return false;
            if (!(error instanceof AttachmentPathSaveError)) throw error;
            toast.error(t(error.toastKey, { files: error.filenames.join(', ') }));
            return false;
        }
        if (!isQueueRuntime()) return false;
        const availableSkillNames = new Set(
            availableSkills.map((skill) => skill.name),
        );
        const skillNames = collectInlineSkillMentions(markedMessage, availableSkillNames);
        const expandSnippetText = async (text: string) => {
            if (!isQueueRuntime()) return text;
            return useSnippetsStore.getState().expandText(text, queueTarget.directory);
        };
        const textToQueue = await expandSnippetText(markedMessage).catch((error) => {
            console.warn('[queue] Failed to expand snippets, queueing original text:', error);
            return markedMessage;
        });

        const syntheticParts = takeOwnPendingParts(pendingPartsAtStart, consumePendingSyntheticParts(mailboxTarget, pendingPartsAtStart), draftKey);
        const draftTarget = inlineDraftTarget;
        const drafts = draftTarget ? consumeDrafts(draftTarget) : [];
        const expandedDrafts = await expandCommentSnippets(drafts, expandSnippetText);
        if (!isQueueRuntime()) {
            if (draftTarget && drafts.length > 0) useInlineCommentDraftStore.getState().restoreDrafts(draftTarget, drafts);
            if (syntheticParts.length > 0) holdForDraft(chatDraftIdentity, { goal: null, synthetic: withContextIds(syntheticParts) });
            return false;
        }
        const actionsNote = currentSessionId
            ? planRunningActionsNote(currentSessionId, collectRunningActions(projectActionsRef.current))
            : null;
        const context = buildComposerContext({
            inlineComments: expandedDrafts,
            synthetic: [...syntheticParts, ...(actionsNote?.text ? [{ text: actionsNote.text }] : [])],
            references: [...linkedToQueue.map(toContextReference), ...sessionMentionsIn(messageToQueue)],
        });
        const goalArm = !native && textToQueue.trim()
            ? useSessionGoalArmStore.getState().consume()
            : { armed: false, objectiveOverride: null };
        const goalSettings = useUIStore.getState();
        const goal: QueuedMessageGoal | undefined = goalArm.armed ? {
            tokenBudget: goalSettings.sessionGoalDefaultBudgetEnabled ? goalSettings.sessionGoalDefaultBudget : null,
        } : undefined;
        if (goal && goalArm.objectiveOverride?.trim()) goal.objective = goalArm.objectiveOverride;

        endPreparation();
        const originalMessage = captured?.originalMessage ?? inputSnapshot.message;
        clearDraft(chatDraftIdentity, originalMessage);
        if (composerAttachments.length > 0) {
            clearAttachedFiles(chatDraftIdentity);
        }
        setLinkedReferencesFor(chatDraftIdentity, []);
        if (!isMobile) {
            composerRef.current?.focus();
        }

        try {
            const sendConfig = providerID && modelID ? {
                providerID,
                modelID,
                agent: agent ?? undefined,
                variant: variant ?? undefined,
                ...(subagentModel !== undefined ? { subagentModel } : {}),
                ...(keepSessionModel && { keepSessionModel: true }),
                ...(keepSessionAgent && { keepSessionAgent: true }),
            } : undefined;
            const attachments = attachmentsToQueue.length > 0 ? attachmentsToQueue : undefined;
            const skills = skillNames.length > 0 ? skillNames : undefined;
            if (!isServerOwnedMessageQueue(queueTarget)) {
                await addToQueue(queueTarget, {
                    content: textToQueue,
                    agentMentionName: agentMention,
                    skills,
                    attachments,
                    additionalParts: queuedContextToParts(context),
                    context: context.length > 0 ? context : undefined,
                    status: native ? 'staged' : 'queued',
                    sendConfig,
                    goal,
                });
            } else {
                await addToQueue(queueTarget, {
                    content: markedMessage,
                    text: textToQueue,
                    agentMention,
                    skills,
                    attachments,
                    context: context.length > 0 ? context : undefined,
                    sendConfig,
                    goal,
                });
            }
        } catch (error) {
            console.warn('[queue] failed to queue message:', error);
            toast.error(t('chat.queuedMessage.toast.queueFailed'));
            if (goalArm.armed) useSessionGoalArmStore.getState().setArmed(true, goalArm.objectiveOverride);
            restoreDraft(chatDraftIdentity, captured?.originalMessage ?? inputSnapshot.message.replace(/^\n+|\n+$/g, ''), new Set());
            updateLinkedReferencesFor(chatDraftIdentity, (current) => withComposerReferences(linkedReferences, current));
            if (composerAttachments.length > 0) {
                useInputStore.getState().restoreAttachedFiles(composerAttachments, chatDraftIdentity);
            }
            if (draftTarget && drafts.length > 0) {
                useInlineCommentDraftStore.getState().restoreDrafts(draftTarget, drafts);
            }
            if (syntheticParts.length > 0) {
                holdForDraft(chatDraftIdentity, { goal: null, synthetic: withContextIds(syntheticParts) });
            }
            return false;
        }
        const usedRefs = new Set(linked.map(composerReferenceKey));
        updateLinkedReferencesFor(chatDraftIdentity, (current) => current.filter((ref) => !usedRefs.has(composerReferenceKey(ref))));
        if (queueSessionId && agent) {
            useSelectionStore.getState().settleSessionAgentPick(queueSessionId, agent);
        }
        if (inputMode !== 'shell') settleModelPick();
        void resumeAfterQueue().catch(console.warn);
        recordLinkedReferences(queueSessionId, queueTarget.directory, linkedToQueue);
        if (currentSessionId) actionsNote?.commit(currentSessionId);
        return true;
    }, [selection.currentModelMetadata, getCurrentInputSnapshot, currentSessionId, messageQueueTarget, inputMode, hasDrafts, guestCommands, attachmentsToSend, sanitizeAttachmentsForSend, prepareReadOnSendMentions, extractInlineFileMentions, mentionableAgents, availableSkills, consumePendingSyntheticParts, mailboxTarget, inlineDraftTarget, consumeDrafts, linkedReferences, clearAttachedFiles, chatDraftIdentity, runtime, setLinkedReferencesFor, updateLinkedReferencesFor, isMobile, isMobileCommentOpen, addToQueue, currentProviderId, currentModelId, currentAgentName, currentVariant, t, readSessionMentionsBeforeSend, sessionMentionsIn, referenceLinksIn, restoreDraft, clearDraft, waitForPendingAttachments, largeTextPasteOffer, projectActionsRef, handleSubmitRef, handleQueueMessageRef, sendHeldByMissingFolderRef, composerRef]);

    queueComposerRef.current = (end, draft, asked) => queueComposer(end, draft, undefined, asked);
    const handleQueueMessage = React.useCallback(async (...args: Parameters<typeof queueComposer> extends [unknown, ...infer Rest] ? Rest : never): Promise<boolean> => {
        const key = chatDraftIdentity ? getChatDraftIdentityKey(chatDraftIdentity) : null;
        if (preparationsRef.current.has(key)) return false;
        const end = beginPreparation(preparationsRef.current, key);
        try {
            return await queueComposer(end, ...args);
        } finally {
            end();
        }
    }, [chatDraftIdentity, preparationsRef, queueComposer]);

    const restoreQueuedContext = React.useCallback((
        context: readonly QueuedContextPart[],
        owner?: QueuedContextOwner,
    ) => {
        const updateReferences = owner?.updateReferences ?? updateLinkedReferences;
        const restoreComment = (draft: NonNullable<ReturnType<typeof draftFromContextPayload>>) => {
            const drafts = useInlineCommentDraftStore.getState();
            if (!owner) {
                if (inlineDraftTarget) drafts.addDraft(inlineDraftTarget, draft, { written: true });
                return;
            }
            if (owner.inlineDraftTarget) drafts.restoreWrittenDraft({ ...owner.inlineDraftTarget, runtimeKey: owner.runtimeKey }, draft);
        };
        const synthetic: SyntheticContextPart[] = [];
        const restored: Exclude<ComposerReference, { kind: 'shared-page' }>[] = [];
        const sharedPages: ComposerReference[] = [];
        const mentions: SessionReference[] = [];
        for (const part of context) {
            if (part.kind === 'synthetic') {
                synthetic.push({ text: part.text, synthetic: true, ...(part.id && { id: part.id }) });
                continue;
            }
            if (part.kind !== 'context') continue;
            const payload = part.metadata[CONTEXT_METADATA_KEY];
            if (payload.kind === 'shared-page') {
                sharedPages.push({
                    kind: 'shared-page',
                    shareKey: payload.receivedId ?? payload.host,
                    receivedId: payload.receivedId,
                    host: payload.host,
                    title: payload.title || null,
                    opened: payload.opened,
                    contextText: payload.marker && part.text.startsWith(`${payload.marker}\n`)
                        ? part.text.slice(payload.marker.length + 1) : part.text,
                });
            } else if (payload.kind === 'repository-issue') {
                restored.push({
                    kind: 'repository-issue',
                    ...(payload.provider ? { provider: payload.provider } : {}),
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                });
            } else if (payload.kind === 'repository-discussion') {
                restored.push({
                    kind: 'repository-discussion',
                    provider: payload.provider,
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                });
            } else if (payload.kind === 'change-request') {
                const reference: Extract<ComposerReference, { kind: 'change-request' }> = {
                    kind: 'change-request',
                    provider: payload.provider ?? 'github',
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    head: '',
                    base: '',
                    includeDiff: false,
                    contextText: part.text,
                };
                if (payload.sourceLinks) reference.sourceLinks = payload.sourceLinks;
                restored.push(reference);
            } else if (payload.kind === 'tracker-item') {
                const reference: Extract<ComposerReference, { kind: 'tracker-item' }> = {
                    kind: 'tracker-item',
                    provider: payload.provider,
                    identifier: payload.identifier,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                };
                if (payload.instance) reference.instance = payload.instance;
                restored.push(reference);
            } else if (payload.kind === 'session') {
                mentions.push({ kind: 'session', sessionId: payload.sessionId, title: payload.title, contextText: part.text });
            } else if (payload.kind === 'session-message') {
                mentions.push({
                    kind: 'session-message',
                    sessionId: payload.sessionId,
                    messageId: payload.messageId,
                    sessionTitle: payload.sessionTitle,
                    excerpt: payload.excerpt,
                    contextText: part.text,
                });
            } else if (payload.kind === 'guest-issue' || payload.kind === 'guest-pr') {
                restored.push({
                    kind: 'guest',
                    providerId: payload.providerId,
                    id: payload.id,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                    thread: payload.kind === 'guest-pr' ? 'pull' : 'issue',
                    data: payload.data,
                });
            } else {
                const draft = draftFromContextPayload(payload);
                if (draft) restoreComment(draft);
            }
        }
        const chips: ComposerReference[] = [...restored, ...sharedPages];
        if (chips.length > 0) {
            updateReferences((current) => withComposerReferences(current, chips));
        }
        rememberSessionMentions(mentions);
        holdForDraft(chatDraftIdentity, { goal: null, synthetic });
    }, [chatDraftIdentity, inlineDraftTarget, rememberSessionMentions, updateLinkedReferences]);

    const restoreQueuedToDraft = React.useCallback((messages: readonly QueuedMessage[], runtimeKey: string) => {
        const owner = {
            runtimeKey,
            inlineDraftTarget,
            updateReferences: (update: Parameters<typeof updateLinkedReferencesFor>[1]) => updateLinkedReferencesFor(chatDraftIdentity, update),
        };
        const texts = messages.map((queued) => withMissingCitations(restoreSharedPageLinks(queued.content, queued.context), queued.attachments ?? [])).filter(Boolean);
        if (texts.length > 0) restoreDraft(chatDraftIdentity, texts.join('\n\n'), new Set());
        for (const queued of messages) {
            useInputStore.getState().restoreAttachedFiles((queued.attachments ?? []).map(withOriginalAttachment), chatDraftIdentity);
            const context = queued.context ?? [];
            restoreQueuedContext(context.filter((part) => part.kind !== 'synthetic'), owner);
            holdForDraft(chatDraftIdentity, {
                goal: queued.goal ? { objective: queued.goal.objective ?? null } : null,
                synthetic: context.flatMap((part) => part.kind === 'synthetic' ? [{ text: part.text, synthetic: true as const, ...(part.id && { id: part.id }) }] : []),
            });
        }
    }, [chatDraftIdentity, inlineDraftTarget, restoreDraft, restoreQueuedContext, updateLinkedReferencesFor]);

    const handleQueuedMessageEdit = React.useCallback((messageId: string) => {
        if (!messageQueueTarget) return;
        const editRuntimeKey = getRuntimeKey();
        void Promise.resolve(popQueuedToInput(messageQueueTarget, messageId, queueActionScope.current ?? undefined)).then((taken) => {
            if (!taken) return;
            const queued = taken.context?.length || !taken.additionalParts?.length ? taken : {
                ...taken,
                context: taken.additionalParts.map((part): QueuedContextPart => part.metadata
                    ? { kind: 'context', text: part.text, metadata: part.metadata }
                    : { kind: 'synthetic', text: part.text }),
            };
            const queuedContent = queued.agentMentionName && !queued.content.startsWith(`@${queued.agentMentionName}`)
                ? `@${queued.agentMentionName} ${queued.content}`.trim()
                : queued.content;
            const shownDraft = currentChatDraftIdentityRef.current;
            if (chatDraftIdentity && (!shownDraft || getChatDraftIdentityKey(shownDraft) !== getChatDraftIdentityKey(chatDraftIdentity))) {
                restoreQueuedToDraft([{ ...queued, content: queuedContent }], editRuntimeKey);
                return;
            }
            if (queued.attachments && queued.attachments.length > 0) {
                const currentAttachments = useInputStore.getState().attachedFiles;
                useInputStore.getState().setAttachedFiles([...currentAttachments, ...queued.attachments.map(withOriginalAttachment)]);
            }
            const queuedText = withMissingCitations(restoreSharedPageLinks(queuedContent, queued.context), queued.attachments ?? []);
            const draft = getCurrentInputSnapshot().message.replace(/\s+$/, '');
            setMessage(draft.trim() ? `${draft}\n\n${queuedText}` : queuedText);
            if (queued.goal) useSessionGoalArmStore.getState().setArmed(true, queued.goal.objective ?? null);
            restoreQueuedContext(queued.context ?? []);
            setTimeout(() => {
                composerRef.current?.focus();
            }, 0);
        }).catch((error) => {
            console.warn('[queue] failed to take queued message for editing:', error);
            toast.error(t('chat.queuedMessage.toast.takeFailed'));
        });
    }, [messageQueueTarget, queueActionScope, popQueuedToInput, currentChatDraftIdentityRef, chatDraftIdentity, mailboxTarget, restoreQueuedToDraft, restoreQueuedContext, t, getCurrentInputSnapshot, setMessage, composerRef]);

    const handleQueuedMessageSend = React.useCallback((messageId: string) => {
        if (!messageQueueTarget || isChatActionUnavailable()) return;
        const queue = useMessageQueueStore.getState();
        // A local queue row (VS Code, native sessions) is sent under its claim,
        // so another panel's delivery of the same row cannot run beside it.
        if (!isServerOwnedMessageQueue(messageQueueTarget)) {
            if (nativeRelayRunning && isUnifiedNativeSessionId(messageQueueTarget.sessionId)) {
                toast.info(t('chat.nativeRelay.toast.alreadyRunning'));
                return;
            }
            const item = queue.getQueueForTarget(messageQueueTarget).find((message) => message.id === messageId);
            if (!item) return;
            void sendClaimedFollowUp(messageQueueTarget, item.id, 'manual').catch((error) => {
                if (error instanceof NativeAgentsRequestError && error.code === 'NATIVE_RELAY_BUSY') {
                    toast.info(t('chat.nativeRelay.toast.alreadyRunning'));
                    return;
                }
                toast.error(t('chat.queuedMessage.sendFailed'));
            });
            return;
        }
        const pending = queue.capturePendingQueueItem(messageQueueTarget, messageId, queueActionScope.current ?? undefined);
        void handleSubmitRef.current({
            queuedOnly: true, queuedMessageId: messageId, delivery: 'steer',
            ...(pending && { pendingQueueItem: { ...pending, sendConfig: queue.getQueueForTarget(messageQueueTarget).find(({ id }) => id === messageId)?.sendConfig } }),
        });
    }, [handleSubmitRef, messageQueueTarget, nativeRelayRunning, queueActionScope, t]);

    return {
        handleQueueMessage, handleQueuedMessageEdit, handleQueuedMessageSend, restoreQueuedToDraft,
    };
}
