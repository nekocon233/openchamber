import { z } from 'zod';

import type { useI18n, I18nKey } from '@/lib/i18n';
import type { Metadata, ToolInput } from '@/lib/opencode/model';

type Translate = ReturnType<typeof useI18n>['t'];

const optionalString = z.string().trim().min(1).optional().catch(undefined);
const stringList = z.array(z.string().trim().min(1)).optional().catch(undefined);

export const isTaskCreateTool = (normalizedTool: string): boolean => (
    normalizedTool === 'taskcreate' || normalizedTool === 'task_create'
);
export const isTaskUpdateTool = (normalizedTool: string): boolean => (
    normalizedTool === 'taskupdate' || normalizedTool === 'task_update'
);
export const isTaskStopTool = (normalizedTool: string): boolean => (
    normalizedTool === 'taskstop' || normalizedTool === 'task_stop'
);
export const isManageTaskTool = (normalizedTool: string): boolean => normalizedTool === 'manage_task';

export const taskStatusLabel = (status: string | undefined, t: Translate): string | undefined => {
    if (!status) return undefined;
    switch (status) {
        case 'in_progress':
            return t('chat.nativeTasks.status.running');
        case 'completed':
        case 'done':
            return t('chat.nativeTasks.status.completed');
        case 'pending':
            return t('chat.nativeTasks.status.pending');
        case 'skipped':
        case 'cancelled':
            return t('chat.toolVis.checklist.skipped');
        case 'failed':
            return t('chat.toolVis.checklist.failed');
        default:
            return status;
    }
};

const taskCreateInputSchema = z.object({
    subject: optionalString,
    description: optionalString,
    activeForm: optionalString,
    owner: optionalString,
    blocks: stringList,
    blockedBy: stringList,
}).catch({});

const taskCreateMetaSchema = z.object({
    taskCreate: z.object({
        taskId: optionalString,
        subject: optionalString,
    }).optional().catch(undefined),
}).catch({});

export type ParsedTaskCreate = {
    taskId?: string;
    subject?: string;
    description?: string;
    activeForm?: string;
    owner?: string;
    blocks?: string[];
    blockedBy?: string[];
};

export const parseTaskCreate = (
    input: ToolInput | undefined,
    metadata: Metadata | undefined,
    output: string | undefined,
): ParsedTaskCreate => {
    const parsedInput = taskCreateInputSchema.parse(input ?? {});
    const meta = taskCreateMetaSchema.parse(metadata ?? {}).taskCreate;
    const outputId = output ? /Task\s+#?([A-Za-z0-9_-]+)\s+created/i.exec(output)?.[1] : undefined;
    return {
        taskId: meta?.taskId ?? outputId,
        subject: parsedInput.subject ?? meta?.subject,
        description: parsedInput.description,
        activeForm: parsedInput.activeForm,
        owner: parsedInput.owner,
        blocks: parsedInput.blocks,
        blockedBy: parsedInput.blockedBy,
    };
};

export const describeTaskCreateRow = (parsed: ParsedTaskCreate): string => (
    [parsed.taskId ? `#${parsed.taskId}` : undefined, parsed.subject].filter(Boolean).join(' · ')
);

const taskUpdateInputSchema = z.object({
    taskId: optionalString,
    task_id: optionalString,
    subject: optionalString,
    status: optionalString,
    description: optionalString,
    activeForm: optionalString,
    owner: optionalString,
    addBlocks: stringList,
    addBlockedBy: stringList,
}).catch({});

const taskUpdateMetaSchema = z.object({
    taskUpdate: z.object({
        taskId: optionalString,
        updatedFields: stringList,
        statusChange: z.object({ from: z.string(), to: z.string() }).optional().catch(undefined),
    }).optional().catch(undefined),
}).catch({});

export type ParsedTaskUpdate = {
    taskId?: string;
    subject?: string;
    status?: string;
    statusFrom?: string;
    statusTo?: string;
    description?: string;
    activeForm?: string;
    owner?: string;
    updatedFields?: string[];
    addBlocks?: string[];
    addBlockedBy?: string[];
};

export const parseTaskUpdate = (
    input: ToolInput | undefined,
    metadata: Metadata | undefined,
): ParsedTaskUpdate => {
    const parsedInput = taskUpdateInputSchema.parse(input ?? {});
    const meta = taskUpdateMetaSchema.parse(metadata ?? {}).taskUpdate;
    return {
        taskId: parsedInput.taskId ?? parsedInput.task_id ?? meta?.taskId,
        subject: parsedInput.subject,
        status: parsedInput.status,
        statusFrom: meta?.statusChange?.from,
        statusTo: meta?.statusChange?.to,
        description: parsedInput.description,
        activeForm: parsedInput.activeForm,
        owner: parsedInput.owner,
        updatedFields: meta?.updatedFields,
        addBlocks: parsedInput.addBlocks,
        addBlockedBy: parsedInput.addBlockedBy,
    };
};

