import React from 'react';

import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { Button } from '@/components/ui/button';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { MatchHighlight } from '@/components/ui/MatchHighlight';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { Spinner } from '@/components/ui/spinner';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useWorkspaceSearchGroup, useWorkspaceSearchSelection, type WorkspaceSearchState } from '@/hooks/useWorkspaceSearch';
import { useDirectoryShowHidden } from '@/lib/directoryShowHidden';
import { useFilesViewShowGitignored } from '@/lib/filesViewShowGitignored';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { matchSegments } from '@/lib/search/matchSegments';
import { cn } from '@/lib/utils';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

import {
  getOpenWorkspaceFiles,
  getNestedSearchWorktrees,
  WORKSPACE_SEARCH_KINDS,
  type WorkspaceSearchKind,
  type WorkspaceSearchResult,
  type WorkspaceSearchScope,
} from './workspaceSearch';

const LABELS = {
  all: 'filesView.workspaceSearch.all',
  files: 'contextPanel.mode.files',
  symbols: 'filesView.workspaceSearch.symbols',
  text: 'filesView.workspaceSearch.text',
} as const;
const NO_PATHS: readonly string[] = [];

type Props = {
  directory: string;
  panelDirectory: string;
  mobile?: boolean;
  focusInput: boolean;
  onDismiss: () => void;
  onOpenResult: (result: WorkspaceSearchResult) => void;
};

function SearchResultRow({ result, onSelect }: { result: WorkspaceSearchResult; onSelect: () => void }) {
  const location = result.line ? ':' + result.line + (result.column && result.kind === 'files' ? ':' + result.column : '') : '';
  const name = result.kind === 'symbols' ? result.name : result.relativePath.split('/').at(-1);
  const pathLabel = result.relativePath + location;
  return (
    <CommandItem
      value={JSON.stringify([result.kind, result.path, result.line, result.column])}
      onSelect={onSelect}
      title={pathLabel}
      className="min-h-9 gap-2 [@media(pointer:coarse)]:min-h-11"
    >
      <FileTypeIcon filePath={result.path} className="size-4" />
      <span className="min-w-0 flex-1">
        <span dir="auto" className="oc-ui-start-align block truncate">{name}</span>
        <span dir="ltr" className="oc-ui-start-align block truncate typography-micro text-muted-foreground">{pathLabel}</span>
        {result.kind === 'text' ? (
          <span dir="ltr" className="oc-ui-start-align block truncate font-mono typography-micro text-muted-foreground">
            {result.cutStart ? '…' : null}
            <MatchHighlight segments={matchSegments(result.text, result.ranges)} />
          </span>
        ) : null}
      </span>
    </CommandItem>
  );
}

function SearchGroup({ state, label, select }: {
  state: WorkspaceSearchState;
  label: string;
  select: (result: WorkspaceSearchResult) => void;
}) {
  const { t } = useI18n();
  let note: string | null = null;
  if (state.status === 'failed') note = t('filesView.workspaceSearch.failed');
  if (state.status === 'unavailable') note = t('filesView.workspaceSearch.unavailable');
  if (state.status === 'results' && state.stopped) {
    note = t(state.stopped === 'deadline' ? 'sidebarFilesTree.contentSearch.deadline' : 'filesView.workspaceSearch.limited');
  }
  if (!note && (state.status !== 'results' || state.results.length === 0)) return null;

  return (
    <CommandGroup heading={label}>
      {state.status === 'results' ? state.results.map((result) => (
        <SearchResultRow key={JSON.stringify([result.path, result.line, result.column])} result={result} onSelect={() => select(result)} />
      )) : null}
      {note ? <div role="status" className="px-2 py-1 typography-meta text-muted-foreground">{note}</div> : null}
    </CommandGroup>
  );
}

