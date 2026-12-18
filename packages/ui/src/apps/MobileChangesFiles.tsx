import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { ReviewFileMark } from '@/components/review/ReviewFileMark';
import { TREE_INDENT_PX } from '@/components/views/git/changesTree';
import { buildDiffTreeRows } from '@/components/views/diffFileTree';
import { ChangeStats } from '@/components/views/git/ChangeRow';
import { ChangedPathLabel } from '@/components/views/git/ChangedPathLabel';
import { cn } from '@/lib/utils';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { useI18n } from '@/lib/i18n';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useScrollSelectedIntoView } from '@/hooks/useScrollSelectedIntoView';

export type ComparisonFileListItem = { path: string; status: string; insertions: number; deletions: number; previousPath?: string };

const COMPACT_TREE_INDENT_PX = 10;
const MAX_COMPACT_TREE_DEPTH = 6;

export const MobileComparisonFileList: React.FC<{
  files: ComparisonFileListItem[];
  viewMode: 'tree' | 'flat';
  collapsedDirectories: ReadonlySet<string>;
  onToggleDirectory: (path: string) => void;
  onSelect: (path: string) => void;
  selectedPath?: string | null;
  memoryKey?: string | null;
  memoryReady?: boolean;
  compactIndent?: boolean;
  reviewedPaths?: ReadonlySet<string>;
  onToggleReviewed?: (path: string) => void;
  commentedPaths?: ReadonlySet<string>;
  showReviewMarks?: boolean;
  scrollSelectedIntoView?: number;
}> = ({
  files,
  viewMode,
  collapsedDirectories,
  onToggleDirectory,
  onSelect,
  selectedPath,
  memoryKey,
  memoryReady,
  compactIndent = false,
  reviewedPaths,
  onToggleReviewed,
  commentedPaths,
  showReviewMarks = false,
  scrollSelectedIntoView = 0,
}) => {
  const { t } = useI18n();
  const listRef = React.useRef<HTMLUListElement>(null);
  const rows = React.useMemo(
    () => (viewMode === 'tree' ? buildDiffTreeRows(files, collapsedDirectories, commentedPaths) : []),
    [collapsedDirectories, commentedPaths, files, viewMode],
  );
  useScrollSelectedIntoView(listRef, selectedPath, scrollSelectedIntoView);

  const indentStep = compactIndent ? COMPACT_TREE_INDENT_PX : TREE_INDENT_PX;
  const baseIndentOffset = compactIndent ? 8 : 12;
  const guideOffset = compactIndent ? 14 : 18;
  const viewerCommentLabel = t('review.fileMark.viewer');

  const describeStatus = (status: string) => {
    const label = status === 'A' ? t('diffView.change.new')
      : status === 'D' ? t('diffView.change.deleted')
      : status === 'R' ? t('diffView.change.renamed')
      : status === 'C' ? t('diffView.change.copied') : t('diffView.change.modified');
    const color = status === 'A' ? 'var(--status-success)' : status === 'D' ? 'var(--status-error)'
      : status === 'R' || status === 'C' ? 'var(--status-info)' : 'var(--status-warning)';
    return { label, color };
  };
  const renderGuides = (depth: number) => {
    const visibleDepth = compactIndent ? Math.min(depth, MAX_COMPACT_TREE_DEPTH) : depth;
    return Array.from({ length: visibleDepth }, (_, level) => (
      <span
        key={level}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 w-px bg-edge"
        style={{ insetInlineStart: `${level * indentStep + guideOffset}px` }}
      />
    ));
  };

  const renderReviewedToggle = (path: string, isReviewed: boolean) => {
    if (!onToggleReviewed) return null;
    const label = isReviewed ? t('diffView.actions.unmarkReviewed') : t('diffView.actions.markReviewed');
    return (
      <button
        type="button"
        className={cn(
          'flex min-h-11 w-10 shrink-0 items-center justify-center rounded-md touch-manipulation focus:outline-none active:bg-interactive-hover',
          isReviewed ? 'text-[var(--status-success)]' : 'text-muted-foreground',
        )}
        aria-label={label}
        aria-pressed={isReviewed}
        title={label}
        onClick={() => onToggleReviewed(path)}
      >
        <Icon name={isReviewed ? 'checkbox-circle' : 'checkbox-blank-circle'} className="size-4 shrink-0" />
      </button>
    );
  };

  const renderCommentIndicators = (path: string, viewerCommented: boolean) => (
    <>
      {showReviewMarks ? <ReviewFileMark path={path} /> : null}
      {viewerCommented ? (
        <span
          className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
          role="img"
          aria-label={viewerCommentLabel}
          title={viewerCommentLabel}
        >
          <Icon name="chat-3" className="size-3.5" />
        </span>
      ) : null}
    </>
  );

  const isViewerCommented = (file: ComparisonFileListItem): boolean => (
    commentedPaths?.has(file.path) === true
    || (file.previousPath !== undefined && commentedPaths?.has(file.previousPath) === true)
  );

  return (
    <ScrollableOverlay outerClassName="h-full" className="px-2 py-1" useScrollShadow disableHorizontal memoryKey={memoryKey} memoryReady={memoryReady}>
      <ul ref={listRef} aria-label={t('gitView.changes.changedFilesAria')} className="flex flex-col">
        {viewMode === 'tree' ? rows.map((row) => {
          const visualDepth = compactIndent ? Math.min(row.depth, MAX_COMPACT_TREE_DEPTH) : row.depth;
          const indentStyle = visualDepth > 0 ? { paddingInlineStart: `${visualDepth * indentStep + baseIndentOffset}px` } : undefined;
          if (row.kind === 'directory') {
            return (
              <li key={row.key} className="relative">
                {renderGuides(row.depth)}
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-muted-foreground touch-manipulation focus:outline-none active:bg-interactive-hover hover:text-foreground"
                  style={indentStyle}
                  aria-expanded={row.expanded}
                  aria-label={t(row.expanded ? 'diffView.fileTree.collapseDirectoryAria' : 'diffView.fileTree.expandDirectoryAria', { path: row.path })}
                  onClick={() => onToggleDirectory(row.path)}
                >
                  <Icon name="arrow-right-s" className={cn('size-4 shrink-0 transition-transform', row.expanded && 'rotate-90 rtl:-rotate-90')} />
                  <span dir="ltr" className="oc-ui-start-align min-w-0 flex-1 truncate typography-ui-label" title={row.path}>{row.label}</span>
                  {!row.expanded ? <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">{row.fileCount}</span> : null}
                </button>
              </li>
            );
          }
          const { file } = row;
          const { label: statusLabel, color: statusColor } = describeStatus(file.status);
          const isSelected = selectedPath === file.path;
          const isReviewed = reviewedPaths?.has(file.path) ?? false;
          return (
            <li key={row.key} className="relative">
              {renderGuides(row.depth)}
              <div className={cn('flex items-center rounded-md', isSelected && 'bg-interactive-selection')}>
                <button
                  type="button"
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-start touch-manipulation focus:outline-none active:bg-interactive-hover"
                  style={indentStyle}
                  aria-current={isSelected ? 'true' : undefined}
                  aria-description={row.viewerCommented ? viewerCommentLabel : undefined}
                  onClick={() => onSelect(file.path)}
                >
                  <span className="w-4 shrink-0 text-center typography-micro font-semibold uppercase" style={{ color: statusColor }} aria-label={statusLabel}>{file.status}</span>
                  <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
                  <span
                    dir="ltr"
                    className={cn(
                      'oc-ui-start-align min-w-0 flex-1 truncate typography-ui-label',
                      isReviewed && !isSelected ? 'text-muted-foreground' : 'text-foreground',
                    )}
                    title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                  >
                    {row.name}
                  </span>
                  {renderCommentIndicators(file.path, row.viewerCommented)}
                  {(file.insertions > 0 || file.deletions > 0) && <ChangeStats insertions={file.insertions} deletions={file.deletions} hideZero />}
                </button>
                {renderReviewedToggle(file.path, isReviewed)}
              </div>
            </li>
          );
        }) : files.map((file) => {
          const { label: statusLabel, color: statusColor } = describeStatus(file.status);
          const isSelected = selectedPath === file.path;
          const isReviewed = reviewedPaths?.has(file.path) ?? false;
          const viewerCommented = isViewerCommented(file);
          return <li key={file.path}>
            <div className={cn('flex items-center rounded-md', isSelected && 'bg-interactive-selection')}>
              <button
                type="button"
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-start touch-manipulation focus:outline-none active:bg-interactive-hover"
                aria-current={isSelected ? 'true' : undefined}
                aria-description={viewerCommented ? viewerCommentLabel : undefined}
                onClick={() => onSelect(file.path)}
              >
                <span className="w-4 shrink-0 text-center typography-micro font-semibold uppercase" style={{ color: statusColor }} aria-label={statusLabel}>{file.status}</span>
                <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
                <ChangedPathLabel
                  path={file.path}
                  from={file.previousPath}
                  nameFirst
                  className={cn('flex-1 typography-ui-label', isReviewed && !isSelected && 'text-muted-foreground')}
                />
                {renderCommentIndicators(file.path, viewerCommented)}
                {(file.insertions > 0 || file.deletions > 0) && <ChangeStats insertions={file.insertions} deletions={file.deletions} hideZero />}
              </button>
              {renderReviewedToggle(file.path, isReviewed)}
            </div>
          </li>;
        })}
      </ul>
    </ScrollableOverlay>
  );
};
