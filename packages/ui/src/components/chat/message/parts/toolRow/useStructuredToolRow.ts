import React from 'react';
import { z } from 'zod';

import type { useI18n } from '@/lib/i18n';
import type { Metadata, ToolInput } from '@/lib/opencode/model';
import {
    isTodoWriteTool,
    normalizeToolName,
    todoWriteItems,
    type ChecklistToolItem,
} from '@/lib/opencode/tools';
import { useCachedSessionNativeChecklist } from '@/sync/session-native-checklist';
import { SyncRuntimeContext } from '@/sync/sync-runtime-context';
import { classifyShellCommand, endsWithVerificationCommand, type ShellCommandInsight } from '../shellCommands';
import { analyzeFileLocation, type FileLocationMeta } from './fileLocationMeta';
import {
    describeManageTaskRow,
    describeTaskCreateRow,
    describeTaskStopRow,
    describeTaskUpdateRow,
    isManageTaskTool,
    isTaskCreateTool,
    isTaskStopTool,
    isTaskUpdateTool,
    parseManageTask,
    parseTaskCreate,
    parseTaskStop,
    parseTaskUpdate,
    type ParsedTaskCreate,
} from './taskAndChecklistModel';
import {
    describeMonitorRow,
    describePushNotificationRow,
    describeScheduleRow,
    describeSendMessageRow,
    isMonitorTool,
    isPushNotificationTool,
    isScheduleTool,
    isSendMessageTool,
    parseMonitorCall,
    parsePushNotificationCall,
    parseScheduleCall,
    parseSendMessageCall,
} from './coordinationToolModel';
import { shellInsightSummary } from './shellInsightModel';

type Translate = ReturnType<typeof useI18n>['t'];

const shellRunSchema = z.object({
    exit: z.number().int().optional().catch(undefined),
    hiddenRunFailure: z.string().optional().catch(undefined),
});

const rawPathInputSchema = z.object({
    filePath: z.string().min(1).optional().catch(undefined),
    file_path: z.string().min(1).optional().catch(undefined),
    path: z.string().min(1).optional().catch(undefined),
}).catch({});

const useResolvedTaskSubject = (
    enabled: boolean,
    taskId: string | undefined,
    explicitSubject: string | undefined,
    sessionId: string,
    directory: string,
): string | undefined => {
    const shouldLookup = enabled && !explicitSubject && Boolean(taskId) && Boolean(sessionId);
    const syncRuntime = React.useContext(SyncRuntimeContext);
    const resolvedDir = React.useSyncExternalStore(
        React.useCallback(
            (notify: () => void) => (shouldLookup && syncRuntime ? syncRuntime.currentDirectory.subscribe(notify) : () => undefined),
            [shouldLookup, syncRuntime],
        ),
        () => (shouldLookup ? (directory || syncRuntime?.currentDirectory.get() || '') : ''),
        () => '',
    );
    const store = shouldLookup && syncRuntime && resolvedDir
        ? syncRuntime.childStores.getChild(resolvedDir)
        : undefined;
    const fromHistory = React.useSyncExternalStore(
        React.useCallback((notify: () => void) => {
            if (!shouldLookup || !store) return () => undefined;
            return store.subscribe((state, previous) => {
                if (state.message[sessionId] !== previous.message[sessionId] || state.part !== previous.part) notify();
            });
        }, [sessionId, shouldLookup, store]),
        () => {
            if (!shouldLookup || !taskId || !store) return undefined;
            const state = store.getState();
            const messages = state.message[sessionId];
            if (!messages || messages.length === 0) return undefined;
            let subject: string | undefined;
            for (const message of messages) {
                const parts = state.part[message.id];
                if (!parts) continue;
                for (const part of parts) {
                    if (part.type !== 'tool') continue;
                    const tool = normalizeToolName(part.tool);
                    if (isTaskCreateTool(tool)) {
                        const meta = part.state.status === 'pending' ? undefined : part.state.metadata;
                        const out = part.state.status === 'completed' ? part.state.output : undefined;
                        const created = parseTaskCreate(part.state.input, meta, out);
                        if (created.taskId === taskId && created.subject) subject = created.subject;
                    } else if (isTaskUpdateTool(tool)) {
                        const meta = part.state.status === 'pending' ? undefined : part.state.metadata;
                        const updated = parseTaskUpdate(part.state.input, meta);
                        if (updated.taskId === taskId && updated.subject) subject = updated.subject;
                    }
                }
            }
            return subject;
        },
        () => undefined,
    );
    const checklistState = useCachedSessionNativeChecklist(
        shouldLookup && !fromHistory ? sessionId : null,
        resolvedDir || null,
        shouldLookup && !fromHistory,
    );

    if (explicitSubject) return explicitSubject;
    if (fromHistory) return fromHistory;
    if (!shouldLookup || !taskId) return undefined;
    const snapshot = 'snapshot' in checklistState ? checklistState.snapshot : null;
    return snapshot?.items.find((item) => item.id === taskId)?.subject;
};

