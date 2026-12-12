import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import type { ChecklistToolItem, ChecklistToolItemStatus } from '@/lib/opencode/tools';
import { cn } from '@/lib/utils';
import { Field } from '../ToolResultParts';
import { CommandOutput } from './CommandOutput';
import {
    manageTaskActionKey,
    taskStatusLabel,
    type ParsedManageTask,
    type ParsedTaskCreate,
    type ParsedTaskStop,
    type ParsedTaskUpdate,
} from './taskAndChecklistModel';

const statusColor = (status: ChecklistToolItemStatus): string | undefined => {
    switch (status) {
        case 'in_progress':
            return 'var(--status-info)';
        case 'completed':
            return 'var(--status-success)';
        case 'failed':
            return 'var(--status-error)';
        default:
            return undefined;
    }
};

const statusIcon = (status: ChecklistToolItemStatus): IconName => {
    switch (status) {
        case 'completed':
            return 'checkbox-circle';
        case 'in_progress':
            return 'list-check-2';
        case 'skipped':
        case 'failed':
            return 'close-circle';
        default:
            return 'checkbox-blank-circle';
    }
};

const MAX_INLINE_CHECKLIST_ROWS = 3;

export const ConciseChecklistPreview: React.FC<{
    items: readonly ChecklistToolItem[];
    onExpand: () => void;
}> = ({ items, onExpand }) => {
    const { t } = useI18n();
    if (items.length === 0) return null;

    const focused = items.filter((item) => item.status === 'in_progress' || item.status === 'failed');
    const preview = focused.length > 0
        ? focused.slice(0, MAX_INLINE_CHECKLIST_ROWS)
        : items.filter((item) => item.status === 'pending').slice(0, 1);

    if (preview.length === 0) return null;
    const remaining = Math.max(0, items.length - preview.length);

    return (
        <div className="mt-0.5 mb-1 ms-5 space-y-0.5 typography-meta" data-concise-checklist-preview="">
            {preview.map((item) => (
                <div key={item.id} className="flex min-w-0 items-center gap-1.5">
                    <Icon
                        name={statusIcon(item.status)}
                        className="size-3 shrink-0 text-muted-foreground"
                        style={{ color: statusColor(item.status) }}
                    />
                    <span
                        dir="auto"
                        className={cn(
                            'oc-ui-start-align min-w-0 truncate',
                            item.status === 'failed' ? 'text-[var(--status-error)]' : 'text-foreground',
                        )}
                    >
                        {item.content}
                    </span>
                </div>
            ))}
            {remaining > 0 ? (
                <button
                    type="button"
                    className="typography-meta text-muted-foreground hover:text-foreground"
                    onClick={(event) => {
                        event.stopPropagation();
                        onExpand();
                    }}
                >
                    {remaining === 1
                        ? t('chat.toolVis.checklist.moreItemsOne')
                        : t('chat.toolVis.checklist.moreItemsMany', { count: remaining })}
                </button>
            ) : null}
        </div>
    );
};

export const TaskCreateInlinePreview: React.FC<{ description: string | undefined; subject: string | undefined }> = ({ description, subject }) => {
    if (!description || description === subject) return null;
    return (
        <div
            dir="auto"
            className="oc-ui-start-align ms-5 mb-0.5 line-clamp-1 typography-meta text-muted-foreground"
            title={description}
        >
            {description}
        </div>
    );
};

export const TaskCreateExpandedBody: React.FC<{ parsed: ParsedTaskCreate }> = ({ parsed }) => {
    const { t } = useI18n();
    return (
        <div className="min-w-0 space-y-1.5">
            {parsed.taskId ? <Field label={t('chat.toolVis.task.field.id')}>{`#${parsed.taskId}`}</Field> : null}
            {parsed.subject ? <Field label={t('chat.toolVis.task.field.subject')}><span dir="auto">{parsed.subject}</span></Field> : null}
            {parsed.activeForm ? <Field label={t('chat.toolVis.task.field.activeForm')}><span dir="auto">{parsed.activeForm}</span></Field> : null}
            {parsed.owner ? <Field label={t('chat.toolVis.task.field.owner')}>{parsed.owner}</Field> : null}
            {parsed.blockedBy?.length ? <Field label={t('chat.toolVis.task.field.blockedBy')}>{parsed.blockedBy.map((id) => `#${id}`).join(', ')}</Field> : null}
            {parsed.blocks?.length ? <Field label={t('chat.toolVis.task.field.blocks')}>{parsed.blocks.map((id) => `#${id}`).join(', ')}</Field> : null}
            {parsed.description ? (
                <Field label={t('chat.toolVis.task.field.description')}>
                    <span dir="auto" className="whitespace-pre-wrap break-words">{parsed.description}</span>
                </Field>
            ) : null}
        </div>
    );
};

