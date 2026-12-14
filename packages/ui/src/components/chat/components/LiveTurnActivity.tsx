import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { useI18n } from '@/lib/i18n';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { toAbsoluteFilePath } from '@/lib/path-utils';
import { useUIStore } from '@/stores/useUIStore';
import {
    ActivityRowSkipContext,
    LIVE_ACTIVITY_VISIBLE_ROWS,
    activityRowParts,
    planActivityTrim,
} from '../lib/turns/activityRows';
import type { ChatMessageEntry, TurnRecord } from '../lib/turns/types';
import { getLiveFinalMessage, getShownPages } from '../lib/turns/liveActivity';
import { summarizeLiveActivity, type LiveActivitySummary } from '../lib/turns/liveActivitySummary';
import { LiveActivityCollapse } from './LiveActivityCollapse';
import { LiveFinalActivityContext, LiveTurnHoistedPagesContext, LiveTurnHoistedPlanContext } from './liveActivityContext';
import { FinalPlanCard } from '../message/parts/PlanToolPart';
import { ShownPartCard } from '../message/parts/ShownToolCard';
import { FileContextBadges } from '../message/parts/toolRow/FileContextBadges';
import { renderPathLikeGitChanges } from '../message/parts/toolRow/toolPathRendering';
import { analyzeFileLocation } from '../message/parts/toolRow/fileLocationMeta';
import { getRelativePath } from '../message/parts/toolRow/toolPaths';
import { TurnMessageWindow } from './TurnMessageWindow';
import { useActivityRowGlide, useLiveRowsFloor } from './useActivityRowGlide';
import { foldContentId, finalActivityContentId, useTurnFold } from './useTurnFold';
import { dispatchRowExpand } from '../lib/scroll/timelineScrollIntent';
import { TurnMessageWindowContext, isReaderAtTimelineEnd, openedFoldMessageWindow } from '../lib/turns/turnMessageWindow';
import { renderedPage } from '@/lib/opencode/tools';
import { useCachedSessionNativeTodos } from '@/sync/session-native-todos';
import type { ShownPart } from '../lib/turns/liveActivity';
import { DiffCount } from '@/components/ui/diff-count';

const NO_MESSAGES: ChatMessageEntry[] = [];

const useTurnNativeSteps = (
    turn: TurnRecord,
    hasLaterAssistant: boolean,
    summarySteps: LiveActivitySummary['steps'],
): LiveActivitySummary['steps'] => {
    const currentDirectory = useEffectiveDirectory() ?? '';
    const sessionId = turn.assistantMessages[0]?.info.sessionID ?? turn.userMessage?.info.sessionID ?? null;
    const todosState = useCachedSessionNativeTodos(sessionId, currentDirectory || null, !hasLaterAssistant && !summarySteps);
    if (summarySteps) return summarySteps;
    if (hasLaterAssistant || !('snapshot' in todosState) || !todosState.snapshot) return undefined;
    if (todosState.snapshot.state !== 'active') return undefined;
    const todos = todosState.snapshot.todos;
    if (todos.length === 0) return undefined;
    return {
        done: todos.filter((step) => step.status === 'completed').length,
        total: todos.length,
    };
};