export function WorkspaceSearchDialog({ directory, panelDirectory, mobile, focusInput, onDismiss, onOpenResult }: Props) {
  const { t } = useI18n();
  const { files } = useRuntimeAPIs();
  const includeHidden = useDirectoryShowHidden();
  const showGitignored = useFilesViewShowGitignored();
  const worktrees = useSessionUIStore((state) => state.availableWorktrees);
  const scope = React.useMemo<WorkspaceSearchScope>(() => ({
    directory,
    files,
    includeHidden,
    respectGitignore: !showGitignored,
    nestedWorktrees: getNestedSearchWorktrees(directory, worktrees.map((worktree) => worktree.path)),
  }), [directory, files, includeHidden, showGitignored, worktrees]);
  const tabs = useUIStore((state) => state.contextPanelByDirectory[panelDirectory]?.tabs);
  const openPaths = useFilesViewTabsStore((state) => state.byRoot[directory]?.openPaths ?? NO_PATHS);
  const currentPath = useFilesViewTabsStore((state) => state.byRoot[directory]?.selectedPath);
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<WorkspaceSearchKind | 'all'>('all');
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const trimmed = query.trim();
  const queryFor = (kind: WorkspaceSearchKind) => filter === 'all' || filter === kind ? trimmed : '';
  const groups = {
    files: useWorkspaceSearchGroup('files', scope, queryFor('files')),
    symbols: useWorkspaceSearchGroup('symbols', scope, queryFor('symbols')),
    text: useWorkspaceSearchGroup('text', scope, queryFor('text')),
  };
  const openFiles = React.useMemo(() => getOpenWorkspaceFiles(scope, [
    ...(currentPath ? [currentPath] : []),
    ...(tabs ?? []).filter((tab) => tab.mode === 'file' && tab.targetPath)
      .sort((a, b) => b.touchedAt - a.touchedAt)
      .flatMap((tab) => tab.targetPath ? [tab.targetPath] : []),
    ...openPaths,
  ]), [currentPath, openPaths, scope, tabs]);
  const visibleKinds = filter === 'all' ? WORKSPACE_SEARCH_KINDS : [filter];
  const searching = visibleKinds.some((kind) => groups[kind].status === 'loading');
  const empty = visibleKinds.every((kind) => {
    const state = groups[kind];
    return state.status === 'results' && state.results.length === 0 && !state.stopped;
  });
  const showOpenFiles = !trimmed && (filter === 'all' || filter === 'files');

  const select = useWorkspaceSearchSelection(files, scope, query, filter, onOpenResult);

  const title = t('filesView.workspaceSearch.title');
  const placeholder = t('filesView.workspaceSearch.placeholder');
  const content = (
    <Command label={placeholder} shouldFilter={false} loop className={cn('min-h-0 rounded-none bg-transparent', mobile && '[&_[cmdk-input-wrapper]]:h-10')}>
      <CommandInput
        ref={inputRef}
        autoFocus={mobile && focusInput}
        value={query}
        onValueChange={setQuery}
        placeholder={placeholder}
        className="[@media(pointer:coarse)]:h-9"
      />
      <div role="group" aria-label={title} className="flex shrink-0 items-center gap-1 overflow-x-auto px-2 py-1.5">
        {(['all', ...WORKSPACE_SEARCH_KINDS] as const).map((kind) => (
          <Button
            key={kind}
            variant="chip"
            size={mobile ? 'lg' : 'sm'}
            aria-pressed={filter === kind}
            onKeyDown={(event) => { if (event.key === 'Enter') event.stopPropagation(); }}
            onClick={() => {
              setFilter(kind);
              if (!mobile) inputRef.current?.focus({ preventScroll: true });
            }}
          >
            {t(LABELS[kind])}
          </Button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        <CommandList label={title} aria-busy={searching}>
          {showOpenFiles && openFiles.length > 0 ? (
            <SearchGroup state={{ status: 'results', results: openFiles, stopped: null }} label={t('commandPalette.group.openFiles')} select={select} />
          ) : null}
          {visibleKinds.map((kind) => (
            <SearchGroup key={kind} state={groups[kind]} label={t(LABELS[kind])} select={select} />
          ))}
          {empty ? (
            <div role="status" className="px-3 py-4 typography-meta text-muted-foreground">{t('commandPalette.empty.noResults')}</div>
          ) : null}
        </CommandList>
      </div>
      <div role="status" className={cn('flex h-7 shrink-0 items-center gap-2 px-3 typography-micro text-muted-foreground', !trimmed && 'invisible')}>
        {searching ? <><Spinner className="size-3" />{t('sidebarFilesTree.state.searching')}</> : null}
      </div>
    </Command>
  );

  if (mobile) {
    return (
      <MobileOverlayPanel open title={title} onClose={onDismiss} scrollContent={false}>
        <div className="h-[min(24rem,50dvh)] min-h-0">{content}</div>
      </MobileOverlayPanel>
    );
  }

  return (
    <Dialog open onOpenChange={(open, details) => {
      if (open) return;
      if (details.reason === 'escape-key' && details.event instanceof KeyboardEvent && isIMECompositionEvent(details.event)) {
        details.cancel();
        return;
      }
      onDismiss();
    }}>
      <DialogContent
        className="h-[min(28rem,64dvh)] max-w-[min(36rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0"
        layerClassName="items-start pt-[12vh]"
        initialFocus={inputRef}
        finalFocus={false}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {content}
      </DialogContent>
    </Dialog>
  );
}
