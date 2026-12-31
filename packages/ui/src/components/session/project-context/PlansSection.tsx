import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import type { ProjectPlanProgress } from '@/lib/projectContextApi';

export const PlanProgressLabel: React.FC<{ progress: ProjectPlanProgress }> = ({ progress }) => {
  const { t } = useI18n();
  if (progress.done >= progress.total) {
    const done = t('rightSidebar.contextNotesTodo.plans.progress.done');
    return (
      <span className="inline-flex shrink-0 items-center" title={done}>
        <Icon name="check" className="size-3.5 text-[var(--status-success)]" />
        <span className="sr-only">{done}</span>
      </span>
    );
  }
  return (
    <span
      className="shrink-0 typography-micro tabular-nums text-muted-foreground"
      title={t('rightSidebar.contextNotesTodo.plans.progress.title', { done: progress.done, total: progress.total })}
    >
      {`${progress.done}/${progress.total}`}
    </span>
  );
};