export const hasStructuredExpandedBody = (toolName: string): boolean => {
    const tool = normalizeToolName(toolName);
    return isTaskCreateTool(tool)
        || isTaskUpdateTool(tool)
        || isTaskStopTool(tool)
        || isManageTaskTool(tool)
        || isMonitorTool(tool)
        || isScheduleTool(tool)
        || isSendMessageTool(tool)
        || isPushNotificationTool(tool);
};

interface StructuredToolRowState {
    shellInsight: ShellCommandInsight | null;
    primaryShellInsight: ShellCommandInsight | null;
    checkOutcome: 'passed' | 'failed' | null;
    secondaryShellMilestone: ShellCommandInsight | null;
    rawFilePath: string | undefined;
    fileLocationMeta: FileLocationMeta | null;
    inlineChecklistItems: ChecklistToolItem[] | null;
    parsedTaskCreate: ParsedTaskCreate | null;
    resolvedTaskSubject: string | undefined;
    structuredDescription: string | null;
    suppressLineCount: boolean;
}

export const useStructuredToolRow = ({
    partTool,
    normalizedPartTool,
    sessionId,
    currentDirectory,
    status,
    rowPhase,
    hasPresentation,
    input,
    metadata,
    stateOutput,
    shellInput,
    hasFileTool,
    hasRecordedChanges,
    shellSingleRawPath,
    checklistItems,
    t,
}: {
    partTool: string;
    normalizedPartTool: string;
    sessionId: string;
    currentDirectory: string;
    status: string | undefined;
    rowPhase: 'running' | 'done' | 'failed';
    hasPresentation: boolean;
    input: ToolInput | undefined;
    metadata: Metadata | undefined;
    stateOutput: string | undefined;
    shellInput: ToolInput | null | undefined;
    hasFileTool: boolean;
    hasRecordedChanges: boolean;
    shellSingleRawPath: string | undefined;
    checklistItems: ChecklistToolItem[] | null;
    t: Translate;
}): StructuredToolRowState => {
    const { exitCode, hiddenFailure } = React.useMemo(() => {
        const run = shellRunSchema.safeParse(metadata).data;
        const endsWithCheck = shellInput ? endsWithVerificationCommand(shellInput) : false;
        return { exitCode: endsWithCheck ? run?.exit : undefined, hiddenFailure: Boolean(run?.hiddenRunFailure) };
    }, [metadata, shellInput]);
    const shellStatus = status === 'completed' && (hiddenFailure || (exitCode !== undefined && exitCode !== 0)) ? 'failed' : status;
    const shellInsight = React.useMemo(
        () => (shellInput ? classifyShellCommand(shellInput, stateOutput, shellStatus) : null),
        [shellInput, stateOutput, shellStatus],
    );
    const primaryShellInsight = !hasFileTool && !hasRecordedChanges ? shellInsight : null;
    const check = primaryShellInsight?.category === 'verification' ? primaryShellInsight : null;
    const checkOutcome = !check || rowPhase === 'running' ? null : check.failing ? 'failed' : exitCode === 0 ? 'passed' : null;
    const insightPhase = checkOutcome === 'failed' ? 'failed' : checkOutcome === 'passed' ? 'done' : undefined;
    const secondaryShellMilestone = (hasFileTool || hasRecordedChanges) && shellInsight?.mutatesState ? shellInsight : null;

    const rawFilePath = React.useMemo(() => {
        if (shellSingleRawPath) return shellSingleRawPath;
        const parsed = rawPathInputSchema.parse(input ?? {});
        return parsed.filePath ?? parsed.file_path ?? parsed.path;
    }, [input, shellSingleRawPath]);

    const fileLocationMeta = React.useMemo(
        () => (rawFilePath ? analyzeFileLocation(rawFilePath, currentDirectory) : null),
        [currentDirectory, rawFilePath],
    );

    const inlineChecklistItems = React.useMemo((): ChecklistToolItem[] | null => {
        if (checklistItems !== null) return checklistItems;
        if (!hasPresentation && status === 'completed' && metadata?.nativeInputTruncated !== true && isTodoWriteTool(partTool)) {
            const todos = todoWriteItems(input);
            if (!todos) return null;
            return todos.map((item, index) => ({
                id: `todo-${index + 1}`,
                content: item.content,
                status: item.status === 'cancelled' ? 'skipped' : item.status,
            }));
        }
        return null;
    }, [checklistItems, hasPresentation, input, metadata?.nativeInputTruncated, partTool, status]);

    const parsedTaskCreate = React.useMemo(
        () => (!hasPresentation && isTaskCreateTool(normalizedPartTool) ? parseTaskCreate(input, metadata, stateOutput) : null),
        [hasPresentation, input, metadata, normalizedPartTool, stateOutput],
    );
    const parsedTaskUpdate = React.useMemo(
        () => (!hasPresentation && isTaskUpdateTool(normalizedPartTool) ? parseTaskUpdate(input, metadata) : null),
        [hasPresentation, input, metadata, normalizedPartTool],
    );
    const resolvedTaskSubject = useResolvedTaskSubject(
        Boolean(parsedTaskUpdate),
        parsedTaskUpdate?.taskId,
        parsedTaskUpdate?.subject,
        sessionId,
        currentDirectory,
    );
    const parsedTaskStop = React.useMemo(
        () => (!hasPresentation && isTaskStopTool(normalizedPartTool) ? parseTaskStop(input, metadata, stateOutput) : null),
        [hasPresentation, input, metadata, normalizedPartTool, stateOutput],
    );
    const parsedManageTask = React.useMemo(
        () => (!hasPresentation && isManageTaskTool(normalizedPartTool) ? parseManageTask(input) : null),
        [hasPresentation, input, normalizedPartTool],
    );
    const parsedMonitor = React.useMemo(
        () => (!hasPresentation && isMonitorTool(normalizedPartTool) ? parseMonitorCall(input) : null),
        [hasPresentation, input, normalizedPartTool],
    );
    const parsedSchedule = React.useMemo(
        () => (!hasPresentation && isScheduleTool(normalizedPartTool) ? parseScheduleCall(input, stateOutput) : null),
        [hasPresentation, input, normalizedPartTool, stateOutput],
    );
    const parsedSendMessage = React.useMemo(
        () => (!hasPresentation && isSendMessageTool(normalizedPartTool) ? parseSendMessageCall(input) : null),
        [hasPresentation, input, normalizedPartTool],
    );
    const parsedPushNotification = React.useMemo(
        () => (!hasPresentation && isPushNotificationTool(normalizedPartTool) ? parsePushNotificationCall(input) : null),
        [hasPresentation, input, normalizedPartTool],
    );

    const structuredDescription = parsedTaskCreate ? describeTaskCreateRow(parsedTaskCreate)
        : parsedTaskUpdate ? describeTaskUpdateRow(parsedTaskUpdate, resolvedTaskSubject, t)
            : parsedTaskStop ? describeTaskStopRow(parsedTaskStop)
                : parsedManageTask ? describeManageTaskRow(parsedManageTask, t)
                    : parsedMonitor ? describeMonitorRow(parsedMonitor, t)
                        : parsedSchedule ? describeScheduleRow(parsedSchedule, t)
                            : parsedSendMessage ? describeSendMessageRow(parsedSendMessage)
                                : parsedPushNotification ? describePushNotificationRow(parsedPushNotification)
                                    : primaryShellInsight ? shellInsightSummary(primaryShellInsight, t, insightPhase)
                                        : null;

    const suppressLineCount = Boolean(
        primaryShellInsight
        || metadata?.nativeImageView === true
        || parsedTaskCreate
        || parsedTaskUpdate
        || parsedTaskStop
        || parsedManageTask
        || parsedMonitor
        || parsedSchedule
        || parsedSendMessage
        || parsedPushNotification,
    );

    return {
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
    };
};
