import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { DiffFileFilterEmpty } from '@/components/views/DiffFileTypeFilter';
import { ChangeRequestDiffUnavailable } from '@/components/views/git/ChangeRequestDiffUnavailable';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import type { ChangeRequestTerm } from '@/lib/source-control/providers/descriptor';
import { useI18n } from '@/lib/i18n';
import { MobileChangesState } from './MobileDiffDetail';

interface MobileComparisonFallbackProps {
  mode: 'working' | 'branch' | 'commit' | 'pr' | 'turn';
  prComparison: { diffUnavailable: boolean; provider: string | null; loading: boolean; error: string | null };
  hasSelectedPr: boolean;
  prTerm: ChangeRequestTerm;
  branchComparison: { base: string | null; resolved: boolean };
  hasSelectedCommit: boolean;
  commitComparison: { loading: boolean; error: string | null };
  onRefreshCommit: () => void;
  comparison: { error: string | null };
  onRefreshComparison: () => void;
  fileCount: number | null;
  sourceLabel?: string | null;
  allHiddenByFilter: boolean;
  onRestoreFilter: () => void;
  shownCount: number;
}

export const MobileComparisonFallback: React.FC<MobileComparisonFallbackProps> = ({
  mode,
  prComparison,
  hasSelectedPr,
  prTerm,
  branchComparison,
  hasSelectedCommit,
  commitComparison,
  onRefreshCommit,
  comparison,
  onRefreshComparison,
  fileCount,
  sourceLabel,
  allHiddenByFilter,
  onRestoreFilter,
  shownCount,
}) => {
  const { t } = useI18n();

  if (mode === 'pr' && prComparison.diffUnavailable) return <ChangeRequestDiffUnavailable provider={prComparison.provider} className="h-full" />;
  if (mode === 'pr' && !hasSelectedPr) {
    return (
      <MobileChangesState
        loading={prComparison.loading}
        message={prComparison.error ?? (prComparison.loading
          ? t(changeRequestCopy('session.githubPrPicker.loading.pullRequests', prTerm))
          : t(changeRequestCopy('pullRequestComparison.select', prTerm)))}
      />
    );
  }
  if (mode === 'branch' && !branchComparison.base) {
    return (
      <MobileChangesState
        loading={!branchComparison.resolved}
        message={branchComparison.resolved ? t('gitView.pr.toast.baseBranchRequired') : t('diffView.branch.resolvingBase')}
      />
    );
  }
  if (mode === 'commit' && !hasSelectedCommit) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        {commitComparison.loading ? <Icon name="loader-4" className="size-5 animate-spin text-muted-foreground" /> : null}
        <p className="typography-ui-label text-muted-foreground">{commitComparison.loading ? t('diffView.state.loadingChanges') : commitComparison.error ?? t('commitComparison.noCommits')}</p>
        {commitComparison.error ? <Button variant="outline" size="lg" onClick={onRefreshCommit}>{t('diffView.actions.retry')}</Button> : null}
      </div>
    );
  }
  if (comparison.error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="typography-ui-label font-semibold">{t('diffView.state.failedToLoadDiff')}</p>
        <p className="typography-meta text-muted-foreground">{comparison.error}</p>
        <Button variant="outline" size="lg" onClick={onRefreshComparison}>{t('diffView.actions.retry')}</Button>
      </div>
    );
  }
  if (fileCount === null) return <MobileChangesState loading message={t('diffView.state.loadingChanges')} />;
  if (fileCount === 0) {
    return (
      <MobileChangesState
        icon={mode === 'branch'}
        message={mode === 'pr' ? t('walkthrough.blocked.emptyDiff.description') : mode === 'commit'
          ? t('commitComparison.emptyDiff')
          : t('diffView.branch.empty', { base: sourceLabel ?? '' })}
      />
    );
  }
  if (allHiddenByFilter) return <DiffFileFilterEmpty onRestore={onRestoreFilter} />;
  if (shownCount === 0) return <MobileChangesState message={t('diffView.reviewed.allReviewed')} />;
  return null;
};