function TurnChangedFilesDrawer({
    files,
    open,
}: {
    files: LiveActivitySummary['changedFiles'];
    open: boolean;
}) {
    const { t } = useI18n();
    const currentDirectory = useEffectiveDirectory() ?? '';
    const runtime = React.useContext(RuntimeAPIContext);
    const mobileActions = useMobileAppActions();
    if (!open || files.length === 0) return null;

    const openFile = (rawPath: string) => {
        const absolutePath = toAbsoluteFilePath(currentDirectory, rawPath);
        if (runtime?.editor && runtime.runtime.isVSCode) {
            void runtime.editor.openFile(absolutePath);
            return;
        }
        useUIStore.getState().openContextFile(currentDirectory, absolutePath);
        mobileActions?.openFiles();
    };

    return (
        <div className="chat-message-column" data-turn-changed-files-drawer="">
            <div className="oc-tile mt-1 mb-1 rounded-lg px-2 py-1.5 space-y-0.5">
                {files.map((file) => {
                    const locationMeta = analyzeFileLocation(file.path, currentDirectory);
                    const displayPath = locationMeta.location ? locationMeta.displayPath : getRelativePath(file.path, currentDirectory);
                    return (
                        <button
                            key={file.path}
                            type="button"
                            className="flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-start typography-meta hover:bg-interactive-hover"
                            onClick={(event) => {
                                event.stopPropagation();
                                openFile(file.path);
                            }}
                            title={file.path}
                        >
                            <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
                            <span className="min-w-0 flex-1 overflow-hidden">
                                {renderPathLikeGitChanges(displayPath)}
                            </span>
                            <FileContextBadges rawPath={file.path} currentDirectory={currentDirectory} />
                            {file.additions !== undefined && file.deletions !== undefined ? (
                                <DiffCount added={file.additions} removed={file.deletions} className="shrink-0 typography-meta" />
                            ) : file.inferred ? (
                                <span className="shrink-0 typography-micro text-muted-foreground">
                                    {t('chat.toolVis.turnFiles.inferred')}
                                </span>
                            ) : null}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function useActivityTrim(messages: ChatMessageEntry[], expanded: boolean, excluded: ReadonlySet<string> | undefined) {
    const showReasoning = useUIStore((state) => state.showReasoningTraces);
    const fileChangesOnly = useUIStore((state) => state.conciseTranscript && state.transcriptFileChangesOnly);
    const hideFileOperations = useUIStore((state) => state.conciseTranscript && state.transcriptFileChangesOnly && state.transcriptHideFileOperations);
    return React.useMemo(() => expanded ? null : planActivityTrim(
        messages.map((message) => activityRowParts(message.parts, showReasoning, excluded, fileChangesOnly, hideFileOperations).length),
        LIVE_ACTIVITY_VISIBLE_ROWS,
    ), [messages, expanded, excluded, showReasoning, fileChangesOnly, hideFileOperations]);
}

interface LiveTurnActivityProps {
    turn: TurnRecord;
    hasLaterAssistant: boolean;
    expanded: boolean;
    onToggle: () => void;
    renderMessage: (message: ChatMessageEntry) => React.ReactNode;
}

export function LiveTurnActivity({ turn, hasLaterAssistant, expanded, onToggle, renderMessage }: LiveTurnActivityProps) {
    const { t } = useI18n();
    const contentId = React.useId();
    const finalContentId = React.useId();
    const finalMessage = getLiveFinalMessage(turn.assistantMessages);
    const finalPlan = turn.finalPlan;
    const planParts = finalPlan?.sourcePartIDs ?? null;
    const activityMessages = React.useMemo(
        () => (finalMessage ? turn.assistantMessages.filter((message) => message !== finalMessage) : turn.assistantMessages),
        [finalMessage, turn.assistantMessages],
    );
    const settled = Boolean(finalMessage) || hasLaterAssistant;
    const isExpanded = !settled || expanded;
    const trim = useActivityTrim(activityMessages, expanded, planParts ?? undefined);
    const shownMessages = React.useMemo(
        () => (trim && trim.hiddenMessages > 0 ? activityMessages.slice(trim.hiddenMessages) : activityMessages),
        [activityMessages, trim],
    );
    const skippedMessageId = trim && trim.skipRows > 0 ? shownMessages[0]?.info.id : undefined;
    const skippedRows = trim?.skipRows ?? 0;
    const rowSkip = React.useMemo(
        () => (skippedMessageId ? { messageId: skippedMessageId, rows: skippedRows } : null),
        [skippedMessageId, skippedRows],
    );
    const hiddenRows = trim?.hiddenRows ?? 0;
    const rowsRef = React.useRef<HTMLDivElement>(null);
    useActivityRowGlide(rowsRef, hiddenRows, !settled && !expanded);
    const previouslySettled = React.useRef(settled);
    const animateFinalCollapse = settled && !previouslySettled.current;
    React.useLayoutEffect(() => { previouslySettled.current = settled; }, [settled]);
    const pages = React.useMemo(() => getShownPages(turn.assistantMessages), [turn.assistantMessages]);
    const hoistedPages = React.useMemo(() => new Set(pages.map((part) => part.id)), [pages]);
    const finalContext = React.useMemo(() => finalMessage ? {
        messageId: finalMessage.info.id, expanded: isExpanded, contentId: finalContentId, animateCollapse: animateFinalCollapse, pages,
    } : null, [finalMessage, isExpanded, finalContentId, animateFinalCollapse, pages]);
    const summary = React.useMemo(() => settled ? summarizeLiveActivity(turn.assistantMessages) : null,
        [settled, turn.assistantMessages]);
    const activeSteps = useTurnNativeSteps(turn, hasLaterAssistant, summary?.steps);
    const [filesDrawerOpen, setFilesDrawerOpen] = React.useState(false);
    const fileLabel = summary && summary.files > 0
        ? t(summary.files === 1 ? 'chat.liveActivity.changedFile' : 'chat.liveActivity.changedFiles', { count: summary.files })
        : null;
    const details = [
        activeSteps ? t('chat.toolVis.steps.activeProgress', { done: activeSteps.done, total: activeSteps.total }) : null,
        summary?.explored ? t('chat.liveActivity.explored') : null,
        summary && summary.commands > 0 ? t(summary.commands === 1 ? 'chat.liveActivity.ranCommand' : 'chat.liveActivity.ranCommands', { count: summary.commands }) : null,
        summary?.researched ? t('chat.liveActivity.researched') : null,
        summary && summary.subagents > 0 ? t(summary.subagents === 1 ? 'chat.liveActivity.usedSubagent' : 'chat.liveActivity.usedSubagents', { count: summary.subagents }) : null,
    ].filter(Boolean).join(' · ');
    const label = (
        <>
            <Icon name="stack" className="size-3.5 shrink-0 text-[var(--tools-icon)]" />
            <span className="shrink-0 font-semibold text-[var(--tools-title)]">{t('chat.liveActivity.title')}</span>
            <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3 shrink-0" />
            {fileLabel ? (
                <span className="flex min-w-0 items-center gap-1 typography-meta @min-[560px]:shrink-0">
                    <span className="truncate">{fileLabel}</span>
                    {summary?.hasCompleteDiff && (summary.additions > 0 || summary.deletions > 0) ? (
                        <DiffCount added={summary.additions} removed={summary.deletions} />
                    ) : null}
                </span>
            ) : null}
            {details ? <span className="hidden min-w-0 flex-1 truncate text-start typography-meta @min-[560px]:inline" title={details}>{fileLabel ? '· ' : ''}{details}</span> : null}
            {!settled && hiddenRows > 0 ? (
                <span className="shrink-0 typography-meta">{t('chat.liveActivity.moreRows', { count: hiddenRows })}</span>
            ) : null}
        </>
    );
    const windowStore = React.useContext(TurnMessageWindowContext);
    const handleToggle = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        if (!expanded && windowStore) {
            windowStore.setRange(turn.turnId, openedFoldMessageWindow(activityMessages.length, isReaderAtTimelineEnd(event.currentTarget)));
        }
        onToggle();
    }, [activityMessages.length, expanded, onToggle, turn.turnId, windowStore]);
    const headerClass = 'min-w-0 flex-1 justify-start normal-case !ps-px !pe-2 text-[var(--tools-description)] hover:!bg-transparent active:!bg-transparent';
    return (
        <LiveTurnHoistedPagesContext.Provider value={hoistedPages}>
          <LiveTurnHoistedPlanContext.Provider value={planParts}>
            <div className="relative z-0" data-live-turn-activity={turn.turnId}>
                <div className="chat-message-column @container">
                    <div className="mt-1 flex min-w-0 items-center gap-1">
                        <Button variant="ghost" size="sm" className={headerClass} onClick={handleToggle}
                            aria-expanded={expanded} aria-controls={finalMessage ? `${contentId} ${finalContentId}` : contentId}>
                            {label}
                        </Button>
                        {summary && summary.changedFiles.length > 0 && !expanded ? (
                            <Button
                                variant="ghost"
                                size="xs"
                                className="shrink-0 text-muted-foreground hover:text-foreground"
                                aria-pressed={filesDrawerOpen}
                                aria-label={t('chat.toolVis.turnFiles.toggle')}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    setFilesDrawerOpen((open) => !open);
                                }}
                            >
                                <Icon name="file-list-2" className="size-3.5" />
                            </Button>
                        ) : null}
                    </div>
                </div>
                {summary && !expanded ? <TurnChangedFilesDrawer files={summary.changedFiles} open={filesDrawerOpen} /> : null}
                <LiveActivityCollapse expanded={isExpanded} id={contentId}>
                    <div ref={rowsRef}>
                        <ActivityRowSkipContext.Provider value={rowSkip}>
                            <TurnMessageWindow turnId={turn.turnId} messages={shownMessages} renderMessage={renderMessage} />
                        </ActivityRowSkipContext.Provider>
                    </div>
                </LiveActivityCollapse>
                {!finalMessage && pages.length > 0 ? <TurnPages pages={pages} /> : null}
                {finalPlan ? <FinalPlanCard plan={finalPlan} /> : null}
                <LiveFinalActivityContext.Provider value={finalContext}>
                    {finalMessage ? renderMessage(finalMessage) : null}
                </LiveFinalActivityContext.Provider>
            </div>
          </LiveTurnHoistedPlanContext.Provider>
        </LiveTurnHoistedPagesContext.Provider>
    );
}

interface TurnFoldProps {
    turn: TurnRecord;
    hasLaterAssistant: boolean;
    expanded: boolean;
    finalMessageId: string | undefined;
    onToggle: () => void;
    renderMessage: (message: ChatMessageEntry) => React.ReactNode;
}


export function TurnFold({ turn, hasLaterAssistant, expanded, finalMessageId, onToggle, renderMessage }: TurnFoldProps) {
    const { t } = useI18n();
    const { finalMessage, activityMessages, settled, isExpanded, pages } = useTurnFold(turn, hasLaterAssistant, expanded, finalMessageId);
    const finalPlan = turn.finalPlan;
    const planParts = finalPlan?.sourcePartIDs ?? null;
    const trim = useActivityTrim(activityMessages, expanded, planParts ?? undefined);
    const shownMessages = React.useMemo(
        () => (trim && trim.hiddenMessages > 0 ? activityMessages.slice(trim.hiddenMessages) : activityMessages),
        [activityMessages, trim],
    );
    const skippedMessageId = trim && trim.skipRows > 0 ? shownMessages[0]?.info.id : undefined;
    const skippedRows = trim?.skipRows ?? 0;
    const rowSkip = React.useMemo(
        () => (skippedMessageId ? { messageId: skippedMessageId, rows: skippedRows } : null),
        [skippedMessageId, skippedRows],
    );
    const hiddenRows = trim?.hiddenRows ?? 0;
    const rowsRef = React.useRef<HTMLDivElement>(null);
    const previewFloorRef = React.useRef<HTMLDivElement>(null);
    const previewRef = React.useRef<HTMLDivElement>(null);
    useActivityRowGlide(rowsRef, hiddenRows, !settled && !expanded);
    useLiveRowsFloor(previewFloorRef, previewRef, !settled && !expanded);
    const lastPageMessageId = !finalMessage && pages.length > 0 ? pages[pages.length - 1]?.messageID : undefined;
    const [messagesAbovePages, messagesBelowPages] = React.useMemo(() => {
        const pageIndex = lastPageMessageId ? activityMessages.findIndex((message) => message.info.id === lastPageMessageId) : -1;
        if (pageIndex < 0) return [shownMessages, NO_MESSAGES];
        const split = Math.max(0, pageIndex + 1 - (activityMessages.length - shownMessages.length));
        return [shownMessages.slice(0, split), shownMessages.slice(split)];
    }, [activityMessages, lastPageMessageId, shownMessages]);
    const summary = React.useMemo(() => settled ? summarizeLiveActivity(turn.assistantMessages) : null,
        [settled, turn.assistantMessages]);
    const activeSteps = useTurnNativeSteps(turn, hasLaterAssistant, summary?.steps);
    const [filesDrawerOpen, setFilesDrawerOpen] = React.useState(false);
    const fileLabel = summary && summary.files > 0
        ? t(summary.files === 1 ? 'chat.liveActivity.changedFile' : 'chat.liveActivity.changedFiles', { count: summary.files })
        : null;
    const details = [
        activeSteps ? t('chat.toolVis.steps.activeProgress', { done: activeSteps.done, total: activeSteps.total }) : null,
        summary?.explored ? t('chat.liveActivity.explored') : null,
        summary && summary.commands > 0 ? t(summary.commands === 1 ? 'chat.liveActivity.ranCommand' : 'chat.liveActivity.ranCommands', { count: summary.commands }) : null,
        summary?.researched ? t('chat.liveActivity.researched') : null,
        summary && summary.subagents > 0 ? t(summary.subagents === 1 ? 'chat.liveActivity.usedSubagent' : 'chat.liveActivity.usedSubagents', { count: summary.subagents }) : null,
    ].filter(Boolean).join(' · ');
    const label = (
        <>
            <Icon name="stack" className="size-3.5 shrink-0 text-[var(--tools-icon)]" />
            <span className="shrink-0 font-semibold text-[var(--tools-title)]">{t('chat.liveActivity.title')}</span>
            <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3 shrink-0" />
            {fileLabel ? (
                <span className="flex min-w-0 items-center gap-1 typography-meta @min-[560px]:shrink-0">
                    <span className="truncate">{fileLabel}</span>
                    {summary?.hasCompleteDiff && (summary.additions > 0 || summary.deletions > 0) ? (
                        <DiffCount added={summary.additions} removed={summary.deletions} />
                    ) : null}
                </span>
            ) : null}
            {details ? <span className="hidden min-w-0 flex-1 truncate text-start typography-meta @min-[560px]:inline" title={details}>{fileLabel ? '· ' : ''}{details}</span> : null}
            {!settled && hiddenRows > 0 ? (
                <span className="shrink-0 typography-meta">{t('chat.liveActivity.moreRows', { count: hiddenRows })}</span>
            ) : null}
        </>
    );
    const handleToggle = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        if (!expanded) dispatchRowExpand(event.currentTarget);
        onToggle();
    }, [expanded, onToggle]);
    const headerClass = 'min-w-0 flex-1 justify-start normal-case !ps-px !pe-2 text-[var(--tools-description)] hover:!bg-transparent active:!bg-transparent';
    const contentId = foldContentId(turn.turnId);
    return (
        <div className="relative z-0" data-live-turn-activity={turn.turnId}>
            <div className="chat-message-column @container">
                <div className="mt-1 flex min-w-0 items-center gap-1">
                    <Button variant="ghost" size="sm" className={headerClass} onClick={handleToggle}
                        aria-expanded={expanded} aria-controls={finalMessage ? `${contentId} ${finalActivityContentId(turn.turnId)}` : contentId}>
                        {label}
                    </Button>
                    {summary && summary.changedFiles.length > 0 && !expanded ? (
                        <Button
                            variant="ghost"
                            size="xs"
                            className="shrink-0 text-muted-foreground hover:text-foreground"
                            aria-pressed={filesDrawerOpen}
                            aria-label={t('chat.toolVis.turnFiles.toggle')}
                            onClick={(event) => {
                                event.stopPropagation();
                                setFilesDrawerOpen((open) => !open);
                            }}
                        >
                            <Icon name="file-list-2" className="size-3.5" />
                        </Button>
                    ) : null}
                </div>
            </div>
            {summary && !expanded ? <TurnChangedFilesDrawer files={summary.changedFiles} open={filesDrawerOpen} /> : null}
            {expanded ? null : (
                <div ref={previewFloorRef}>
                    <div ref={previewRef}>
                        <LiveActivityCollapse expanded={isExpanded} id={contentId}>
                            <div ref={rowsRef}>
                                <ActivityRowSkipContext.Provider value={rowSkip}>
                                    {messagesAbovePages.map((message) => (
                                        <React.Fragment key={message.info.id}>{renderMessage(message)}</React.Fragment>
                                    ))}
                                </ActivityRowSkipContext.Provider>
                            </div>
                        </LiveActivityCollapse>
                        {!finalMessage && pages.length > 0 ? <TurnPages pages={pages} /> : null}
                        {messagesBelowPages.length > 0 ? (
                            <ActivityRowSkipContext.Provider value={rowSkip}>
                                {messagesBelowPages.map((message) => (
                                    <React.Fragment key={message.info.id}>{renderMessage(message)}</React.Fragment>
                                ))}
                            </ActivityRowSkipContext.Provider>
                        ) : null}
                    </div>
                </div>
            )}
            {finalPlan ? <FinalPlanCard plan={finalPlan} /> : null}
        </div>
    );
}

function TurnPages({ pages }: { pages: ReturnType<typeof getShownPages> }) {
    return (
        <div className="chat-message-column">
            {pages.map((part) => <TurnPage key={part.id} part={part} />)}
        </div>
    );
}

function TurnPage({ part }: { part: ShownPart }) {
    const page = part.type === 'tool' ? renderedPage(part.tool, part.state) : null;
    if (!page?.ui || page.ask.kind !== 'show') return <ShownPartCard part={part} />;
    return (
        <div data-ui-render-hoisted="true">
            <ShownPartCard part={part} />
        </div>
    );
}

export function TurnPagesRow({ turn }: { turn: TurnRecord }) {
    const pages = React.useMemo(() => getShownPages(turn.assistantMessages), [turn.assistantMessages]);
    return pages.length > 0 ? <TurnPages pages={pages} /> : null;
}
