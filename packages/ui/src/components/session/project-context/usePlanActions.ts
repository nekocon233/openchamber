import React from 'react';

import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import type { ProjectPlanLink } from '@/lib/projectContextApi';
import { openSessionOrRun } from '@/lib/multirun/openSessionOrRun';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { planDeleteKey, scheduleKnowledgeDelete } from './pendingKnowledgeDeletes';

type PlanAction = {
  id: 'open-session' | 'delete';
  label: string;
  destructive?: boolean;
  onSelect: () => void;
};

export const usePlanActions = () => {
  const { t } = useI18n();
  const removePlan = useProjectContextStore((state) => state.deletePlan);

  const handleDelete = React.useCallback((planId: string) => {
    scheduleKnowledgeDelete({
      key: planDeleteKey(planId),
      message: t('rightSidebar.contextNotesTodo.deleted.plan'),
      undoLabel: t('rightSidebar.contextNotesTodo.undo'),
      run: () => removePlan(planId),
      onFailure: () => toast.error(t('rightSidebar.contextNotesTodo.toast.deletePlanFailed')),
    });
  }, [removePlan, t]);

  return React.useCallback((plan: ProjectPlanLink, options?: { onDeleted?: () => void }): PlanAction[] => {
    const sessionId = plan.session?.sessionId;
    return [
      ...(sessionId ? [{
        id: 'open-session' as const,
        label: t('rightSidebar.contextNotesTodo.plans.session.open'),
        onSelect: () => openSessionOrRun(sessionId),
      }] : []),
      {
        id: 'delete',
        label: t('rightSidebar.contextNotesTodo.plans.deletePlan'),
        destructive: true,
        onSelect: () => {
          options?.onDeleted?.();
          handleDelete(plan.id);
        },
      },
    ];
  }, [handleDelete, t]);
};