export const describeTaskUpdateRow = (
    parsed: ParsedTaskUpdate,
    resolvedSubject: string | undefined,
    t: Translate,
): string => {
    const fromLabel = taskStatusLabel(parsed.statusFrom, t);
    const toLabel = taskStatusLabel(parsed.statusTo ?? parsed.status, t);
    const statusText = fromLabel && toLabel && fromLabel !== toLabel
        ? `${fromLabel} → ${toLabel}`
        : toLabel;
    const subject = parsed.subject ?? resolvedSubject;
    return [parsed.taskId, statusText, subject].filter(Boolean).join(' · ');
};

const taskStopInputSchema = z.object({
    task_id: optionalString,
    taskId: optionalString,
}).catch({});

const taskStopMetaSchema = z.object({
    taskStop: z.object({
        taskId: optionalString,
        taskType: optionalString,
        command: optionalString,
    }).optional().catch(undefined),
}).catch({});

const taskStopOutputJsonSchema = z.object({
    message: optionalString,
    task_id: optionalString,
    task_type: optionalString,
    command: optionalString,
});

export type ParsedTaskStop = {
    taskId?: string;
    taskType?: string;
    command?: string;
    message?: string;
};

export const parseTaskStop = (
    input: ToolInput | undefined,
    metadata: Metadata | undefined,
    output: string | undefined,
): ParsedTaskStop => {
    const parsedInput = taskStopInputSchema.parse(input ?? {});
    const meta = taskStopMetaSchema.parse(metadata ?? {}).taskStop;
    let outParsed: z.infer<typeof taskStopOutputJsonSchema> | undefined;
    if (output?.trim().startsWith('{')) {
        try {
            const candidate = taskStopOutputJsonSchema.safeParse(JSON.parse(output));
            if (candidate.success) outParsed = candidate.data;
        } catch {
            outParsed = undefined;
        }
    }
    return {
        taskId: parsedInput.task_id ?? parsedInput.taskId ?? meta?.taskId ?? outParsed?.task_id,
        taskType: meta?.taskType ?? outParsed?.task_type,
        command: meta?.command ?? outParsed?.command,
        message: outParsed?.message ?? (outParsed ? undefined : output?.trim() || undefined),
    };
};

const shortCommandSummary = (command: string | undefined): string | undefined => {
    if (!command) return undefined;
    const singleLine = command.replace(/\s+/g, ' ').trim();
    return singleLine.length > 72 ? `${singleLine.slice(0, 72)}…` : singleLine;
};

export const describeTaskStopRow = (parsed: ParsedTaskStop): string => {
    const cmd = shortCommandSummary(parsed.command);
    return [parsed.taskId, cmd].filter(Boolean).join(' · ');
};

const manageTaskInputSchema = z.object({
    Action: optionalString,
    action: optionalString,
    TaskId: optionalString,
    taskId: optionalString,
    Input: optionalString,
    input: optionalString,
}).catch({});

export type ParsedManageTask = {
    action?: string;
    taskId?: string;
    shortTaskId?: string;
    input?: string;
};

export const shortBackgroundTaskId = (taskId: string | undefined): string | undefined => {
    if (!taskId) return undefined;
    const slash = taskId.lastIndexOf('/');
    return slash >= 0 && slash < taskId.length - 1 ? taskId.slice(slash + 1) : taskId;
};

export const parseManageTask = (input: ToolInput | undefined): ParsedManageTask => {
    const parsed = manageTaskInputSchema.parse(input ?? {});
    const taskId = parsed.TaskId ?? parsed.taskId;
    return {
        action: (parsed.Action ?? parsed.action)?.toLowerCase(),
        taskId,
        shortTaskId: shortBackgroundTaskId(taskId),
        input: parsed.Input ?? parsed.input,
    };
};

export const isMutatingManageTask = (input: ToolInput | undefined): boolean => {
    const action = parseManageTask(input).action;
    return action === 'kill' || action === 'send_input';
};

const MANAGE_TASK_ACTION_KEYS = new Map<string, I18nKey>([
    ['kill', 'chat.toolVis.task.action.kill'],
    ['send_input', 'chat.toolVis.task.action.sendInput'],
    ['status', 'chat.toolVis.task.action.status'],
    ['list', 'chat.toolVis.task.action.list'],
]);

export const manageTaskActionKey = (action: string | undefined): I18nKey | undefined => (
    action ? MANAGE_TASK_ACTION_KEYS.get(action) : undefined
);

export const describeManageTaskRow = (parsed: ParsedManageTask, t: Translate): string => {
    const actionKey = manageTaskActionKey(parsed.action);
    const actionText = actionKey ? t(actionKey) : parsed.action;
    return [actionText, parsed.shortTaskId].filter(Boolean).join(' · ');
};
