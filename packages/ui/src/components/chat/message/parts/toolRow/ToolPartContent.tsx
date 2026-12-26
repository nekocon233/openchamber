import { scriptPresentation } from './scriptPresentation';
import { shellTitleFromCallInput } from '@/lib/opencode/background-shell';
import { isNativeSessionId } from '@/lib/native-agents/ids';
import { parseTaskMetadataBlock, type TaskToolSummaryEntry, normalizeTaskSummaryEntries, readTaskSessionIdFromRecord, readTaskSessionIdFromOutput } from "../taskToolModel";
import { isAntigravityToolPart } from "./subagentChildSession";
import { getRelativePath } from "./toolPaths";
import { isReplacementPreview, getDiffPatchEntries, getToolFallbackDiff } from "../toolDiffUtils";
import { writeInputOf, addedFilePatch } from "../conciseDiffRows";
import { type ConciseDiffFile, ConciseDiff } from "../ConciseDiff";
import { TaskToolSummary } from "./TaskToolSummary";
import { type ConciseToolStatus, ConciseToolHeader } from "../ConciseToolHeader";
import { getConciseToolName, getConciseToolResult } from "../conciseToolRow";
import { attributedFileChanges, isTaskChange } from '../toolRenderUtils';
import { hasMutatingShellCommand } from '../shellCommands';
import { shellPreviewFiles } from '../shellInputPreview';
import { ShellConflictPreview } from '../ShellConflictPreview';
import { ShellIndexedPreview } from '../ShellIndexedPreview';
import { conflictCommand } from '../shellEdits';
import { ChangedFilesWithoutDiff } from "../ChangedFilesWithoutDiff";
import { ConciseChecklistPreview, TaskCreateInlinePreview } from './TaskAndChecklistViews';
import { isMonitorTool } from './coordinationToolModel';
import { ConciseVerificationFailurePreview, ShellInsightQuickLink } from './ShellInsightViews';
import { shellInsightIconName, shellInsightTitle } from './shellInsightModel';
import { useStructuredToolRow } from './useStructuredToolRow';
import { planTitleOf, readPlanPart } from '../../planPart';
import { FileContextBadges } from './FileContextBadges';
import React from 'react';
import { z } from 'zod';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { cn } from '@/lib/utils';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useUIStore } from '@/stores/useUIStore';
import { selectConfigAgentsForDirectory, useConfigStore } from '@/stores/useConfigStore';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/icon/Icon';
import { MinDurationShineText } from '../MinDurationShineText';
import { getToolIcon } from '../toolPresentation';
import { guestToolHeaderReadsOutput, renderGuestToolHeader, useGuestToolPresentation } from '@/lib/guests/tool-presentation';
import { useGuestToolAccents } from '@/lib/guests/useGuestToolAccents';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { useI18n } from '@/lib/i18n';
import { useChatTranscriptDirectory } from '@/components/chat/chatColumnSession';
import { dispatchRowExpand } from '@/components/chat/lib/scroll/timelineScrollIntent';
import {
    checklistToolItems,
    executeNamespace,
    isChecklistTool,
    isEditTool,
    isExecuteTool,
    isFileChangeTool,
    isPatchTool,
    isShellTool,
    isSubagentTool,
    isWriteTool,
    normalizeToolName,
    subagentAgent,
} from '@/lib/opencode/tools';
import { ApplyPatchFileButtons } from '../ApplyPatchFileButtons';
import { useToolContentCompletion } from '@/hooks/useToolContentCompletion';
import { DiffCount } from '@/components/ui/diff-count';
import type { ToolStateWithMetadata, ToolPartProps, ToolRowHeader } from './types';
import { TOOL_ROW_TITLE_CLASS, TOOL_ROW_DESCRIPTION_CLASS, TOOL_ERROR_ICON_STYLE, TOOL_NORMAL_ICON_STYLE, TOOL_ERROR_TITLE_STYLE, TOOL_NORMAL_TITLE_STYLE } from './toolRowStyles';
import { LiveDuration } from './LiveDuration';
import { useDeferredExpandedContent } from '@/hooks/useDeferredExpandedContent';
import { parseDiffStats, parseWriteLineCount, shellFileSummary } from './toolChangeSummary';
import { getToolDescriptionPath, toolDisplayName, getToolDescription, describeOpenChamberRow, describeOpencodeRow, describeTaskChange } from './toolDescriptions';
import { SHELL_TOKEN_CLASS, tokenizeShellCommand } from './shellCommandPreview';
import { ShellCallLabel } from './ShellCallLabel';
import { SHELL_DESCRIBED_NAME_CLASS } from './shellCallLabelClasses';
import { OpenSubtaskButton } from './OpenSubtaskButton';
import { renderAnimatedPathWithIcon, renderShellFileLabel } from './toolPathRendering';
import { ToolRowBody } from './ToolRowBody';
import { useToolRowTiming } from './useToolRowTiming';
import { useToolRowOpenActions } from './useToolRowOpenActions';

