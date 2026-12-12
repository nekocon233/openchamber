import React from 'react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { ChecklistToolItem, ChecklistToolItemStatus } from '@/lib/opencode/tools';
import { cn } from '@/lib/utils';

const STATUS_KEYS = {
  pending: 'chat.nativeTasks.status.pending',
  in_progress: 'chat.nativeTasks.status.running',
  completed: 'chat.nativeTasks.status.completed',
  skipped: 'chat.toolVis.checklist.skipped',
  failed: 'chat.toolVis.checklist.failed',
} satisfies Record<ChecklistToolItemStatus, I18nKey>;

const STATUS_COLORS = {
  pending: undefined,
  in_progress: 'var(--status-info)',
  completed: 'var(--status-success)',
  skipped: undefined,
  failed: 'var(--status-error)',
} satisfies Record<ChecklistToolItemStatus, string | undefined>;

const STATUS_ICONS = {
  pending: 'checkbox-blank-circle',
  in_progress: 'list-check-2',
  completed: 'checkbox-circle',
  skipped: 'close-circle',
  failed: 'close-circle',
} satisfies Record<ChecklistToolItemStatus, IconName>;

export function ChecklistToolContent({ items }: { items: ChecklistToolItem[] }) {
  const { t } = useI18n();
  if (items.length === 0) {
    return <p className="typography-meta text-muted-foreground">{t('chat.toolPart.checklist.empty')}</p>;
  }
  return (
    <ul className="typography-meta space-y-2" aria-label={t('chat.toolPart.checklist.title')}>
      {items.map((item) => (
        <li key={item.id} className="flex items-start gap-2" data-checklist-item-id={item.id}>
          <Icon
            name={STATUS_ICONS[item.status]}
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            style={{ color: STATUS_COLORS[item.status] }}
          />
          <span
            dir="auto"
            className={cn(
              'oc-ui-start-align min-w-0 flex-1 whitespace-pre-wrap break-words select-text',
              item.status === 'skipped' && 'text-muted-foreground line-through',
            )}
          >
            {item.content}
          </span>
          <span
            className="shrink-0 text-muted-foreground"
            style={item.status === 'failed' ? { color: 'var(--status-error)' } : undefined}
          >
            {t(STATUS_KEYS[item.status])}
          </span>
        </li>
      ))}
    </ul>
  );
}
