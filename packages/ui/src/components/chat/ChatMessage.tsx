import React from 'react';
import { z } from 'zod';
import { useSnippetsStore } from '@/stores/useSnippetsStore';
import { useSourceControlDescriptorOf } from '@/lib/source-control/providers/registry';
import { modelVariantNames } from '@/lib/modelVariants';
import { findCatalogModel, isWaitingSteer, type Message, type Part } from '@/lib/opencode/model';
import { readPromptOrigin } from '@/lib/opencode/prompt-origin';
import { useShallow } from 'zustand/react/shallow';

import { MessageFreshnessDetector } from '@/lib/messageFreshness';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useContextStore } from '@/stores/contextStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSelectionStore } from '@/sync/selection-store';
import { useDeviceInfo } from '@/lib/device';
import { cn } from '@/lib/utils';
import { useChatSurfaceMode } from './useChatSurfaceMode';

import MessageBody, { type MessageExtraAction } from './message/MessageBody';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { useGuestActions } from '@/hooks/useGuestSurfaces';
import { buildGuestMessageItem, guestMessageActionsFor } from '@/lib/guests/actions';
import { runGuestAction } from '@/lib/guests/run-action';
import type { AgentMentionInfo } from './message/types';
import type { StreamPhase, ToolPopupContent } from './message/types';
import { deriveMessageRole } from './message/messageRole';
import { filterVisibleParts, normalizeParts } from './message/partUtils';
import { MessageSliceContext } from './message/messageSliceContext';
import { normalizeUserDisplayParts } from './message/normalizeUserDisplayParts';
import { hasVisibleUserMessageContent, isHiddenUserMessage } from './message/hiddenUserMessage';
import { flattenAssistantTextParts, flattenUserTextParts } from '@/lib/messages/messageText';
import { isLikelyProviderAuthFailure, PROVIDER_AUTH_FAILURE_MESSAGE } from '@/lib/messages/providerAuthError';
import { getClaudeModelEffort, getProviderModelDisplayName } from '@/lib/modelDisplay';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import type { TurnGroupingContext } from './lib/turns/types';
import { copyTextToClipboard } from '@/lib/clipboard';
import { copyAssistantText } from './message/copyAssistantText';
import { FadeInOnReveal } from './message/FadeInOnReveal';
import { CompactionMarker, CompactionSummary } from './message/CompactionMarker';
import { getCompactionKind } from './lib/messageDisplayNormalization';
import { streamPerfCount } from '@/stores/utils/streamDebug';
import { areOptionalRenderRelevantMessagesEqual, areRenderRelevantMessagesEqual, areRelevantTurnGroupingContextsEqual } from './message/renderCompare';
import type { ReviewTransferDirection } from '@/lib/reviewFlow';
import { toast } from 'sonner';
import { useCopyMessageLink } from './message/useCopyMessageLink';
import { useI18n } from '@/lib/i18n';
import { isNativeSessionId, nativeBackendOfSessionId } from '@/lib/native-agents/ids';
import { sessionActionSupport } from '@/lib/native-agents/capabilities';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { getContextObligatoryMessages } from '@/lib/contextObligatoryMessages';
import { setContextObligatoryMessage } from '@/sync/session-actions';
import { isCachedTranscriptRecord } from '@/sync/transcript-cache';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useChatColumnActions } from './chatColumnSession';
import { MessageSelectionMark } from './messageSelection/MessageSelectionMark';
import { MESSAGE_SELECT_UNIT_ATTRIBUTE } from './messageSelection/useMessageSelectionClicks';
import { useMessageSelectionEntry } from './messageSelection/useMessageSelectionEntry';
import { useShownSteerWait } from '@/hooks/useShownSteerWait';
import { SteerWaitOutline } from './message/SteerWaitOutline';
import { useConsumeUserAnimation, useExpandedTools, useHasEverStreamedMessage, useStartedStreamingHeader, useStickyDisplayValue } from '@/hooks/useChatMessagePresentation';
import { afterDelay } from '@/lib/timing/afterDelay';
import { onNextFrame } from '@/lib/timing/onNextFrame';

