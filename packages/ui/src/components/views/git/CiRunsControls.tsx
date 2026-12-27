import * as React from 'react';
import { Icon } from '@/components/icon/Icon';
import { WorkspacePanelSearch, WorkspacePanelToolbar } from '@/components/layout/WorkspacePanelChrome';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { WorkspaceViewStates } from '@/stores/useWorkspaceViewStateStore';

type CiFilter = WorkspaceViewStates['ci']['filter'];

export function CiRunsControls({ filter, query, onSelect, onChange, onRefresh, refreshing, refreshEnabled = true, searchRef, onSearchKeyDown }: {
  filter: CiFilter;
  query: string;
  onSelect: (filter: CiFilter) => void;
  onChange: (query: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
  refreshEnabled?: boolean;
  searchRef?: React.RefObject<HTMLInputElement | null>;
  onSearchKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}) {
  const { t } = useI18n();
  const refreshLabel = t('sourceBoard.list.refresh');
  const tabs = (['all', 'active', 'failure', 'branch'] as const).map(id => ({
    id, label: t(`ciRuns.filter.${id}`),
  }));
  return (
    <WorkspacePanelToolbar
      tabs={tabs}
      activeId={filter}
      onSelect={onSelect}
      search={<WorkspacePanelSearch value={query} onChange={onChange} label={t('ciRuns.search.placeholder')}
        inputRef={searchRef} onKeyDown={onSearchKeyDown}
        trailing={<Button size="sm" variant="ghost" disabled={refreshing || !refreshEnabled} onClick={onRefresh}
          aria-label={refreshLabel} title={refreshLabel}>
          <Icon name="refresh" className={cn('size-4', refreshing && 'animate-spin')} />
        </Button>} />}
    />
  );
}
