import { z } from 'zod';

import type { useI18n } from '@/lib/i18n';
import type { ToolInput } from '@/lib/opencode/model';

type Translate = ReturnType<typeof useI18n>['t'];

const optionalString = z.string().trim().min(1).optional().catch(undefined);
const optionalPositiveNumber = z.union([
    z.number(),
    z.string().transform((text) => Number(text)),
]).pipe(z.number().finite().positive()).optional().catch(undefined);
const optionalBoolean = z.union([
    z.boolean(),
    z.enum(['true', 'false']).transform((value) => value === 'true'),
]).optional().catch(undefined);

export const isMonitorTool = (normalizedTool: string): boolean => normalizedTool === 'monitor';
export const isScheduleTool = (normalizedTool: string): boolean => normalizedTool === 'schedule';
export const isSendMessageTool = (normalizedTool: string): boolean => (
    normalizedTool === 'sendmessage' || normalizedTool === 'send_message'
);
export const isPushNotificationTool = (normalizedTool: string): boolean => (
    normalizedTool === 'pushnotification' || normalizedTool === 'push_notification'
);

export const isCoordinationTool = (normalizedTool: string): boolean => (
    isMonitorTool(normalizedTool)
    || isScheduleTool(normalizedTool)
    || isSendMessageTool(normalizedTool)
    || isPushNotificationTool(normalizedTool)
);

export const formatCompactDuration = (seconds: number): string => {
    const rounded = Math.max(1, Math.round(seconds));
    if (rounded < 60) return `${rounded}s`;
    const minutes = Math.floor(rounded / 60);
    const remSeconds = rounded % 60;
    if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const remMinutes = minutes % 60;
    return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
};

const firstLine = (value: string | undefined, max = 96): string | undefined => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    const line = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
    return line.length > max ? `${line.slice(0, max)}…` : line;
};

const monitorInputSchema = z.object({
    description: optionalString,
    command: optionalString,
    timeout_ms: optionalPositiveNumber,
    timeoutMs: optionalPositiveNumber,
}).catch({});

export type ParsedMonitor = {
    description?: string;
    command?: string;
    timeoutSeconds?: number;
};

export const parseMonitorCall = (input: ToolInput | undefined): ParsedMonitor => {
    const parsed = monitorInputSchema.parse(input ?? {});
    const timeoutMs = parsed.timeout_ms ?? parsed.timeoutMs;
    return {
        description: parsed.description,
        command: parsed.command,
        timeoutSeconds: timeoutMs !== undefined ? timeoutMs / 1000 : undefined,
    };
};

export const describeMonitorRow = (parsed: ParsedMonitor, t: Translate): string => {
    const target = parsed.description ?? firstLine(parsed.command, 72);
    const timeout = parsed.timeoutSeconds !== undefined
        ? t('chat.toolVis.monitor.timeout', { duration: formatCompactDuration(parsed.timeoutSeconds) })
        : undefined;
    return [target, timeout].filter(Boolean).join(' · ');
};

const scheduleInputSchema = z.object({
    DurationSeconds: optionalPositiveNumber,
    durationSeconds: optionalPositiveNumber,
    CronExpression: optionalString,
    cronExpression: optionalString,
    Prompt: optionalString,
    prompt: optionalString,
    TimerCondition: optionalString,
    timerCondition: optionalString,
    IsDaemon: optionalBoolean,
    isDaemon: optionalBoolean,
}).catch({});

export type ParsedSchedule = {
    durationSeconds?: number;
    cron?: string;
    prompt?: string;
    condition?: string;
    isDaemon?: boolean;
    taskId?: string;
};

export const parseScheduleCall = (input: ToolInput | undefined, output?: string): ParsedSchedule => {
    const parsed = scheduleInputSchema.parse(input ?? {});
    const taskId = output ? /task id:\s*([^\s\r\n]+)/i.exec(output)?.[1] : undefined;
    return {
        durationSeconds: parsed.DurationSeconds ?? parsed.durationSeconds,
        cron: parsed.CronExpression ?? parsed.cronExpression,
        prompt: parsed.Prompt ?? parsed.prompt,
        condition: parsed.TimerCondition ?? parsed.timerCondition,
        isDaemon: parsed.IsDaemon ?? parsed.isDaemon,
        taskId,
    };
};

export const describeScheduleRow = (parsed: ParsedSchedule, t: Translate): string => {
    const timing = parsed.durationSeconds !== undefined
        ? t('chat.toolVis.schedule.inDuration', { duration: formatCompactDuration(parsed.durationSeconds) })
        : parsed.cron
            ? t('chat.toolVis.schedule.cron', { expr: parsed.cron })
            : undefined;
    const daemon = parsed.isDaemon ? t('chat.toolVis.schedule.daemon') : undefined;
    return [timing, daemon, firstLine(parsed.prompt, 72)].filter(Boolean).join(' · ');
};

const sendMessageInputSchema = z.object({
    to: optionalString,
    recipient: optionalString,
    Recipient: optionalString,
    summary: optionalString,
    message: optionalString,
    Message: optionalString,
    content: optionalString,
}).catch({});

export type ParsedSendMessage = {
    recipient?: string;
    shortRecipient?: string;
    summary?: string;
    body?: string;
};

const compactRecipient = (recipient: string | undefined): string | undefined => {
    if (!recipient) return undefined;
    if (/^[0-9a-f-]{16,}$/i.test(recipient)) return recipient.slice(0, 8);
    return recipient;
};

export const parseSendMessageCall = (input: ToolInput | undefined): ParsedSendMessage => {
    const parsed = sendMessageInputSchema.parse(input ?? {});
    const recipient = parsed.Recipient ?? parsed.recipient ?? parsed.to;
    return {
        recipient,
        shortRecipient: compactRecipient(recipient),
        summary: parsed.summary,
        body: parsed.Message ?? parsed.message ?? parsed.content,
    };
};

export const describeSendMessageRow = (parsed: ParsedSendMessage): string => (
    [parsed.shortRecipient, parsed.summary ?? firstLine(parsed.body, 72)].filter(Boolean).join(' · ')
);

const pushNotificationInputSchema = z.object({
    title: optionalString,
    message: optionalString,
    status: optionalString,
}).catch({});

export type ParsedPushNotification = {
    title?: string;
    message?: string;
    status?: string;
};

export const parsePushNotificationCall = (input: ToolInput | undefined): ParsedPushNotification => (
    pushNotificationInputSchema.parse(input ?? {})
);

export const describePushNotificationRow = (parsed: ParsedPushNotification): string => (
    [parsed.title, firstLine(parsed.message, 84)].filter(Boolean).join(' · ')
);