export const TaskUpdateExpandedBody: React.FC<{ parsed: ParsedTaskUpdate; resolvedSubject?: string }> = ({ parsed, resolvedSubject }) => {
    const { t } = useI18n();
    const subject = parsed.subject ?? resolvedSubject;
    const fromLabel = taskStatusLabel(parsed.statusFrom, t);
    const toLabel = taskStatusLabel(parsed.statusTo ?? parsed.status, t);
    const statusText = fromLabel && toLabel && fromLabel !== toLabel
        ? `${fromLabel} → ${toLabel}`
        : toLabel;

    return (
        <div className="min-w-0 space-y-1.5">
            {parsed.taskId ? <Field label={t('chat.toolVis.task.field.id')}>{`#${parsed.taskId}`}</Field> : null}
            {subject ? <Field label={t('chat.toolVis.task.field.subject')}><span dir="auto">{subject}</span></Field> : null}
            {statusText ? (
                <Field label={t('chat.toolVis.task.field.status')}>
                    <span
                        style={parsed.statusTo === 'completed' || parsed.status === 'completed'
                            ? { color: 'var(--status-success)' }
                            : parsed.statusTo === 'in_progress' || parsed.status === 'in_progress'
                                ? { color: 'var(--status-info)' }
                                : undefined}
                    >
                        {statusText}
                    </span>
                </Field>
            ) : null}
            {parsed.activeForm ? <Field label={t('chat.toolVis.task.field.activeForm')}><span dir="auto">{parsed.activeForm}</span></Field> : null}
            {parsed.owner ? <Field label={t('chat.toolVis.task.field.owner')}>{parsed.owner}</Field> : null}
            {parsed.addBlockedBy?.length ? <Field label={t('chat.toolVis.task.field.blockedBy')}>{parsed.addBlockedBy.map((id) => `#${id}`).join(', ')}</Field> : null}
            {parsed.addBlocks?.length ? <Field label={t('chat.toolVis.task.field.blocks')}>{parsed.addBlocks.map((id) => `#${id}`).join(', ')}</Field> : null}
            {parsed.updatedFields?.length ? <Field label={t('chat.toolVis.task.field.updatedFields')}>{parsed.updatedFields.join(', ')}</Field> : null}
            {parsed.description ? (
                <Field label={t('chat.toolVis.task.field.description')}>
                    <span dir="auto" className="whitespace-pre-wrap break-words">{parsed.description}</span>
                </Field>
            ) : null}
        </div>
    );
};

export const TaskStopExpandedBody: React.FC<{ parsed: ParsedTaskStop }> = ({ parsed }) => {
    const { t } = useI18n();
    return (
        <div className="min-w-0 space-y-2">
            {parsed.taskId ? <Field label={t('chat.toolVis.task.field.id')}>{parsed.taskId}</Field> : null}
            {parsed.taskType ? <Field label={t('chat.toolVis.task.field.type')}>{parsed.taskType}</Field> : null}
            {parsed.command ? (
                <div className="space-y-1">
                    <div className="typography-micro font-medium text-muted-foreground">{t('chat.toolVis.task.field.command')}</div>
                    <CommandOutput output={parsed.command} language="bash" />
                </div>
            ) : null}
            {parsed.message && !parsed.command ? (
                <div dir="auto" className="typography-meta whitespace-pre-wrap break-words text-muted-foreground">{parsed.message}</div>
            ) : null}
        </div>
    );
};

export const ManageTaskExpandedBody: React.FC<{ parsed: ParsedManageTask; output?: string }> = ({ parsed, output }) => {
    const { t } = useI18n();
    const actionKey = manageTaskActionKey(parsed.action);
    return (
        <div className="min-w-0 space-y-2">
            {parsed.action ? <Field label={t('chat.toolVis.task.field.action')}>{actionKey ? t(actionKey) : parsed.action}</Field> : null}
            {parsed.taskId ? <Field label={t('chat.toolVis.task.field.id')}><span dir="ltr">{parsed.taskId}</span></Field> : null}
            {parsed.input ? (
                <Field label={t('chat.toolVis.task.field.input')}>
                    <span dir="auto" className="whitespace-pre-wrap break-words">{parsed.input}</span>
                </Field>
            ) : null}
            {output?.trim() ? <CommandOutput output={output.trim()} language="text" /> : null}
        </div>
    );
};