const COLLAPSED_CHANGED_FILE_NAMES = 5;
const optionalDescription = z.string().optional();
const TOOL_SHELL_TITLE_STYLE: React.CSSProperties = { color: 'var(--tools-title)' };

const renderShellCommandTokens = (command: string): React.ReactNode => (
    tokenizeShellCommand(command).map((token, index) => (
        token.kind === 'plain'
            ? token.text
            : <span key={index} className={SHELL_TOKEN_CLASS[token.kind]}>{token.text}</span>
    ))
);

export const ToolPartContent: React.FC<ToolPartProps & { header?: ToolRowHeader; subagentSessionId?: string }> = ({
    part,
    isExpanded: pinned,
    scriptSource,
    onToggle: toggleRow,
    isMobile,
    onShowPopup,
    animateTailText = true,
    failureReason,
    header,
    subagentSessionId,
}) => {
    const { t } = useI18n();
    const rowRef = React.useRef<HTMLDivElement>(null);
    const [closedId, setClosedId] = React.useState<string>();
    const liveGroup = isExecuteTool(part.tool) && part.state.status === 'running'
        && Array.isArray(part.state.metadata?.toolCalls) && part.state.metadata.toolCalls.length > 1;
    const isExpanded = pinned || (liveGroup && closedId !== part.id);
    const onToggle = (toolId: string) => {
        if (liveGroup) setClosedId(toolId);
        if (isExpanded && !pinned) return;
        if (!isExpanded) dispatchRowExpand(rowRef.current);
        toggleRow(toolId);
    };
    const state = part.state;
    const stateWithData: ToolStateWithMetadata = state;
    const metadata = stateWithData.metadata;
    const input = stateWithData.input;
    const showToolFileIcons = useUIStore((s) => s.showToolFileIcons);
    const isClaudeCodeStyle = useUIStore((s) => s.chatTranscriptStyle === 'claude-code');
    const foldFileEdits = useUIStore((s) => s.transcriptFoldFileEdits) && isClaudeCodeStyle;
    const currentDirectory = useEffectiveDirectory() ?? '';
    const storeDirectory = useChatTranscriptDirectory();
    const agents = useConfigStore((store) => selectConfigAgentsForDirectory(store, storeDirectory));

    const normalizedPartTool = normalizeToolName(part.tool);
    const isTaskTool = isSubagentTool(normalizedPartTool);
    const presentation = useGuestToolPresentation(part.tool);

    const status: string = state.status;
    const isFinalized = status === 'completed' || status === 'error' || status === 'aborted' || status === 'failed' || status === 'timeout' || status === 'cancelled';
    const isError = status === 'error' || status === 'failed';

    const { isActive, effectiveTimeStart, effectiveTimeEnd } = useToolRowTiming(part.id, stateWithData.time, isFinalized);

    const [headerActionsSlot, setHeaderActionsSlot] = React.useState<HTMLSpanElement | null>(null);

    const shouldTreatAsFinalized = isFinalized;

    const partMetadata = (part as unknown as { metadata?: unknown }).metadata;

    const taskOutputString = React.useMemo(() => {
        return typeof stateWithData.output === 'string' ? stateWithData.output : undefined;
    }, [stateWithData.output]);

    const parsedTaskMetadata = React.useMemo(() => {
        return parseTaskMetadataBlock(taskOutputString);
    }, [taskOutputString]);

    const metadataTaskSummaryEntries = React.useMemo<TaskToolSummaryEntry[]>(() => {
        if (!isTaskTool) {
            return [];
        }
        const candidateSummary = (metadata as { summary?: unknown; entries?: unknown; tools?: unknown; calls?: unknown } | undefined);
        const normalized = normalizeTaskSummaryEntries(
            candidateSummary?.summary ?? candidateSummary?.entries ?? candidateSummary?.tools ?? candidateSummary?.calls
        );

        if (normalized.length > 0) {
            return normalized;
        }

        return parsedTaskMetadata.summaryEntries;
    }, [isTaskTool, metadata, parsedTaskMetadata.summaryEntries]);

    const authoritativeTaskSessionId = React.useMemo<string | undefined>(() => {
        if (!isTaskTool) {
            return undefined;
        }

        // Current OpenCode publishes this authoritative join while the Task is
        // running. The remaining sources only support older persisted parts.
        const metadataSessionId = readTaskSessionIdFromRecord(metadata);
        if (metadataSessionId) {
            return metadataSessionId;
        }

        const partLevelSessionId = readTaskSessionIdFromRecord(partMetadata);
        if (partLevelSessionId) {
            return partLevelSessionId;
        }

        if (parsedTaskMetadata.sessionId) {
            return parsedTaskMetadata.sessionId;
        }
        return readTaskSessionIdFromOutput(taskOutputString);
    }, [isTaskTool, metadata, parsedTaskMetadata.sessionId, partMetadata, taskOutputString]);

    // SubagentToolPartContent recovers a running Task's child from the child
    // session records (useSubagentChildSessionId) and passes it in.
    const taskSessionId = authoritativeTaskSessionId ?? subagentSessionId;
    const antigravityPart = isAntigravityToolPart(part);
    const nativeDetails = React.useMemo(() => antigravityPart
        ? z.object({
            nativeOutputTruncated: z.boolean().optional(),
            nativeSubagents: z.array(z.object({ sessionID: z.string(), title: z.string(), agent: z.string() })).optional(),
        }).safeParse(metadata).data
        : undefined, [metadata, antigravityPart]);

    // The file changes a command's CLI recorded; null for every other call.
    const hideFileOperations = useUIStore((store) => store.chatTranscriptStyle === 'claude-code' && store.transcriptFileChangesOnly && store.transcriptHideFileOperations);
    const shellInput = isShellTool(normalizedPartTool) && !presentation && metadata?.openchamberToolSource !== 'mcp' ? input : null;
    const suppressShellFileView = React.useMemo(
        () => hideFileOperations && shellInput !== null && hasMutatingShellCommand(shellInput),
        [hideFileOperations, shellInput],
    );
    const recordedChanges = React.useMemo(
        () => (suppressShellFileView ? null : attributedFileChanges(part.tool, input, metadata)),
        [input, metadata, part.tool, suppressShellFileView],
    );
    const fileMetadata = recordedChanges ? metadata : undefined;
    const shellFiles = React.useMemo(() => shellInput && !suppressShellFileView
        ? shellFileSummary(shellInput, fileMetadata, recordedChanges, currentDirectory, t)
        : null, [shellInput, suppressShellFileView, fileMetadata, recordedChanges, currentDirectory, t]);
    const showCommandPreview = ((isClaudeCodeStyle && !foldFileEdits) || isExpanded) && status === 'completed' && !recordedChanges && metadata?.nativeInputTruncated !== true;
    const previewFiles = React.useMemo(() => showCommandPreview && shellFiles?.tool ? shellPreviewFiles(shellFiles.files) : [],
        [shellFiles, showCommandPreview]);
    const recordedPaths = React.useMemo(
        () => recordedChanges?.withoutDiff.map((path) => getRelativePath(path, currentDirectory)) ?? [],
        [currentDirectory, recordedChanges],
    );
    const diffStats = React.useMemo(() => {
        if (isReplacementPreview(metadata)) return null;
        // A total that leaves out files without a diff would read as complete.
        if (recordedChanges) return recordedChanges.complete ? parseDiffStats(metadata) : null;
        return (isExecuteTool(normalizedPartTool) || isEditTool(normalizedPartTool) || isPatchTool(normalizedPartTool))
            ? parseDiffStats(metadata)
            : null;
    }, [metadata, normalizedPartTool, recordedChanges]);
    const writtenInput = React.useMemo(
        () => (isWriteTool(normalizedPartTool) && metadata?.nativeInputTruncated !== true ? writeInputOf(input) : null),
        [input, metadata?.nativeInputTruncated, normalizedPartTool],
    );
    const writeLineCount = React.useMemo(() => {
        return writtenInput && !isError ? parseWriteLineCount(input) : null;
    }, [input, isError, writtenInput]);
    // The concise transcript shows under a file change what it did. A write
    // whose metadata carries no diff shows its content as added.
    const conciseDiffFiles = React.useMemo((): ConciseDiffFile[] => {
        if (!isClaudeCodeStyle || foldFileEdits || status !== 'completed') return [];
        if (!recordedChanges && !isFileChangeTool(normalizedPartTool)) return [];
        const entries = getDiffPatchEntries(metadata, getToolFallbackDiff(metadata), (path) => getRelativePath(path, currentDirectory))
            .filter((entry) => entry.renderMode === 'diff');
        if (recordedChanges && shellFiles && !shellFiles.single) {
            const byPath = new Map(entries.map((entry) => [getRelativePath(entry.filePath ?? entry.title, currentDirectory), entry]));
            return shellFiles.files.map(({ path, label }) => {
                const entry = byPath.get(path);
                return { id: entry?.id ?? path, title: path, operation: label, patch: entry?.patch ?? '' };
            });
        }
        if (entries.length > 0) return entries;
        return writtenInput && writtenInput.content.length > 0
            ? [{ id: 'write', title: writtenInput.filePath ?? '', patch: addedFilePatch(writtenInput.content) }]
            : [];
    }, [isClaudeCodeStyle, foldFileEdits, currentDirectory, metadata, normalizedPartTool, recordedChanges, shellFiles, status, writtenInput]);
    const fileTool = shellFiles?.tool;
    const stateOutput = typeof stateWithData.output === 'string' ? stateWithData.output : undefined;
    const commandOutput = stateOutput ?? stateWithData.error;
    const isMultiFileApplyPatch = (isPatchTool(normalizedPartTool) || (fileTool === 'patch' && recordedChanges?.complete && !recordedChanges.shared && status === 'completed'))
        && Array.isArray(metadata?.files) && metadata.files.length > 1;
    const normalizedPart = normalizedPartTool !== part.tool ? { ...part, tool: normalizedPartTool } : part;
    const script = scriptPresentation(part, currentDirectory, t, agents);
    const scriptNamespace = isExecuteTool(part.tool) ? executeNamespace(metadata) : undefined;
    const plainDescription = script?.detail ?? getToolDescription(normalizedPart, state, currentDirectory, t, agents);
    const builtInDescription = describeOpenChamberRow(normalizedPart, input, stateOutput, t)
        ?? describeOpencodeRow(part, plainDescription, t)
        ?? plainDescription;
    const guestHeader = React.useMemo(
        () => (presentation ? renderGuestToolHeader(presentation, { input, output: stateOutput, metadata }) : null),
        [input, metadata, presentation, stateOutput],
    );
    const checklistItems = !presentation && status === 'completed' && metadata?.nativeInputTruncated !== true && isChecklistTool(part.tool)
        ? checklistToolItems(input)
        : null;
    const rowPhase: 'running' | 'done' | 'failed' = isError ? 'failed' : isFinalized ? 'done' : 'running';
    const {
        shellInsight,
        primaryShellInsight,
        checkOutcome,
        secondaryShellMilestone,
        rawFilePath,
        fileLocationMeta,
        inlineChecklistItems,
        parsedTaskCreate,
        resolvedTaskSubject,
        structuredDescription,
        suppressLineCount,
    } = useStructuredToolRow({
        partTool: part.tool,
        normalizedPartTool,
        sessionId: part.sessionID,
        currentDirectory,
        status,
        rowPhase,
        hasPresentation: Boolean(presentation),
        input,
        metadata,
        stateOutput: commandOutput,
        shellInput,
        hasFileTool: Boolean(fileTool),
        hasRecordedChanges: Boolean(recordedChanges),
        shellSingleRawPath: shellFiles?.single?.rawPath,
        checklistItems,
        t,
    });
    const shellName = fileTool || primaryShellInsight ? getConciseToolName(normalizedPartTool, part.tool) : undefined;
    const baseDescriptionPath = shellFiles?.single?.path ?? getToolDescriptionPath(normalizedPart, state, currentDirectory);
    const descriptionPath = fileLocationMeta?.location && baseDescriptionPath
        ? fileLocationMeta.displayPath
        : baseDescriptionPath;

    const planTitle = React.useMemo(() => planTitleOf(readPlanPart(part)?.text ?? ''), [part]);
    const description = planTitle || (guestHeader?.subtitle ?? shellFiles?.summary ?? (checklistItems !== null
        ? t('chat.nativeTasks.summary.checklist', { completed: checklistItems.filter((item) => item.status === 'completed').length, total: checklistItems.length })
        : (structuredDescription || builtInDescription)));
    const rowTool = fileTool ?? scriptNamespace ?? (normalizedPartTool || part.tool);
    const isNativeImageView = metadata?.nativeImageView === true;
    const displayName = (planTitle ? t('chat.toolPart.plan.title') : guestHeader?.title)
        ?? (primaryShellInsight ? shellInsightTitle(primaryShellInsight, t)
            : isNativeImageView ? t('chat.toolVis.media.viewImage')
                : isChecklistTool(part.tool) ? t('chat.toolPart.checklist.title') : toolDisplayName(rowTool, t));
    const rowIcon = primaryShellInsight
        ? <Icon name={shellInsightIconName(primaryShellInsight)} className="h-3.5 w-3.5 flex-shrink-0" />
        : isNativeImageView
            ? <Icon name="image" className="h-3.5 w-3.5 flex-shrink-0" />
            : getToolIcon(rowTool, presentation);

    const failureDetail = script?.issue || (isError && !isExpanded ? failureReason : undefined);

    const guestSubtitle = guestHeader?.subtitle ?? null;
    const justificationText = React.useMemo(() => {
        if (guestSubtitle || structuredDescription) {
            return null;
        }
        if (isClaudeCodeStyle && isTaskChange(normalizedPartTool)) {
            return describeTaskChange(input, t);
        }
        if (isShellTool(normalizedPartTool)) {
            if (!shellFiles || shellFiles.summary || !isClaudeCodeStyle) return null;
        }
        if (isPatchTool(normalizedPartTool)) {
            return null;
        }
        if (
            descriptionPath
            && (isPatchTool(normalizedPartTool) || isEditTool(normalizedPartTool) || isWriteTool(normalizedPartTool))
        ) {
            return null;
        }
        const inputDesc = optionalDescription.safeParse(input?.description).data;
        if (inputDesc?.trim()) {
            return inputDesc;
        }
        return null;
    }, [descriptionPath, guestSubtitle, structuredDescription, normalizedPartTool, input, isClaudeCodeStyle, shellFiles, t]);
    const shellTitle = isShellTool(normalizedPartTool) && !guestSubtitle ? shellTitleFromCallInput(input) : undefined;
    const runtime = React.useContext(RuntimeAPIContext);
    const { openApplyPatchFile, handleMainClick, handleMainRowClick, handleMainKeyDown, quickOpenTarget, handleQuickOpen } = useToolRowOpenActions({
        part,
        normalizedPartTool,
        recordedShellFile: Boolean(shellFiles?.single && recordedChanges?.hasDiffs && !recordedChanges.shared && status === 'completed'),
        input,
        metadata,
        currentDirectory,
        isTaskTool,
        onToggle,
    });

    const iconStyle = !isTaskTool && isError ? TOOL_ERROR_ICON_STYLE : TOOL_NORMAL_ICON_STYLE;
    const accent = useGuestToolAccents(storeDirectory ?? undefined)?.(part);
    const titleStyle = !isTaskTool && isError ? TOOL_ERROR_TITLE_STYLE : accent ? { color: accent } : TOOL_NORMAL_TITLE_STYLE;
    // The concise transcript folds a subagent's calls away like any tool's details.
    const usesTaskSummary = isTaskTool && (isClaudeCodeStyle || isNativeSessionId(part.sessionID) || metadataTaskSummaryEntries.length > 0);
    const shouldRenderTaskSummary = useDeferredExpandedContent(usesTaskSummary && (isClaudeCodeStyle
        ? isExpanded
        : (metadataTaskSummaryEntries.length > 0 || isActive || shouldTreatAsFinalized || !!taskSessionId)));
    const shouldRenderExpandedContent = useDeferredExpandedContent(!usesTaskSummary && isExpanded);
    const contentCompletion = useToolContentCompletion(
        part,
        shouldRenderExpandedContent || (presentation !== null && guestToolHeaderReadsOutput(presentation)),
        storeDirectory ?? undefined,
    );
    const showsDuration = (isShellTool(normalizedPartTool) && (!fileTool || !isFinalized))
        || isTaskTool
        || isMonitorTool(normalizedPartTool)
        || part.tool === 'openchamber_image'
        || normalizedPartTool === 'generate_image';
    const editedFile = showCommandPreview && fileTool === 'edit' && shellFiles?.single ? shellFiles.files[0] : undefined;
    const commandPreview = editedFile?.indexed
        ? <ShellIndexedPreview part={part} file={editedFile} replacement={editedFile.indexed} directory={storeDirectory ?? undefined} />
        : previewFiles.length > 0 ? <ConciseDiff files={previewFiles} alwaysNameFiles={!shellFiles?.single} />
        : editedFile && conflictCommand(part.state.input)
            ? <ShellConflictPreview part={part} path={editedFile.rawPath} directory={storeDirectory ?? undefined} />
            : null;

    if (!shouldTreatAsFinalized && !isActive && !isTaskTool) {
        return null;
    }

    const quickOpenButton = quickOpenTarget ? (
        <HoverTooltip label={t('chat.toolPart.openFile')}>
            <button
                type="button"
                onClick={handleQuickOpen}
                className={cn(
                    'oc-row-icon-button flex-shrink-0 inline-flex h-4 w-4 items-center justify-center rounded transition-opacity',
                    'opacity-60 hover:opacity-100 focus-visible:opacity-100',
                )}
                style={{ color: 'var(--tools-icon)' }}
                aria-label={t('chat.toolPart.openFile')}
            >
                <Icon name="external-link" className="h-3 w-3" />
            </button>
        </HoverTooltip>
    ) : null;

    const taskDetails = shouldRenderTaskSummary ? (
        <TaskToolSummary
            entries={metadataTaskSummaryEntries}
            isExpanded={isExpanded}
            isMobile={isMobile}
            output={taskOutputString}
            sessionId={taskSessionId}
            onShowPopup={onShowPopup}
            input={input}
            animateTailText={animateTailText}
            isActive={isActive}
        />
    ) : null;

    const expandedDetails = !usesTaskSummary ? (
            <div
                aria-hidden={!isExpanded}
                style={{
                    height: isExpanded ? 'auto' : '0px',
                    overflow: isExpanded ? 'visible' : 'hidden',
                    overflowAnchor: 'none',
                }}
            >
                {shouldRenderExpandedContent ? (
                    <ToolRowBody
                        scriptSource={scriptSource}
                        part={part}
                        state={state}
                        currentDirectory={currentDirectory}
                        isExpanded={isExpanded}
                        onShowPopup={onShowPopup}
                        presentation={presentation}
                        headerActionsSlot={headerActionsSlot}
                        checklistItems={checklistItems}
                        shellName={shellName}
                        shellInsight={shellInsight}
                        resolvedTaskSubject={resolvedTaskSubject}
                        completion={contentCompletion}
                        onToggle={() => onToggle(part.id)}
                    />
                ) : null}
            </div>
    ) : null;

    const showsFileBadges = Boolean(
        rawFilePath
        && (isFileChangeTool(rowTool) || rowTool === 'move' || rowTool === 'copy' || rowTool === 'delete'),
    );
    const fileBadges = showsFileBadges ? <FileContextBadges rawPath={rawFilePath} currentDirectory={currentDirectory} /> : null;
    const secondaryMilestoneTag = secondaryShellMilestone ? (
        <span className="oc-tile-inset inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 typography-micro text-muted-foreground">
            <Icon name={shellInsightIconName(secondaryShellMilestone)} className="size-3 shrink-0" />
            <span>{shellInsightTitle(secondaryShellMilestone, t)}</span>
        </span>
    ) : null;
    const insightQuickLink = primaryShellInsight
        ? <ShellInsightQuickLink insight={primaryShellInsight} />
        : secondaryShellMilestone
            ? <ShellInsightQuickLink insight={secondaryShellMilestone} />
            : null;
    const conciseActions = (fileBadges || secondaryMilestoneTag || insightQuickLink || quickOpenButton) ? (
        <span className="inline-flex shrink-0 items-center gap-1">
            {fileBadges}
            {secondaryMilestoneTag}
            {insightQuickLink}
            {quickOpenButton}
        </span>
    ) : null;

    if (isClaudeCodeStyle) {
        const check = primaryShellInsight?.category === 'verification' ? primaryShellInsight : null;
        const conciseStatus: ConciseToolStatus = isError || checkOutcome === 'failed'
            ? 'failed'
            : !isFinalized ? 'running' : status === 'completed' ? 'completed' : 'stopped';
        const argument = check?.runner ?? (justificationText || description);
        const tooltipArgument = fileLocationMeta?.location && rawFilePath ? rawFilePath : argument;
        const singleDisplayPath = descriptionPath ?? shellFiles?.single?.path ?? '';
        const argumentDisplay = shellFiles?.single && shellFiles.transfer && shellFiles.single.from
            ? renderShellFileLabel('', shellFiles.single.path, shellFiles.single.from)
            : shellFiles?.single && shellFiles.deleted
                ? (shellFiles.single.recursive
                    ? <span className="flex min-w-0 max-w-full items-baseline gap-1">{renderAnimatedPathWithIcon(singleDisplayPath, false, false, false)}<span className="shrink-0 text-muted-foreground">· {t('chat.toolVis.file.recursiveDelete')}</span></span>
                    : <span className="flex min-w-0 max-w-full">{renderAnimatedPathWithIcon(singleDisplayPath, false, true, false)}</span>)
                : descriptionPath && !justificationText && !guestHeader?.subtitle && isFileChangeTool(rowTool)
                    ? <span className="flex min-w-0 max-w-full">{renderAnimatedPathWithIcon(descriptionPath, false, true, false)}</span>
                    : argument;
        const conciseToolName = (planTitle ? displayName : guestHeader?.title)
            ?? (primaryShellInsight ? shellInsightTitle(primaryShellInsight, t)
                : isNativeImageView ? displayName
                    : isChecklistTool(part.tool) ? displayName
                        : getConciseToolName(normalizedPartTool, fileTool ?? part.tool));
        return (
            <div ref={rowRef}>
                <ConciseToolHeader
                    name={conciseToolName}
                    argument={argumentDisplay}
                    argumentTitle={shellName ? `${shellName} · ${tooltipArgument}` : tooltipArgument}
                    status={conciseStatus}
                    result={getConciseToolResult({
                        tool: normalizedPartTool,
                        phase: rowPhase,
                        error: !isExpanded && primaryShellInsight?.category === 'verification' && primaryShellInsight.failureLines.length > 0
                            ? undefined
                            : stateWithData.error,
                        output: stateOutput,
                        diffStats,
                        showsFileChanges: recordedChanges !== null || shellFiles !== null,
                        suppressLineCount,
                        writeLines: writeLineCount,
                        subagentToolCalls: metadataTaskSummaryEntries.length,
                        checks: check ? { passed: check.passed, failed: check.failed, skipped: check.skipped, errors: check.errors, outcome: checkOutcome } : null,
                    })}
                    timer={effectiveTimeStart !== undefined ? (
                        <LiveDuration start={effectiveTimeStart} end={effectiveTimeEnd} active={isActive} />
                    ) : undefined}
                    expansion={{
                        isExpanded,
                        onToggle: () => onToggle(part.id),
                        onActivate: isMultiFileApplyPatch ? () => onToggle(part.id) : handleMainClick,
                    }}
                    actions={conciseActions}
                />
                {!isExpanded && inlineChecklistItems ? (
                    <ConciseChecklistPreview items={inlineChecklistItems} onExpand={() => onToggle(part.id)} />
                ) : null}
                {!isExpanded && parsedTaskCreate ? (
                    <TaskCreateInlinePreview description={parsedTaskCreate.description} subject={parsedTaskCreate.subject} />
                ) : null}
                {!isExpanded && primaryShellInsight?.category === 'verification' ? (
                    <ConciseVerificationFailurePreview insight={primaryShellInsight} />
                ) : null}
                {!isExpanded && conciseDiffFiles.length > 0 ? <ConciseDiff files={conciseDiffFiles} alwaysNameFiles={recordedChanges !== null && !shellFiles?.single} showLineNumbers={!isReplacementPreview(metadata)} /> : null}
                {commandPreview}
                {!isExpanded && !recordedChanges && !commandPreview && shellFiles && !shellFiles.single && shellFiles.files.length > 0 ? (
                    <div className="ms-5 typography-meta text-muted-foreground">
                        {shellFiles.files.slice(0, COLLAPSED_CHANGED_FILE_NAMES).map((file) => renderShellFileLabel(file.label, file.path, file.from, file.action === 'delete'))}
                    </div>
                ) : null}
                {!isExpanded && recordedChanges ? (
                    <ChangedFilesWithoutDiff
                        changes={recordedChanges}
                        paths={shellFiles?.single ? [] : recordedPaths}
                        limit={COLLAPSED_CHANGED_FILE_NAMES}
                        className="mt-0.5 mb-1 ms-5"
                    />
                ) : null}
                {taskDetails}
                {expandedDetails}
            </div>
        );
    }

    return (
        <div ref={rowRef}>
            {}
            <div
                className={cn(
                    'group/tool flex gap-1.5 pe-2 ps-px py-1.5 sm:py-1 rounded-xl',
                    isMultiFileApplyPatch ? 'flex-wrap items-start cursor-pointer' : 'items-center cursor-pointer',
                )}
                onClick={isMultiFileApplyPatch ? () => onToggle(part.id) : handleMainRowClick}
                onKeyDown={isMultiFileApplyPatch ? (event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    onToggle(part.id);
                } : handleMainKeyDown}
                role="button"
                aria-expanded={script ? isExpanded : undefined}
                tabIndex={0}
            >
                <div className={cn('flex gap-1.5', isMultiFileApplyPatch ? 'w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5' : 'items-center flex-shrink-0')}>
                    {isMultiFileApplyPatch ? (
                        <>
                            <div className="flex h-5 flex-shrink-0 items-center gap-1.5">
                                <span className="relative h-3.5 w-3.5 flex-shrink-0">
                                    <span className={cn(
                                        'absolute inset-0 flex items-center justify-center transition-opacity',
                                        isExpanded ? 'opacity-0' : 'group-hover/tool:opacity-0',
                                    )} style={iconStyle}>
                                        {rowIcon}
                                    </span>
                                    <Icon
                                        name={isExpanded ? 'arrow-down-s' : 'arrow-right-s'}
                                        className={cn(
                                            'absolute inset-0 h-3.5 w-3.5 transition-opacity',
                                            isExpanded ? 'opacity-100' : 'opacity-0 group-hover/tool:opacity-100',
                                        )}
                                    />
                                </span>
                                <MinDurationShineText
                                    active={Boolean(isActive && !isError)}
                                    minDurationMs={300}
                                    className={cn(TOOL_ROW_TITLE_CLASS, 'flex-shrink-0')}
                                    style={titleStyle}
                                >
                                    {displayName}
                                </MinDurationShineText>
                            </div>
                            <ApplyPatchFileButtons
                                currentDirectory={currentDirectory}
                                metadata={metadata}
                                animate={animateTailText}
                                showFileIcons={showToolFileIcons}
                                textClassName={TOOL_ROW_DESCRIPTION_CLASS}
                                openDiffLabel={t('chat.toolPart.openFileDiff')}
                                onFileClick={runtime?.editor ? openApplyPatchFile : undefined}
                            />
                        </>
                    ) : (
                        <>
                            <div
                                className="relative h-5 w-3.5 flex-shrink-0 cursor-pointer"
                                onClick={(event) => { event.stopPropagation(); onToggle(part.id); }}
                            >
                                <div
                                    className={cn(
                                        'absolute inset-0 flex items-center justify-center transition-opacity',
                                        isExpanded && 'opacity-0',
                                        !isExpanded && 'group-hover/tool:opacity-0'
                                    )}
                                    style={iconStyle}
                                >
                                    {rowIcon}
                                </div>
                                <div
                                    className={cn(
                                        'absolute inset-0 transition-opacity flex items-center justify-center',
                                        isExpanded && 'opacity-100',
                                        !isExpanded && 'opacity-0 group-hover/tool:opacity-100'
                                    )}
                                >
                                    {isExpanded ? <Icon name="arrow-down-s" className="h-3.5 w-3.5" /> : <Icon name="arrow-right-s" className="h-3.5 w-3.5" />}
                                </div>
                            </div>
                            <div className={cn('flex items-center min-w-0 flex-1', quickOpenTarget || taskSessionId ? 'gap-1' : 'gap-2')}>
                                <MinDurationShineText
                                    active={Boolean(isActive && !isError)}
                                    minDurationMs={300}
                                    className={cn(TOOL_ROW_TITLE_CLASS, 'flex-shrink-0', shellTitle && SHELL_DESCRIBED_NAME_CLASS)}
                                    style={titleStyle}
                                    title={shellName ?? displayName}
                                >
                                    {displayName}
                                </MinDurationShineText>
                                {quickOpenButton}
                                {taskSessionId ? (
                                    <OpenSubtaskButton sessionId={taskSessionId} agent={subagentAgent(input)} isMobile={isMobile} />
                                ) : null}
                            </div>
                            {showsDuration && effectiveTimeStart !== undefined && !header?.durationUnknown ? (
                                <span className={cn('flex-shrink-0 tabular-nums text-muted-foreground', TOOL_ROW_DESCRIPTION_CLASS)}>
                                    <LiveDuration
                                        start={effectiveTimeStart}
                                        end={effectiveTimeEnd}
                                        active={isActive && effectiveTimeEnd === undefined}
                                    />
                                </span>
                            ) : null}
                            {header?.label ? (
                                <span className={cn('flex-shrink-0 text-muted-foreground', TOOL_ROW_DESCRIPTION_CLASS)}>
                                    {header.label === 'stopped'
                                        ? t('chat.toolPart.background.stoppedLabel')
                                        : t('chat.toolPart.background.label')}
                                </span>
                            ) : null}
                        </>
                    )}
                </div>

                {!isMultiFileApplyPatch && (
                    <div className={cn('flex items-center gap-1 flex-1 min-w-0', TOOL_ROW_DESCRIPTION_CLASS)} style={{ color: 'var(--tools-description)' }}>
                        <div className="flex items-center gap-1 flex-1 min-w-0">
                            {justificationText && (
                                <span
                                    className={cn('min-w-0 truncate', TOOL_ROW_DESCRIPTION_CLASS)}
                                    style={{ color: 'var(--tools-description)' }}
                                    title={justificationText}
                                >
                                    {justificationText}
                                </span>
                            )}
                            {!justificationText && description && (
                                descriptionPath && description === descriptionPath ? (
                                    renderAnimatedPathWithIcon(descriptionPath, animateTailText, false, showToolFileIcons)
                                ) : shellTitle ? (
                                    <ShellCallLabel
                                        title={shellTitle}
                                        command={description}
                                        tooltip
                                        open={isExpanded}
                                        animate={animateTailText}
                                        className={TOOL_ROW_DESCRIPTION_CLASS}
                                        titleStyle={TOOL_SHELL_TITLE_STYLE}
                                    >
                                        {renderShellCommandTokens(description)}
                                    </ShellCallLabel>
                                ) : (
                                    <Text
                                        variant={animateTailText ? 'generate-effect' : 'static'}
                                        className={cn('min-w-0 truncate', TOOL_ROW_DESCRIPTION_CLASS)}
                                        style={{ color: 'var(--tools-title)' }}
                                        title={description}
                                    >
                                        {isShellTool(normalizedPartTool) && !guestSubtitle && !fileTool && !primaryShellInsight && !structuredDescription
                                            ? renderShellCommandTokens(description)
                                            : description}
                                    </Text>
                                )
                            )}
                            {script?.running && !script.single ? <span className="shrink-0 text-[var(--status-info)]">{t('gitView.operation.state.running')} ×{script.running}</span> : null}
                            {failureDetail ? (
                                <>
                                    {justificationText || description ? (
                                        <span aria-hidden="true" className="flex-shrink-0 text-muted-foreground/60">·</span>
                                    ) : null}
                                    <span
                                        className={cn('max-w-[50%] flex-shrink-0 truncate text-[var(--status-error)]', TOOL_ROW_DESCRIPTION_CLASS)}
                                        title={failureDetail}
                                    >
                                        {failureDetail}
                                    </span>
                                </>
                            ) : null}
                            {diffStats && (
                                <DiffCount added={diffStats.added} removed={diffStats.removed} className="typography-meta" />
                            )}
                            {writeLineCount && (
                                <DiffCount added={writeLineCount} removed={0} hideZero className="typography-meta" />
                            )}
                            {fileBadges}
                            {secondaryMilestoneTag}
                            {insightQuickLink}
                        </div>
                        {header?.stop ? (
                            <HoverTooltip label={header.stop.ariaLabel}>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    onClick={(event) => { event.stopPropagation(); header.stop?.onStop(); }}
                                    className="-my-0.5 flex-shrink-0 text-[var(--status-error)] hover:text-[var(--status-error)]"
                                    aria-label={header.stop.ariaLabel}
                                >
                                    <Icon name="stop" className="size-3" />
                                    {t('chat.toolPart.background.stopLabel')}
                                </Button>
                            </HoverTooltip>
                        ) : null}
                        <span
                            ref={setHeaderActionsSlot}
                            className="-my-0.5 flex flex-shrink-0 items-center gap-1 opacity-0 transition-opacity empty:hidden group-hover/tool:opacity-100 group-focus-within/tool:opacity-100 [@media(hover:none)]:opacity-100"
                        />
                    </div>
                )}
            </div>

            {taskDetails}

            {commandPreview}
            {isExpanded && nativeDetails?.nativeOutputTruncated ? (
                <p role="status" className="typography-meta text-muted-foreground">{t('chat.toolPart.nativeOutputTruncated')}</p>
            ) : null}
            {isExpanded && (nativeDetails?.nativeSubagents?.length ?? 0) > 1 ? (
                <div className="flex min-w-0 flex-col items-start gap-1">
                    {nativeDetails?.nativeSubagents?.map((child) => (
                        <OpenSubtaskButton key={child.sessionID} sessionId={child.sessionID} agent={child.title} isMobile={isMobile} showLabel />
                    ))}
                </div>
            ) : null}

            {expandedDetails}
        </div>
    );
};
