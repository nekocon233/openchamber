import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { TREE_INDENT_PX } from '@/components/views/git/changesTree';
import { buildDiffTreeRows } from '@/components/views/diffFileTree';
import { ChangeStats } from '@/components/views/git/ChangeRow';
import { ChangedPathLabel } from '@/components/views/git/ChangedPathLabel';
import { cn } from '@/lib/utils';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { useI18n } from '@/lib/i18n';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';

type ComparisonFileListItem = { path: string; status: string; insertions: number; deletions: number; previousPath?: string };

export const MobileComparisonFileList: React.FC<{
  files: ComparisonFileListItem[];
  viewMode: 'tree' | 'flat';
  collapsedDirectories: ReadonlySet<string>;
  onToggleDirectory: (path: string) => void;
  onSelect: (path: string) => void;
  selectedPath?: string | null;
  memoryKey?: string | null;
  memoryReady?: boolean;
}> = ({ files, viewMode, collapsedDirectories, onToggleDirectory, onSelect, selectedPath, memoryKey, memoryReady }) => {
  const { t } = useI18n();
  const rows = React.useMemo(
    () => (viewMode === 'tree' ? buildDiffTreeRows(files, collapsedDirectories) : []),
    [collapsedDirectories, files, viewMode],
  );
  const describeStatus = (status: string) => {
    const label = status === 'A' ? t('diffView.change.new')
      : status === 'D' ? t('diffView.change.deleted')
      : status === 'R' ? t('diffView.change.renamed')
      : status === 'C' ? t('diffView.change.copied') : t('diffView.change.modified');
    const color = status === 'A' ? 'var(--status-success)' : status === 'D' ? 'var(--status-error)'
      : status === 'R' || status === 'C' ? 'var(--status-info)' : 'var(--status-warning)';
    return { label, color };
  };
  const renderGuides = (depth: number) => Array.from({ length: depth }, (_, level) => (
    <span
      key={level}
      aria-hidden
      className="pointer-events-none absolute inset-y-0 w-px bg-edge"
      style={{ insetInlineStart: `${level * TREE_INDENT_PX + 18}px` }}
    />
  ));

  return (
    <ScrollableOverlay outerClassName="h-full" className="px-2 py-1" useScrollShadow disableHorizontal memoryKey={memoryKey} memoryReady={memoryReady}>
      <ul aria-label={t('gitView.changes.changedFilesAria')} className="flex flex-col">
        {viewMode === 'tree' ? rows.map((row) => {
          const indentStyle = row.depth > 0 ? { paddingInlineStart: `${row.depth * TREE_INDENT_PX + 12}px` } : undefined;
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
                  <span dir="ltr" className="min-w-0 flex-1 truncate typography-ui-label" title={row.path}>{row.label}</span>
                  {!row.expanded ? <span className="shrink-0 typography-meta tabular-nums text-muted-foreground">{row.fileCount}</span> : null}
                </button>
              </li>
            );
          }
          const { file } = row;
          const { label: statusLabel, color: statusColor } = describeStatus(file.status);
          return (
            <li key={row.key} className="relative">
              {renderGuides(row.depth)}
              <button
                type="button"
                className={cn('flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start touch-manipulation focus:outline-none active:bg-interactive-hover',
                  selectedPath === file.path && 'bg-interactive-selection')}
                style={indentStyle}
                aria-current={selectedPath === file.path ? 'true' : undefined}
                onClick={() => onSelect(file.path)}
              >
                <span className="w-4 shrink-0 text-center typography-micro font-semibold uppercase" style={{ color: statusColor }} aria-label={statusLabel}>{file.status}</span>
                <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
                <span dir="ltr" className="min-w-0 flex-1 truncate typography-ui-label text-foreground" title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>{row.name}</span>
                {(file.insertions > 0 || file.deletions > 0) && <ChangeStats insertions={file.insertions} deletions={file.deletions} hideZero />}
              </button>
            </li>
          );
        }) : files.map((file) => {
          const { label: statusLabel, color: statusColor } = describeStatus(file.status);
          return <li key={file.path}>
            <button
              type="button"
              className={cn('flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start touch-manipulation focus:outline-none active:bg-interactive-hover',
                selectedPath === file.path && 'bg-interactive-selection')}
              aria-current={selectedPath === file.path ? 'true' : undefined}
              onClick={() => onSelect(file.path)}
            >
              <span className="w-4 shrink-0 text-center typography-micro font-semibold uppercase" style={{ color: statusColor }} aria-label={statusLabel}>{file.status}</span>
              <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
              <ChangedPathLabel path={file.path} from={file.previousPath} nameFirst className="flex-1 typography-ui-label" />
              {(file.insertions > 0 || file.deletions > 0) && <ChangeStats insertions={file.insertions} deletions={file.deletions} hideZero />}
            </button>
          </li>;
        })}
      </ul>
    </ScrollableOverlay>
  );
};