const ToolOutputDialog = lazyWithChunkRecovery(() => import('./message/ToolOutputDialog'));

const agentMentionSource = z.object({ value: z.string() });

interface ChatMessageProps {
    message: {
        info: Message;
        parts: Part[];
    };
    nextMessage?: {
        info: Message;
        parts: Part[];
    };
    scrollToBottom?: () => void;
    turnGroupingContext?: TurnGroupingContext;
    assistantHeaderMessageId?: string;
    isInActiveTurn?: boolean;
    activeStreamingPhase?: StreamPhase | null;
    animateUserOnMount?: boolean;
    onUserAnimationConsumed?: (messageId: string) => void;
    reviewTransferDirection?: ReviewTransferDirection | null;
}

const ChatMessage: React.FC<ChatMessageProps> = ({
    message,
    nextMessage,
    turnGroupingContext,
    assistantHeaderMessageId,
    isInActiveTurn = false,
    activeStreamingPhase = null,
    animateUserOnMount = false,
    onUserAnimationConsumed,
    reviewTransferDirection = null,
}) => {
    const { t } = useI18n();
    const messageSlice = React.useContext(MessageSliceContext);
    const sliceName = messageSlice?.from ? `${messageSlice.from.partId}:${messageSlice.from.offset}` : undefined;
    const isFirstSlice = !messageSlice?.from;
    const isLastSlice = !messageSlice?.to;
    const actionSupport = useGlobalSessionsStore(
        useShallow((state) => sessionActionSupport(message.info.sessionID, state.entityById.get(message.info.sessionID)?.metadata))
    );
    const canRevert = actionSupport.revert;
    const canFork = actionSupport.fork && nativeBackendOfSessionId(message.info.sessionID) !== 'antigravity';
    const { isMobile, isTablet, hasTouchInput } = useDeviceInfo();
    const alwaysShowMessageActions = isMobile || isTablet;
    // Pins ride along OpenCode prompts as OpenChamber context; a native CLI
    // session gets none of that context, so there is nothing to pin into.
    const canPinIntoContext = !isVSCodeRuntime() && !isNativeSessionId(message.info.sessionID);
    const messageContainerRef = React.useRef<HTMLDivElement | null>(null);

    const getAgentModelForSession = useSelectionStore((s) => s.getAgentModelForSession);
    const getSessionModelSelection = useSelectionStore((s) => s.getSessionModelSelection);

    streamPerfCount('ui.chat_message.render');
    if (isInActiveTurn) {
        streamPerfCount('ui.chat_message.render.streaming');
    }

    const providers = useConfigStore((state) => state.providers);
    const showReasoningTraces = useUIStore((state) => state.showReasoningTraces);

    const [copiedCode, setCopiedCode] = React.useState<string | null>(null);
    const [copiedMessage, setCopiedMessage] = React.useState(false);
    const handleCopyLink = useCopyMessageLink(message.info.sessionID, message.info.id);
    const sliceBounds = messageSlice ? `${sliceName ?? ''}-${messageSlice.to?.partId ?? ''}:${messageSlice.to?.offset ?? ''}` : '';
    const { expandedTools, toggleTool: handleToggleTool } = useExpandedTools(message.info.id, sliceBounds);
    const [popupContent, setPopupContent] = React.useState<ToolPopupContent>({
        open: false,
        title: '',
        content: '',
    });

    const messageRole = React.useMemo(() => deriveMessageRole(message.info), [message.info]);
    const isUser = messageRole.isUser;
    const isPending = isWaitingSteer(message.info);
    const historyActionsLocked = isPending || isCachedTranscriptRecord(message.info);
    const chatSurfaceMode = useChatSurfaceMode();

    const sessionId = message.info.sessionID;

    const { currentContextAgent, savedSessionAgentSelection } = useContextStore(
        useShallow((state) => ({
            currentContextAgent: isInActiveTurn && sessionId ? state.currentAgentContext.get(sessionId) : undefined,
            savedSessionAgentSelection: isInActiveTurn && sessionId ? state.sessionAgentSelections.get(sessionId) : undefined,
        }))
    );

    const descriptorOf = useSourceControlDescriptorOf();
    const normalizedParts = React.useMemo(() => {
        const safeParts = normalizeParts(message.parts);
        if (!isUser) {
            return safeParts;
        }

        return normalizeUserDisplayParts(safeParts, descriptorOf);
    }, [descriptorOf, isUser, message.parts]);

    const agentName = React.useMemo(() => {
        if (isUser) return undefined;

        if (message.info.role === 'assistant') {
            const messageAgent = message.info.agent.trim();
            if (messageAgent) return messageAgent;
        }

        if (!sessionId) {
            return undefined;
        }

        if (currentContextAgent) {
            return currentContextAgent;
        }

        return savedSessionAgentSelection ?? undefined;
    }, [isUser, message.info, sessionId, currentContextAgent, savedSessionAgentSelection]);

    const messageProviderID = message.info.role === 'assistant' ? message.info.providerID : null;
    const messageModelID = message.info.role === 'assistant' ? message.info.modelID : null;
    // A gateway can fix the response model at a different effort than the send
    // requested. Its explicit suffix takes priority over captured send metadata.
    const responseEffort = messageProviderID === 'claude-native' ? getClaudeModelEffort(messageModelID) : undefined;
    const headerVariantRaw = !isUser
        ? (responseEffort || (message.info.role === 'assistant' ? message.info.variant?.trim() : undefined) || turnGroupingContext?.assistantVariant)
        : undefined;

    const contextModelSelection = React.useMemo(() => {
        if (isUser || !sessionId) return null;

        if (agentName) {
            const agentSelection = getAgentModelForSession(sessionId, agentName);
            if (agentSelection?.providerId && agentSelection?.modelId) {
                return agentSelection;
            }
        }

        const sessionSelection = getSessionModelSelection(sessionId);
        if (sessionSelection?.providerId && sessionSelection?.modelId) {
            return sessionSelection;
        }

        return null;
    }, [isUser, sessionId, agentName, getAgentModelForSession, getSessionModelSelection]);

    const providerID = React.useMemo(() => {
        if (isUser) return null;
        return messageProviderID?.trim() || contextModelSelection?.providerId || null;
    }, [isUser, messageProviderID, contextModelSelection]);

    const modelID = React.useMemo(() => {
        if (isUser) return null;
        return messageModelID?.trim() || contextModelSelection?.modelId || null;
    }, [isUser, messageModelID, contextModelSelection]);

    const modelName = React.useMemo(() => {
        if (isUser) return undefined;

        const provider = providerID && providers.length > 0
            ? providers.find((p) => p.id === providerID)
            : undefined;
        return getProviderModelDisplayName(provider, modelID, {
            separateEffort: providerID === 'claude-native',
        }) || undefined;
    }, [isUser, providerID, modelID, providers]);

    const modelHasVariants = React.useMemo(() => {
        if (isUser) return false;
        if (!providerID || !modelID) return false;

        const model = findCatalogModel(providers.find((provider) => provider.id === providerID)?.models, modelID);
        return modelVariantNames(model).length > 0;
    }, [isUser, modelID, providerID, providers]);

    const displayAgentName = useStickyDisplayValue<string>(agentName);
    const displayProviderIDValue = useStickyDisplayValue<string>(providerID ?? undefined);
    const displayModelName = useStickyDisplayValue<string>(modelName);

    const headerAgentName = displayAgentName ?? undefined;
    const headerProviderID = displayProviderIDValue ?? null;
    const headerModelName = displayModelName ?? undefined;

    const messageCompletedAt = message.info.time && 'completed' in message.info.time ? message.info.time.completed ?? null : null;
    const messageCreatedAt = message.info.time?.created ?? null;
    const showSteerWait = useShownSteerWait(isPending, messageCreatedAt);
    const { focusInput: focusColumnInput } = useChatColumnActions();
    const isPinnedIntoContext = useGlobalSessionsStore((state) => {
        const session = state.entityById.get(sessionId);
        return getContextObligatoryMessages(session).some((entry) => entry.id === message.info.id);
    });
    const [pinPending, setPinPending] = React.useState(false);
    const handleToggleContextPin = React.useCallback(async () => {
        if (!sessionId || !messageCreatedAt || pinPending) return;
        setPinPending(true);
        try {
            const directory = useSessionUIStore.getState().getDirectoryForSession(sessionId);
            await setContextObligatoryMessage(sessionId, directory, {
                id: message.info.id,
                createdAt: messageCreatedAt,
                role: isUser ? 'user' : 'assistant',
            }, !isPinnedIntoContext);
            onNextFrame(focusColumnInput);
        } catch (error) {
            console.error('[chat-message] failed to update context pin', error);
            toast.error(t('chat.messageBody.actions.contextPinFailed'));
        } finally {
            setPinPending(false);
        }
    }, [focusColumnInput, isPinnedIntoContext, isUser, message.info.id, messageCreatedAt, pinPending, sessionId, t]);

    const isMessageCompleted = React.useMemo(() => {
        if (isUser) return true;
        return Boolean(messageCompletedAt && messageCompletedAt > 0);
    }, [isUser, messageCompletedAt]);

    const messageFinish = 'finish' in message.info ? message.info.finish : undefined;

    const visibleParts = React.useMemo(
        () =>
            filterVisibleParts(normalizedParts, {
                includeReasoning: showReasoningTraces,
            }),
        [normalizedParts, showReasoningTraces]
    );

    const promptOrigin = React.useMemo(() => readPromptOrigin(message.info), [message.info]);

    const agentMention = React.useMemo(() => {
        if (!isUser) {
            return undefined;
        }
        const mentionPart = normalizedParts.find((part) => part.type === 'agent');
        if (!mentionPart) {
            return undefined;
        }
        const { name } = mentionPart;
        if (!name) {
            return undefined;
        }
        const source = 'source' in mentionPart ? agentMentionSource.safeParse(mentionPart.source).data : undefined;
        const rawValue = source?.value.trim() ? source.value : `@${name}`;
        return { name, token: rawValue } satisfies AgentMentionInfo;
    }, [isUser, normalizedParts]);

    // A compaction shows as a divider, and the summary it left stays folded.
    const compactionKind = isUser ? getCompactionKind(message) : null;
    const shouldHideUserMessage = isUser && !compactionKind && !hasVisibleUserMessageContent(visibleParts, Boolean(promptOrigin));
    const isCompactionSummary = !isUser && message.info.role === 'assistant' && message.info.summary === true;
    const AssistantFold = isCompactionSummary ? CompactionSummary : PassThrough;

    const shouldAnimateMessage = React.useMemo(() => {
        if (isUser) return false;
        const freshnessDetector = MessageFreshnessDetector.getInstance();
        return freshnessDetector.shouldAnimateMessage(message.info, message.info.sessionID);
    }, [message.info, isUser]);


    const nextRole = React.useMemo(() => {
        if (!nextMessage) return null;
        return deriveMessageRole(nextMessage.info);
    }, [nextMessage]);

    const hasTurnGrouping = Boolean(turnGroupingContext);
    const isLastAssistantInTurn = turnGroupingContext?.isLastAssistantInTurn ?? false;

    const nextIsHiddenUserMessage = React.useMemo(
        () => !isUser && isHiddenUserMessage(nextMessage),
        [isUser, nextMessage]
    );

    const isFollowedByAssistant = React.useMemo(() => {
        if (isUser) return false;
        if (hasTurnGrouping) {
            return !isLastAssistantInTurn;
        }
        if (!nextRole) return false;
        return !nextRole.isUser && nextRole.role === 'assistant';
    }, [hasTurnGrouping, isLastAssistantInTurn, isUser, nextRole]);

    const streamPhase: StreamPhase = React.useMemo(() => {
        if (isMessageCompleted) {
            return 'completed';
        }
        if (isInActiveTurn) {
            return activeStreamingPhase ?? 'streaming';
        }
        return 'completed';
    }, [activeStreamingPhase, isInActiveTurn, isMessageCompleted]);

    useConsumeUserAnimation(message.info.id, isUser && animateUserOnMount, onUserAnimationConsumed);
    const headerMessageId = assistantHeaderMessageId ?? turnGroupingContext?.headerMessageId;
    const hasStartedStreamingHeader = useStartedStreamingHeader(message.info.id, !isUser && headerMessageId === message.info.id, streamPhase);

    const shouldShowHeader = React.useMemo(() => {
        if (isUser) return true;

        const headerMessageId = assistantHeaderMessageId ?? turnGroupingContext?.headerMessageId;
        if (headerMessageId) {
            const isFirstAssistantInTurn = message.info.id === headerMessageId;

            if (isFirstAssistantInTurn) {
                if (streamPhase === 'completed') {
                    return true;
                }

                const isCurrentlyStreaming = streamPhase === 'streaming' || streamPhase === 'cooldown';
                return hasStartedStreamingHeader || isCurrentlyStreaming;
            }

            return false;
        }

        return true;
    }, [assistantHeaderMessageId, hasStartedStreamingHeader, isUser, turnGroupingContext, streamPhase, message.info.id]);

    const handleCopyCode = React.useCallback((code: string) => {
        void copyTextToClipboard(code).then((result) => {
            if (!result.ok) {
                return;
            }
            setCopiedCode(code);
            afterDelay(2000, () => setCopiedCode(null));
        });
    }, []);

    const headerVariant = isUser ? undefined : (headerVariantRaw ?? (modelHasVariants ? 'Default' : undefined));


    const assistantError = React.useMemo(() => {
        if (isUser) {
            return undefined;
        }
        if (isFollowedByAssistant) {
            return undefined;
        }
        const errorInfo = (message.info as { error?: unknown } | undefined)?.error as
            | { data?: { message?: unknown }; message?: unknown; name?: unknown }
            | undefined;
        if (!errorInfo) {
            return undefined;
        }
        const dataMessage = typeof errorInfo.data?.message === 'string' ? errorInfo.data.message : undefined;
        const errorMessage = typeof errorInfo.message === 'string' ? errorInfo.message : undefined;
        const errorName = typeof errorInfo.name === 'string' ? errorInfo.name : undefined;
        const detail = dataMessage || errorMessage || errorName;
        if (!detail) {
            return undefined;
        }
        if (errorName === 'SessionRetry') {
            return {
                text: `Opencode failed to send a message. Retry attempt info: ${detail}`,
            };
        }
        if (isLikelyProviderAuthFailure(detail)) {
            return {
                text: PROVIDER_AUTH_FAILURE_MESSAGE,
            };
        }
        if (detail.trim().toLowerCase() === 'aborted') {
            return {
                text: t('chat.message.turnStopped'),
            };
        }
        return {
            text: `Opencode failed to send message with error: ${detail}`,
        };
    }, [isFollowedByAssistant, isUser, message.info, t]);

    const assistantErrorText = assistantError?.text;
    const assistantErrorResponseBody = assistantErrorText && message.info.role === 'assistant'
        ? message.info.error?.response?.body.trim() || undefined
        : undefined;

    const messageTextContent = React.useMemo(() => {
        if (isUser) {
            return flattenUserTextParts(visibleParts);
        }

        const text = flattenAssistantTextParts(visibleParts);
        if (text.length > 0) {
            return text;
        }

        if (assistantErrorText && assistantErrorText.trim().length > 0) {
            return assistantErrorText;
        }

        return '';
    }, [assistantErrorText, visibleParts, isUser]);

    const hasTextContent = messageTextContent.length > 0;

    const earlierAssistantText = isUser ? undefined : turnGroupingContext?.earlierAssistantText;

    const handleCopyMessage = React.useCallback(async () => {
        let result;
        if (isUser) {
            result = await copyTextToClipboard(messageTextContent);
        } else {
            result = await copyAssistantText(messageTextContent);
        }
        if (!result.ok) {
            return false;
        }
        if (isUser) {
            setCopiedMessage(true);
            afterDelay(2000, () => setCopiedMessage(false));
        }
        return true;
    }, [isUser, messageTextContent]);

    const handleSaveAsSnippet = React.useCallback(() => {
        useSnippetsStore.getState().openQuickCreate({ content: messageTextContent });
    }, [messageTextContent]);

    const handleCopyTurn = React.useCallback(async () => {
        const turnText = [...(earlierAssistantText ?? []), messageTextContent].filter((text) => text.length > 0).join('\n\n');
        const result = await copyAssistantText(turnText);
        return result.ok;
    }, [earlierAssistantText, messageTextContent]);

    const handleRevert = React.useCallback(() => {
        if (!sessionId || !message.info.id) return;
        void useSessionUIStore.getState().revertToMessage(sessionId, message.info.id).catch(() => undefined);
    }, [sessionId, message.info.id]);

    const guestActionEntries = useGuestActions();
    const messageRecordRef = React.useRef(message);
    messageRecordRef.current = message;
    const guestMessageActions = React.useMemo<MessageExtraAction[] | undefined>(() => {
        if (guestActionEntries.length === 0 || !sessionId) return undefined;
        const entries = guestMessageActionsFor(guestActionEntries, isUser ? 'user' : 'assistant');
        if (entries.length === 0) return undefined;
        return entries.map((entry) => ({
            id: `guest:${entry.guest.id}:${entry.action.id}`,
            label: entry.action.label,
            icon: <GuestIcon icon={entry.icon} iconSrc={entry.iconSrc} className="size-3.5" />,
            onSelect: () => {
                const sessionTitle = useGlobalSessionsStore.getState().entityById.get(sessionId)?.title ?? null;
                const directory = useSessionUIStore.getState().getDirectoryForSession(sessionId);
                const item = buildGuestMessageItem(entry.action.id, { sessionId, sessionTitle, directory }, messageRecordRef.current);
                void runGuestAction(entry, item, t);
            },
        }));
    }, [guestActionEntries, isUser, sessionId, t]);

    const { onSelectMessages, promptUnitKey } = useMessageSelectionEntry({
        sessionId, messageId: message.info.id, isUser, turnId: turnGroupingContext?.turnId, hasTextContent,
    });

    const handleFork = React.useCallback(() => {
        if (!sessionId || !message.info.id) return;
        useSessionUIStore.getState().forkFromMessage(sessionId, message.info.id);
    }, [sessionId, message.info.id]);

    const isStreamingPhase = streamPhase === 'streaming' || streamPhase === 'cooldown';
    const hasEverStreamed = useHasEverStreamedMessage(message.info.id, isStreamingPhase);

    const handleShowPopup = setPopupContent;

    const handlePopupChange = React.useCallback((open: boolean) => {
        setPopupContent((prev) => ({ ...prev, open }));
    }, []);

    const isAnimationSettled = 'animationSettled' in message.info && Boolean(message.info.animationSettled);
    const allowAnimation = shouldAnimateMessage && !isAnimationSettled && !isStreamingPhase && !hasEverStreamed;

    if (shouldHideUserMessage) {
        return null;
    }

    const userMessageRadius = 'var(--radius-xl)';

    return (
        <>
            <div
                className={cn(
                    'group w-full',
                    isUser ? (isMobile ? 'pt-2' : 'pt-4') : 'pt-0',
                    isUser || !isLastSlice || hasTurnGrouping || isFollowedByAssistant || nextIsHiddenUserMessage ? 'pb-0' : 'pb-2'
                )}
                id={isFirstSlice ? `message-${message.info.id}` : undefined}
                data-message-id={message.info.id}
                data-message-slice={sliceName}
                data-message-continues={messageSlice?.to ? '' : undefined}
                data-message-row={messageSlice ? `${messageSlice.index}/${messageSlice.count}` : undefined}
                ref={messageContainerRef}
            >
                <div className="chat-message-column relative">
                    {isUser ? (
                        compactionKind ? (
                            <CompactionMarker kind={compactionKind} />
                        ) : visibleParts.length === 0 && !promptOrigin ? null : (
                            <FadeInOnReveal
                                forceAnimation
                                skipAnimation={!animateUserOnMount}
                                ignoreContextDisabled
                                respectReducedMotion
                            >
                                <div
                                    className={cn('relative flex flex-col items-end', !isMobile ? 'group/user-shell in-data-[turn-sticky-header]:pb-3' : undefined)}
                                    {...(promptUnitKey ? { [MESSAGE_SELECT_UNIT_ATTRIBUTE]: promptUnitKey } : {})}
                                >
                                    <MessageSelectionMark sessionId={sessionId} unitKey={promptUnitKey} kind="prompt" />
                                    <div className={cn('max-w-[85%]', chatSurfaceMode === 'peek' ? 'pb-3' : undefined)}>
                                        {isPending ? (
                                            <span role="status" className="sr-only">{showSteerWait ? t('chat.messageBody.status.waitingForAgent') : null}</span>
                                        ) : null}
                                        <div
                                            style={{
                                                backgroundColor: 'var(--chat-user-message-bg)',
                                                borderRadius: userMessageRadius,
                                                borderBottomRightRadius: 'var(--radius-sm)',
                                            }}
                                            className={cn('px-5 py-3 shadow-none border', showSteerWait ? 'relative border-transparent' : 'border-primary/5')}
                                            data-user-message-bubble=""
                                            data-theme-part="user-message"
                                            data-user-message-waiting={showSteerWait ? '' : undefined}
                                        >
                                            {showSteerWait ? <SteerWaitOutline /> : null}
                                            <MessageBody
                                                messageId={message.info.id}
                                                parts={visibleParts}
                                                isUser={isUser}
                                                isPending={isPending}
                                                isMessageCompleted={isMessageCompleted}
                                                messageFinish={messageFinish}
                                                messageCreatedAt={messageCreatedAt ?? undefined}
                                                 isMobile={isMobile}
                                                 alwaysShowActions={alwaysShowMessageActions}
                                                 hasTouchInput={hasTouchInput}
                                                copiedCode={copiedCode}
                                                onCopyCode={handleCopyCode}
                                                expandedTools={expandedTools}
                                                onToggleTool={handleToggleTool}
                                                onShowPopup={handleShowPopup}
                                                streamPhase={streamPhase}
                                                allowAnimation={allowAnimation}
                                                shouldShowHeader={false}
                                                hasTextContent={hasTextContent}
                                                onCopyMessage={handleCopyMessage}
                                                onCopyLink={handleCopyLink}
                                                copiedMessage={copiedMessage}
                                                onSaveAsSnippet={handleSaveAsSnippet}
                                                onSelectMessages={onSelectMessages}
                                                showReasoningTraces={showReasoningTraces}
                                                agentMention={agentMention}
                                                onRevert={canRevert && !historyActionsLocked ? handleRevert : undefined}
                                                onFork={isUser && canFork && !historyActionsLocked ? handleFork : undefined}
                                                contextPinned={isPinnedIntoContext}
                                                contextPinPending={pinPending}
                                                onToggleContextPin={!historyActionsLocked && canPinIntoContext && messageCreatedAt ? handleToggleContextPin : undefined}
                                                errorMessage={assistantErrorText}
                                                errorResponseBody={assistantErrorResponseBody}
                                                extraActions={guestMessageActions}
                                                promptOrigin={promptOrigin}
                                            />
                                        </div>
                                    </div>
                                    <MessageBody
                                        messageId={message.info.id}
                                        parts={visibleParts}
                                        isUser={isUser}
                                        isPending={isPending}
                                        isMessageCompleted={isMessageCompleted}
                                        messageFinish={messageFinish}
                                        messageCreatedAt={messageCreatedAt ?? undefined}
                                        isMobile={isMobile}
                                        alwaysShowActions={alwaysShowMessageActions}
                                        hasTouchInput={hasTouchInput}
                                        copiedCode={copiedCode}
                                        onCopyCode={handleCopyCode}
                                        expandedTools={expandedTools}
                                        onToggleTool={handleToggleTool}
                                        onShowPopup={handleShowPopup}
                                        streamPhase={streamPhase}
                                        allowAnimation={allowAnimation}
                                        shouldShowHeader={false}
                                        hasTextContent={hasTextContent}
                                        onCopyMessage={handleCopyMessage}
                                        onCopyLink={handleCopyLink}
                                        copiedMessage={copiedMessage}
                                        onSaveAsSnippet={handleSaveAsSnippet}
                                        onSelectMessages={onSelectMessages}
                                        showReasoningTraces={showReasoningTraces}
                                        agentMention={agentMention}
                                        onRevert={canRevert && !historyActionsLocked ? handleRevert : undefined}
                                        onFork={isUser && canFork && !historyActionsLocked ? handleFork : undefined}
                                        contextPinned={isPinnedIntoContext}
                                        contextPinPending={pinPending}
                                        onToggleContextPin={!historyActionsLocked && canPinIntoContext && messageCreatedAt ? handleToggleContextPin : undefined}
                                        errorMessage={assistantErrorText}
                                        errorResponseBody={assistantErrorResponseBody}
                                        userMessagePart="actions"
                                        extraActions={guestMessageActions}
                                    />
                                </div>
                            </FadeInOnReveal>
                        )
                    ) : (
                        <div className="relative">
                            <AssistantFold>
                            <MessageBody
                                sessionId={message.info.sessionID}
                                messageId={message.info.id}
                                parts={visibleParts}
                                isUser={isUser}
                                isMessageCompleted={isMessageCompleted}
                                messageFinish={messageFinish}
                                messageCompletedAt={messageCompletedAt ?? undefined}
                                messageCreatedAt={messageCreatedAt ?? undefined}
                                contextPinned={isPinnedIntoContext}
                                contextPinPending={pinPending}
                                onToggleContextPin={canPinIntoContext && messageCreatedAt ? handleToggleContextPin : undefined}
                                 isMobile={isMobile}
                                 alwaysShowActions={alwaysShowMessageActions}
                                 hasTouchInput={hasTouchInput}
                                copiedCode={copiedCode}
                                onCopyCode={handleCopyCode}
                                expandedTools={expandedTools}
                                onToggleTool={handleToggleTool}
                                onShowPopup={handleShowPopup}
                                streamPhase={streamPhase}
                                allowAnimation={allowAnimation}
                                shouldShowHeader={shouldShowHeader && isFirstSlice}
                                hasTextContent={hasTextContent}
                                onCopyMessage={handleCopyMessage}
                                onCopyTurn={earlierAssistantText ? handleCopyTurn : undefined}
                                onCopyLink={handleCopyLink}
                                copiedMessage={copiedMessage}
                                showReasoningTraces={showReasoningTraces}
                                agentMention={agentMention}
                                turnGroupingContext={turnGroupingContext}
                                errorMessage={assistantErrorText}
                                errorResponseBody={assistantErrorResponseBody}
                                reviewTransferDirection={reviewTransferDirection}
                                footerProviderID={headerProviderID}
                                footerModelName={headerModelName}
                                footerAgentName={headerAgentName}
                                footerVariant={headerVariant}
                                extraActions={guestMessageActions}
                                onSelectMessages={onSelectMessages}
                            />
                            </AssistantFold>
                        </div>
                    )}
                </div>
            </div>
            <React.Suspense fallback={null}>
                <ToolOutputDialog
                    popup={popupContent}
                    onOpenChange={handlePopupChange}
                    isMobile={isMobile}
                />
            </React.Suspense>
        </>
    );
};

const PassThrough: React.FC<{ children: React.ReactNode }> = ({ children }) => <>{children}</>;

export default React.memo(ChatMessage, (prev, next) => {
    return areRenderRelevantMessagesEqual(
        { info: prev.message.info, parts: prev.message.parts },
        { info: next.message.info, parts: next.message.parts }
    )
        && areOptionalRenderRelevantMessagesEqual(
            prev.nextMessage ? { info: prev.nextMessage.info, parts: prev.nextMessage.parts } : undefined,
            next.nextMessage ? { info: next.nextMessage.info, parts: next.nextMessage.parts } : undefined
        )
        && prev.isInActiveTurn === next.isInActiveTurn
        && prev.activeStreamingPhase === next.activeStreamingPhase
        && prev.reviewTransferDirection === next.reviewTransferDirection
        && prev.assistantHeaderMessageId === next.assistantHeaderMessageId
        && prev.animateUserOnMount === next.animateUserOnMount
        && prev.onUserAnimationConsumed === next.onUserAnimationConsumed
        && areRelevantTurnGroupingContextsEqual(
            prev.turnGroupingContext,
            next.turnGroupingContext,
            prev.message.info.id,
            deriveMessageRole(prev.message.info).isUser
        );
});
