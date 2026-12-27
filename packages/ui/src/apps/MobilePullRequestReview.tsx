import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { MobileSheetSearch } from '@/components/ui/MobileSheetList';
import { SortableTabsStrip, type SortableTabsStripItem } from '@/components/ui/sortable-tabs-strip';
import { useChangeRequestReviewContext } from '@/components/review/useChangeRequestReview';
import { DiffFileTypeFilter } from '@/components/views/DiffFileTypeFilter';
import { buildDiffTreeRows } from '@/components/views/diffFileTree';
import { PullRequestReviewDetails } from '@/components/views/diffView/PullRequestReviewSidebar';
import { UnreviewedFilesToggle } from '@/components/views/UnreviewedFilesToggle';
import type { SourceControlReadContext } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import type { PullRequestReviewTab } from '@/stores/usePullRequestSelectionStore';

import { MobileComparisonFileList, type ComparisonFileListItem } from './MobileChangesFiles';
import { MobileChangesState } from './MobileDiffDetail';
import type { MobileDiffFileFilterState, MobilePrReviewListMode } from './mobilePrReviewPrefs';

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set();
const TOOLBAR_ICON_BUTTON_CLASS = '-my-1 flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground touch-manipulation focus:outline-none active:bg-interactive-hover hover:text-foreground';

const fileBaseName = (path: string): string => {
  const trimmed = path.replace(/\/$/, '');
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
};

interface MobilePullRequestReviewProps {
  visible: boolean;
  context: SourceControlReadContext;
  sourceRepo: { owner: string; repo: string };
  number: number;
  retryBinding: () => void;
  onSubmitted: () => void;
  comparisonHead?: string | null;
  activeTab: PullRequestReviewTab;
  onActiveTabChange: (tab: PullRequestReviewTab) => void;
  files: ComparisonFileListItem[];
  totalVisibleCount: number;
  reviewedVisibleCount: number;
  reviewedPaths: ReadonlySet<string>;
  listMode: MobilePrReviewListMode;
  onListModeChange: (mode: MobilePrReviewListMode) => void;
  unreviewedOnly: boolean;
  onUnreviewedOnlyChange: (enabled: boolean) => void;
  fileFilter: MobileDiffFileFilterState;
  activePath: string | null;
  onSelectFile: (path: string) => void;
  onToggleReviewedInPlace: (path: string) => void;
  onToggleReviewedAndAdvance: (path: string) => void;
  commentJumpNonce: number;
  filesFallback?: React.ReactNode;
  diffContent: React.ReactNode;
  memoryKey?: string | null;
  memoryReady?: boolean;
}

