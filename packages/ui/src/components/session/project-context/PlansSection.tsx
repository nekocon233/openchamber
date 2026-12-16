import React from 'react';

import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { requestFileAccess } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import {
  PROJECT_PLAN_TITLE_MAX_LENGTH,
  parsePlanMarkdown,
  type ProjectPlanLink,
  type ProjectPlanProgress,
} from '@/lib/projectContextApi';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { cn } from '@/lib/utils';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { KnowledgeComposer } from './KnowledgeComposer';
import { KNOWLEDGE_ICON_BUTTON_CLASS, useKnowledgeYieldClass } from './knowledgeRowStyle';
import { KnowledgeMenu, KnowledgePinToggle, KnowledgeRowContextMenu } from './KnowledgeActions';
import { ButtonTooltip } from '@/components/ui/action-toolbar';
import { formatKnowledgeDate } from './knowledgeFormat';
import { planDeleteKey, usePendingKnowledgeDeletes } from './pendingKnowledgeDeletes';
import { usePlanActions } from './usePlanActions';
import { useUIStore } from '@/stores/useUIStore';

const PLAN_LIST_REFRESH_MS = 10_000;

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

export const PlansSection: React.FC<{
  projectPath: string | null;
  plans: ProjectPlanLink[];
  onOpenPlan: (plan: { id: string; title: string }) => void;
  pinnedPlanIds: ReadonlySet<string>;
  onTogglePinned: (planId: string, pinned: boolean) => Promise<boolean>;
}> = ({ projectPath, plans, onOpenPlan, pinnedPlanIds, onTogglePinned }) => {
  const { t } = useI18n();
  const runtimeKey = React.useRef(getRuntimeKey()).current;
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [isImporting, setIsImporting] = React.useState(false);
  const createPlan = useProjectContextStore((state) => state.createPlan);
  const pendingDeletes = usePendingKnowledgeDeletes();
  const actionsFor = usePlanActions();
  const yieldToActions = useKnowledgeYieldClass();
  const isMobile = useUIStore((state) => state.isMobile);
  const loadContext = useProjectContextStore((state) => state.load);

  React.useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void loadContext({ force: true });
    }, PLAN_LIST_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadContext]);

  const importPlanFromText = React.useCallback(
    async (text: string, fallbackTitle: string) => {
      if (!text.trim()) {
        toast.error(t('rightSidebar.contextNotesTodo.toast.planFileEmpty'));
        return;
      }
      const parsed = parsePlanMarkdown(text, fallbackTitle || t('rightSidebar.contextNotesTodo.plan.defaultTitle'));
      const created = await createPlan({ title: parsed.title, body: parsed.body }, runtimeKey);
      if (runtimeKey !== getRuntimeKey()) return;
      if (!created) {
        toast.error(t('rightSidebar.contextNotesTodo.toast.importPlanFailed'));
        return;
      }
      toast.success(t('rightSidebar.contextNotesTodo.toast.planImported'));
    },
    [createPlan, runtimeKey, t]
  );

  const handleTriggerImport = React.useCallback(async () => {
    if (isImporting) {
      return;
    }
    const result = await requestFileAccess({
      defaultPath: projectPath ?? undefined,
      filters: [
        { name: t('contextTooltips.workspace.plans.filterPlanFiles'), extensions: ['md', 'markdown', 'txt'] },
        { name: t('contextTooltips.workspace.plans.filterAllFiles'), extensions: ['*'] },
      ],
    });

    if (result.success && result.path) {
      setIsImporting(true);
      try {
        const params = new URLSearchParams({ path: result.path, allowOutsideWorkspace: 'true' });
        if (result.outsideFileGrant) {
          params.set('outsideFileGrant', result.outsideFileGrant);
        }
        const response = await runtimeFetch(`/api/fs/read?${params.toString()}`, { cache: 'no-store' });
        if (!response.ok) {
          toast.error(t('rightSidebar.contextNotesTodo.toast.readPlanFileFailed'));
          return;
        }
        const text = await response.text();
        const fallbackTitle = result.path.split('/').pop()?.replace(/\.(md|markdown|txt)$/i, '').trim() || '';
        await importPlanFromText(text, fallbackTitle);
      } catch (error) {
        const description = error instanceof Error ? error.message : undefined;
        toast.error(t('rightSidebar.contextNotesTodo.toast.readPlanFileFailed'), description ? { description } : undefined);
      } finally {
        setIsImporting(false);
      }
      return;
    }

    if (result.error === 'Native file picker not available') {
      fileInputRef.current?.click();
    }
  }, [importPlanFromText, isImporting, projectPath, t]);

  const handleUploadFile = React.useCallback(
    async (file: File | null) => {
      if (!file) {
        return;
      }
      setIsImporting(true);
      try {
        const text = await file.text();
        const fallbackTitle = file.name.replace(/\.(md|markdown|txt)$/i, '').trim();
        await importPlanFromText(text, fallbackTitle);
      } catch (error) {
        const description = error instanceof Error ? error.message : undefined;
        toast.error(t('rightSidebar.contextNotesTodo.toast.readPlanFileFailed'), description ? { description } : undefined);
      } finally {
        setIsImporting(false);
      }
    },
    [importPlanFromText, t]
  );

  const handleTogglePinned = React.useCallback(
    async (planId: string, pinned: boolean) => {
      const ok = await onTogglePinned(planId, pinned);
      if (!ok) {
        const detail = useProjectContextStore.getState().entry.error;
        toast.error(t('rightSidebar.contextNotesTodo.toast.updatePlanFailed'), detail ? { description: detail } : undefined);
      }
    },
    [onTogglePinned, t]
  );

  const visiblePlans = React.useMemo(
    () => plans.filter((plan) => !pendingDeletes.has(planDeleteKey(plan.id))),
    [pendingDeletes, plans],
  );

  const handleOpenPlan = React.useCallback(
    (plan: ProjectPlanLink) => onOpenPlan({ id: plan.id, title: plan.title }),
    [onOpenPlan]
  );

  const mountedRef = React.useRef(false);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleCreatePlan = React.useCallback(async (title: string) => {
    const created = await createPlan({ title, body: '' }, runtimeKey);
    if (!created) {
      const detail = useProjectContextStore.getState().entry.error;
      if (runtimeKey === getRuntimeKey()) toast.error(t('rightSidebar.contextNotesTodo.toast.createPlanFailed'), detail ? { description: detail } : undefined);
      return false;
    }
    if (mountedRef.current && runtimeKey === getRuntimeKey()) handleOpenPlan(created);
    return true;
  }, [createPlan, handleOpenPlan, runtimeKey, t]);

  return (
    <div className="space-y-2">
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          void handleUploadFile(file);
          event.currentTarget.value = '';
        }}
      />
      <KnowledgeComposer
        placeholder={t('rightSidebar.contextNotesTodo.plans.newPlaceholder')}
        addLabel={t('rightSidebar.contextNotesTodo.plans.create')}
        maxLength={PROJECT_PLAN_TITLE_MAX_LENGTH}
        legacyDraftProjectPath={projectPath}
        draftKind="plan"
        dictation={false}
        onSubmit={handleCreatePlan}
        extraActions={(
          <ButtonTooltip label={t('rightSidebar.contextNotesTodo.plans.importFromFile')} className="shrink-0">
            <button
              type="button"
              onClick={handleTriggerImport}
              disabled={isImporting}
              className={KNOWLEDGE_ICON_BUTTON_CLASS}
              aria-label={t('rightSidebar.contextNotesTodo.plans.importFromFile')}
            >
              <Icon name="upload-2" className="h-3.5 w-3.5" />
            </button>
          </ButtonTooltip>
        )}
      />

      {visiblePlans.length > 0 ? (
        <ul className="flex flex-col">
          {visiblePlans.map((plan) => {
            const pinned = pinnedPlanIds.has(plan.id);
            const menuItems = actionsFor(plan);
            return (
              <KnowledgeRowContextMenu
                key={plan.id}
                items={menuItems}
                render={(
                  <li data-knowledge-entry-id={plan.id} className="group/knowledge relative flex items-center rounded-md" />
                )}
              >
                <button
                  type="button"
                  onClick={() => handleOpenPlan(plan)}
                  className="oc-title-rest flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-start transition-colors hover:text-foreground focus-visible:outline-none"
                >
                  <span className="min-w-0 truncate typography-ui-label" dir="auto" title={plan.title}>{plan.title}</span>
                  {plan.progress ? <PlanProgressLabel progress={plan.progress} /> : null}
                  <span className={cn('ms-auto flex flex-shrink-0 items-center gap-1 typography-micro text-muted-foreground transition-opacity', yieldToActions)}>
                    {pinned && !isMobile ? (
                      <span className="inline-flex" title={t('rightSidebar.contextNotesTodo.pin.attached')}>
                        <Icon name="pushpin-2-fill" className="size-3" />
                        <span className="sr-only">{t('rightSidebar.contextNotesTodo.pin.attached')}</span>
                      </span>
                    ) : null}
                    {formatKnowledgeDate(plan.createdAt)}
                  </span>
                </button>
                <div
                  className={cn(
                    'flex flex-shrink-0 items-center gap-0.5 pe-1',
                    !isMobile && 'pointer-events-none absolute inset-y-0 end-0 group-hover/knowledge:pointer-events-auto group-has-[:focus-visible]/knowledge:pointer-events-auto',
                  )}
                >
                  <KnowledgePinToggle pinned={pinned} onToggle={() => void handleTogglePinned(plan.id, !pinned)} />
                  <KnowledgeMenu items={menuItems} />
                </div>
              </KnowledgeRowContextMenu>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
};
