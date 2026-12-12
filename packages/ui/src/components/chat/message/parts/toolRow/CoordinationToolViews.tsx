import React from 'react';

import { HighlightedCode } from '@/components/code/HighlightedCode';
import { SimpleMarkdownRenderer } from '../../../MarkdownRenderer';
import { useI18n } from '@/lib/i18n';
import type { ToolPopupContent } from '../../types';
import { Field } from '../ToolResultParts';
import { CommandOutput } from './CommandOutput';
import { shortBackgroundTaskId } from './taskAndChecklistModel';
import {
    formatCompactDuration,
    type ParsedMonitor,
    type ParsedPushNotification,
    type ParsedSchedule,
    type ParsedSendMessage,
} from './coordinationToolModel';
import { CODE_TAG_PROPS, TOOL_COLLAPSED_CUSTOM_STYLE } from './toolRowStyles';

export const MonitorExpandedBody: React.FC<{ parsed: ParsedMonitor; output?: string }> = ({ parsed, output }) => {
    const { t } = useI18n();
    return (
        <div className="min-w-0 space-y-2">
            {parsed.description ? <Field label={t('chat.toolVis.monitor.field.target')}><span dir="auto">{parsed.description}</span></Field> : null}
            {parsed.timeoutSeconds !== undefined ? (
                <Field label={t('chat.toolVis.monitor.field.timeout')}>{formatCompactDuration(parsed.timeoutSeconds)}</Field>
            ) : null}
            {parsed.command ? (
                <div className="space-y-1">
                    <div className="typography-micro font-medium text-muted-foreground">{t('chat.toolVis.rawCommand')}</div>
                    <HighlightedCode
                        language="bash"
                        code={parsed.command}
                        style={TOOL_COLLAPSED_CUSTOM_STYLE}
                        codeStyle={CODE_TAG_PROPS.style}
                        wrap
                    />
                </div>
            ) : null}
            {output?.trim() ? <CommandOutput output={output.trim()} language="text" /> : null}
        </div>
    );
};

export const ScheduleExpandedBody: React.FC<{ parsed: ParsedSchedule; output?: string }> = ({ parsed, output }) => {
    const { t } = useI18n();
    const timing = parsed.durationSeconds !== undefined
        ? t('chat.toolVis.schedule.inDuration', { duration: formatCompactDuration(parsed.durationSeconds) })
        : parsed.cron
            ? t('chat.toolVis.schedule.cron', { expr: parsed.cron })
            : undefined;
    const whenText = [timing, parsed.isDaemon ? t('chat.toolVis.schedule.daemon') : undefined].filter(Boolean).join(' · ');
    return (
        <div className="min-w-0 space-y-2">
            {whenText ? <Field label={t('chat.toolVis.schedule.field.when')}>{whenText}</Field> : null}
            {parsed.condition && parsed.condition !== 'never' ? (
                <Field label={t('chat.toolVis.schedule.field.condition')}>
                    <span dir="ltr">{shortBackgroundTaskId(parsed.condition) ?? parsed.condition}</span>
                </Field>
            ) : null}
            {parsed.taskId ? (
                <Field label={t('chat.toolVis.task.field.id')}>
                    <span dir="ltr">{shortBackgroundTaskId(parsed.taskId) ?? parsed.taskId}</span>
                </Field>
            ) : null}
            {parsed.prompt ? (
                <Field label={t('chat.toolVis.schedule.field.prompt')}>
                    <span dir="auto" className="whitespace-pre-wrap break-words">{parsed.prompt}</span>
                </Field>
            ) : null}
            {output?.trim() ? <CommandOutput output={output.trim()} language="text" /> : null}
        </div>
    );
};

export const SendMessageExpandedBody: React.FC<{
    parsed: ParsedSendMessage;
    output?: string;
    onShowPopup?: (content: ToolPopupContent) => void;
}> = ({ parsed, output, onShowPopup }) => {
    const { t } = useI18n();
    return (
        <div className="min-w-0 space-y-2">
            {parsed.recipient ? <Field label={t('chat.toolVis.message.field.recipient')}><span dir="ltr">{parsed.recipient}</span></Field> : null}
            {parsed.summary ? <Field label={t('chat.toolVis.message.field.summary')}><span dir="auto">{parsed.summary}</span></Field> : null}
            {parsed.body ? (
                <div className="w-full min-w-0">
                    <SimpleMarkdownRenderer content={parsed.body} singleTilde={false} variant="tool" onShowPopup={onShowPopup} />
                </div>
            ) : null}
            {output?.trim() ? (
                <div dir="auto" className="typography-meta whitespace-pre-wrap break-words text-muted-foreground">{output.trim()}</div>
            ) : null}
        </div>
    );
};

export const PushNotificationExpandedBody: React.FC<{ parsed: ParsedPushNotification }> = ({ parsed }) => {
    const { t } = useI18n();
    return (
        <div className="min-w-0 space-y-1.5">
            {parsed.status ? <Field label={t('chat.toolVis.task.field.status')}>{parsed.status}</Field> : null}
            {parsed.title ? <div dir="auto" className="typography-meta font-medium text-foreground">{parsed.title}</div> : null}
            {parsed.message ? <div dir="auto" className="typography-meta whitespace-pre-wrap break-words text-foreground">{parsed.message}</div> : null}
        </div>
    );
};