export const MobilePullRequestReview: React.FC<MobilePullRequestReviewProps> = ({
  visible,
  context,
  sourceRepo,
  number,
  retryBinding,
  onSubmitted,
  comparisonHead,
  activeTab,
  onActiveTabChange,
  files,
  totalVisibleCount,
  reviewedVisibleCount,
  reviewedPaths,
  listMode,
  onListModeChange,
  unreviewedOnly,
  onUnreviewedOnlyChange,
  fileFilter,
  activePath,
  onSelectFile,
  onToggleReviewedInPlace,
  onToggleReviewedAndAdvance,
  commentJumpNonce,
  filesFallback,
  diffContent,
  memoryKey,
  memoryReady,
}) => {
  const { t } = useI18n();
  const changeRequestReview = useChangeRequestReviewContext();
  const commentedPaths = React.useMemo(() => {
    const viewerPaths = changeRequestReview?.state?.viewerCommentedPaths;
    const drafts = changeRequestReview?.state?.draft?.comments;
    if (!viewerPaths?.length && !drafts?.length) return undefined;
    const paths = new Set(viewerPaths);
    drafts?.forEach((draft) => paths.add(draft.path));
    return paths;
  }, [changeRequestReview?.state?.draft?.comments, changeRequestReview?.state?.viewerCommentedPaths]);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [fileSheetOpen, setFileSheetOpen] = React.useState(false);
  const [lastVisible, setLastVisible] = React.useState(visible);
  if (lastVisible !== visible) {
    setLastVisible(visible);
    if (!visible && fileSheetOpen) setFileSheetOpen(false);
  }
  const [lastCommentJumpNonce, setLastCommentJumpNonce] = React.useState(commentJumpNonce);
  if (lastCommentJumpNonce !== commentJumpNonce) {
    setLastCommentJumpNonce(commentJumpNonce);
    if (fileSheetOpen) setFileSheetOpen(false);
  }
  const [collapsedDirectories, setCollapsedDirectories] = React.useState<ReadonlySet<string>>(EMPTY_COLLAPSED);
  const [lastActivePath, setLastActivePath] = React.useState(activePath);
  if (lastActivePath !== activePath) {
    setLastActivePath(activePath);
    if (activePath && collapsedDirectories.size > 0) {
      const hiding = Array.from(collapsedDirectories).filter((dir) => activePath.startsWith(`${dir}/`));
      if (hiding.length > 0) {
        const next = new Set(collapsedDirectories);
        hiding.forEach((dir) => next.delete(dir));
        setCollapsedDirectories(next);
      }
    }
  }
  const [filesScrollNonce, setFilesScrollNonce] = React.useState(0);
  const [sheetScrollNonce, setSheetScrollNonce] = React.useState(0);

  const handleToggleDirectory = (path: string) => {
    setCollapsedDirectories((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const allDirectoryPaths = React.useMemo(
    () => buildDiffTreeRows(files, EMPTY_COLLAPSED)
      .filter((row) => row.kind === 'directory')
      .map((row) => row.path),
    [files],
  );
  const allDirectoriesCollapsed = allDirectoryPaths.length > 0
    && allDirectoryPaths.every((path) => collapsedDirectories.has(path));

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredFiles = React.useMemo(() => {
    if (!trimmedQuery) return files;
    return files.filter((file) => (
      file.path.toLowerCase().includes(trimmedQuery)
      || (file.previousPath?.toLowerCase().includes(trimmedQuery) ?? false)
    ));
  }, [files, trimmedQuery]);

  const currentIndex = activePath ? files.findIndex((file) => file.path === activePath) : -1;
  const hasPrevious = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < files.length - 1;
  const activeIsReviewed = activePath ? reviewedPaths.has(activePath) : false;

  const fileCountLabel = totalVisibleCount > 0
    ? (unreviewedOnly && files.length !== totalVisibleCount ? `${files.length}/${totalVisibleCount}` : String(totalVisibleCount))
    : null;

  const tabs = React.useMemo<SortableTabsStripItem[]>(() => [
    {
      id: 'overview',
      label: t('review.mobile.tab.overview'),
      icon: <Icon name="git-pull-request" className="size-3.5" />,
    },
    {
      id: 'files',
      label: t('diffView.section.files'),
      icon: <Icon name="file-list-2" className="size-3.5" />,
      accessory: fileCountLabel ? (
        <span className="shrink-0 typography-micro tabular-nums text-muted-foreground">{fileCountLabel}</span>
      ) : null,
    },
    {
      id: 'diff',
      label: t('mobile.nav.changes'),
      icon: <Icon name="file-text" className="size-3.5" />,
    },
  ], [fileCountLabel, t]);

  const handleSelectTab = (id: string) => {
    if (id !== 'overview' && id !== 'files' && id !== 'diff') return;
    onActiveTabChange(id);
    if (id === 'files') setFilesScrollNonce((value) => value + 1);
  };

  const openFileSheet = () => {
    setFileSheetOpen(true);
    setSheetScrollNonce((value) => value + 1);
  };

  const renderFileBrowser = (placement: 'tab' | 'sheet') => {
    const isTree = listMode === 'tree';
    const effectiveViewMode: MobilePrReviewListMode = trimmedQuery ? 'flat' : listMode;
    const handlePickFile = (path: string) => {
      onSelectFile(path);
      if (placement === 'sheet') setFileSheetOpen(false);
      else onActiveTabChange('diff');
    };
    const showSearchControls = !filesFallback || totalVisibleCount > 0;

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-mobile-pr-files={placement}>
        {showSearchControls ? (
          <>
            <div className="shrink-0">
              <MobileSheetSearch
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t('mobile.files.search.placeholder')}
                actions={(
                  <>
                    {searchQuery ? (
                      <button
                        type="button"
                        className={TOOLBAR_ICON_BUTTON_CLASS}
                        aria-label={t('sidebarFilesTree.search.clearAria')}
                        onClick={() => setSearchQuery('')}
                      >
                        <Icon name="close" className="size-4" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={cn(
                        TOOLBAR_ICON_BUTTON_CLASS,
                        isTree && 'bg-interactive-selection text-interactive-selection-foreground',
                      )}
                      aria-pressed={isTree}
                      aria-label={t(isTree ? 'diffView.fileTree.showAsList' : 'diffView.fileTree.showAsTree')}
                      title={t(isTree ? 'diffView.fileTree.showAsList' : 'diffView.fileTree.showAsTree')}
                      onClick={() => onListModeChange(isTree ? 'flat' : 'tree')}
                    >
                      <Icon name={isTree ? 'node-tree' : 'list-unordered'} className="size-4" />
                    </button>
                    {isTree && !trimmedQuery && allDirectoryPaths.length > 0 ? (
                      <button
                        type="button"
                        className={TOOLBAR_ICON_BUTTON_CLASS}
                        aria-label={t(allDirectoriesCollapsed ? 'diffView.actions.expandAll' : 'diffView.actions.collapseAll')}
                        title={t(allDirectoriesCollapsed ? 'diffView.actions.expandAll' : 'diffView.actions.collapseAll')}
                        onClick={() => setCollapsedDirectories(allDirectoriesCollapsed ? EMPTY_COLLAPSED : new Set(allDirectoryPaths))}
                      >
                        <Icon name={allDirectoriesCollapsed ? 'expand-up-down' : 'collapse-vertical'} className="size-4" />
                      </button>
                    ) : null}
                  </>
                )}
              />
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-edge-muted px-3 py-1.5">
              <span className="typography-micro tabular-nums text-muted-foreground" data-mobile-pr-reviewed-progress="">
                {t('diffView.reviewed.progress', { reviewed: reviewedVisibleCount, total: totalVisibleCount })}
              </span>
              <div className="ms-auto flex shrink-0 items-center gap-1.5">
                {placement === 'tab' ? (
                  <DiffFileTypeFilter
                    mobile
                    options={fileFilter.options}
                    excludedTypes={fileFilter.excludedTypes}
                    hiddenCount={fileFilter.hiddenCount}
                    onChange={fileFilter.setTypes}
                  />
                ) : null}
                <UnreviewedFilesToggle enabled={unreviewedOnly} onChange={onUnreviewedOnlyChange} />
              </div>
            </div>
          </>
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
          {filesFallback ? (
            filesFallback
          ) : trimmedQuery && filteredFiles.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <MobileChangesState message={t('mobile.files.search.empty')} />
            </div>
          ) : (
            <MobileComparisonFileList
              files={filteredFiles}
              viewMode={effectiveViewMode}
              collapsedDirectories={collapsedDirectories}
              onToggleDirectory={handleToggleDirectory}
              onSelect={handlePickFile}
              selectedPath={activePath}
              memoryKey={placement === 'tab' ? memoryKey : null}
              memoryReady={placement === 'tab' ? memoryReady : false}
              compactIndent
              reviewedPaths={reviewedPaths}
              onToggleReviewed={onToggleReviewedInPlace}
              commentedPaths={commentedPaths}
              showReviewMarks
              scrollSelectedIntoView={placement === 'sheet' ? sheetScrollNonce : filesScrollNonce}
            />
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-mobile-pr-review="">
      <div className="h-11 shrink-0 border-b border-edge-muted px-2 py-1">
        <SortableTabsStrip
          items={tabs}
          activeId={activeTab}
          onSelect={handleSelectTab}
          layoutMode="fit"
          variant="active-pill"
          nonCompositedIndicator
          className="h-full"
        />
      </div>

      <div hidden={activeTab !== 'overview'} className={cn('min-h-0 flex-1 flex-col overflow-hidden', activeTab === 'overview' && 'flex')} data-mobile-pr-panel="overview">
        <React.Activity mode={visible && activeTab === 'overview' ? 'visible' : 'hidden'}>
          <PullRequestReviewDetails
            context={context}
            sourceRepo={sourceRepo}
            number={number}
            retryBinding={retryBinding}
            onSubmitted={onSubmitted}
            scrollEntirePreview
            comparisonHead={comparisonHead}
          />
        </React.Activity>
      </div>

      <div hidden={activeTab !== 'files'} className={cn('min-h-0 flex-1 flex-col overflow-hidden', activeTab === 'files' && 'flex')} data-mobile-pr-panel="files">
        <React.Activity mode={visible && activeTab === 'files' ? 'visible' : 'hidden'}>
          {renderFileBrowser('tab')}
        </React.Activity>
      </div>

      <div hidden={activeTab !== 'diff'} className={cn('min-h-0 flex-1 flex-col overflow-hidden', activeTab === 'diff' && 'flex')} data-mobile-pr-panel="diff">
        <React.Activity mode={visible && activeTab === 'diff' ? 'visible' : 'hidden'}>
          <div className="min-h-0 flex-1 overflow-hidden">
            {diffContent}
          </div>
          {files.length > 0 ? (
            <div
              className="flex shrink-0 items-center gap-1 border-t border-edge-muted bg-background px-2 py-1.5"
              data-mobile-pr-diff-nav=""
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-9 shrink-0"
                disabled={!hasPrevious}
                aria-label={t('review.mobile.previousFile')}
                onClick={() => {
                  if (hasPrevious) onSelectFile(files[currentIndex - 1].path);
                }}
              >
                <Icon name="arrow-left-s" className="size-5" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 min-w-0 flex-1 justify-between gap-1.5 px-2.5"
                aria-label={activePath && currentIndex >= 0
                  ? `${t('review.mobile.openFileList')} · ${t('review.mobile.filePosition', { current: currentIndex + 1, total: files.length })}`
                  : t('review.mobile.openFileList')}
                aria-haspopup="dialog"
                aria-expanded={fileSheetOpen}
                onClick={openFileSheet}
              >
                <Icon name="file-list-2" className="size-4 shrink-0 text-muted-foreground" />
                <span dir="ltr" className="oc-ui-start-align min-w-0 flex-1 truncate typography-meta font-medium text-foreground">
                  {activePath ? fileBaseName(activePath) : t('diffView.section.files')}
                </span>
                {currentIndex >= 0 ? (
                  <span className="shrink-0 typography-micro tabular-nums text-muted-foreground">
                    {currentIndex + 1}/{files.length}
                  </span>
                ) : null}
                <Icon name="arrow-down-s" className="size-3.5 shrink-0 text-muted-foreground" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-9 shrink-0"
                disabled={!hasNext}
                aria-label={t('review.mobile.nextFile')}
                onClick={() => {
                  if (hasNext) onSelectFile(files[currentIndex + 1].path);
                }}
              >
                <Icon name="arrow-right-s" className="size-5" />
              </Button>
              {activePath ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className={cn(
                    'size-9 shrink-0',
                    activeIsReviewed ? 'text-[var(--status-success)]' : 'text-muted-foreground',
                  )}
                  aria-label={activeIsReviewed ? t('diffView.actions.unmarkReviewed') : t('diffView.actions.markReviewed')}
                  aria-pressed={activeIsReviewed}
                  onClick={() => onToggleReviewedAndAdvance(activePath)}
                >
                  <Icon name={activeIsReviewed ? 'checkbox-circle' : 'checkbox-blank-circle'} className="size-5" />
                </Button>
              ) : null}
            </div>
          ) : null}
        </React.Activity>
      </div>

      <MobileOverlayPanel
        open={fileSheetOpen}
        onClose={() => setFileSheetOpen(false)}
        title={t('diffView.section.files')}
        scrollContent={false}
        contentMaxHeightClassName="max-h-[min(78dvh,640px)]"
      >
        {renderFileBrowser('sheet')}
      </MobileOverlayPanel>
    </div>
  );
};
