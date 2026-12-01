import * as React from 'react';
import { Icon } from '@/components/icon/Icon';
import { WorkspacePanelSearch, WorkspacePanelToolbar } from '@/components/layout/WorkspacePanelChrome';
import { Button } from '@/components/ui/button';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useDeviceInfo } from '@/lib/device';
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
  const { isMobile } = useDeviceInfo();
  const refreshLabel = t('gitView.pr.actions.refresh');
  const tabs = (['all', 'active', 'failure', 'branch'] as const).map(id => ({
    id, label: t(`ciRuns.filter.${id}`),
  }));
  return (
    <WorkspacePanelToolbar
      tabs={<SortableTabsStrip items={tabs} activeId={filter}
        onSelect={id => { const tab = tabs.find(item => item.id === id); if (tab) onSelect(tab.id); }}
        variant="active-pill" layoutMode={isMobile ? 'scrollable' : 'fit'} intrinsicWidth />}
      search={<WorkspacePanelSearch value={query} onChange={onChange} label={t('ciRuns.search.placeholder')}
        inputRef={searchRef} onKeyDown={onSearchKeyDown}
        trailing={<Button size="sm" variant="ghost" disabled={refreshing || !refreshEnabled} onClick={onRefresh}
          aria-label={refreshLabel} title={refreshLabel}>
          <Icon name="refresh" className={cn('size-4', refreshing && 'animate-spin')} />
        </Button>} />}
    />
  );
}
