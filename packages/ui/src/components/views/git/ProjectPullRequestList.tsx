import { useProjectPullDirectories } from '@/hooks/useProjectPullDirectories';
import { useProjectReferenceBack, useProjectReferenceSelection } from '@/hooks/useProjectReferenceSelection';
import { useWorkspaceViewOwner } from '@/hooks/useWorkspaceViewOwner';
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { referencePickerItemKey, type ReferencePickerItem } from '@/components/references/referencePickerItems';
import { invalidateRepositoryPullStatuses, useRepositoryReadContext } from '@/components/references/referenceSources';
import { useReferenceBrowser } from '@/components/references/useReferenceBrowser';
import { SourceBoardAcrossNote } from '@/components/sourceBoard/SourceBoardAcrossNote';
import { SourceBoardPullLinks } from '@/components/sourceBoard/SourceBoardActions';
import { useOpenSourceBoardPull } from '@/components/sourceBoard/useOpenSourceBoardPull';
import { useBoardRevalidation } from '@/components/sourceBoard/useBoardRevalidation';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import type { RepositoryChangeRequestReference, SourceControlReadContext } from '@/lib/api/types';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { useWidthMorph } from '@/lib/motion/useSizeMorph';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { useChangeRequestDiffServing } from '@/lib/source-control/providers/registry';
import { formatChangeRequestLabel } from '@/lib/source-control/providers/terminology';
import { cn, formatDirectoryName } from '@/lib/utils';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { pullRequestNavigationKey, usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { PullRequestDetail } from './PullRequestDetail';
import { ProjectReferenceBackButton, ProjectReferenceList } from './ProjectReferenceList';
import { workspaceRepositoryIdentity, workspaceViewKey } from '@/stores/useWorkspaceViewStateStore';
import { SourceBoardLinkFeedback } from '@/components/sourceBoard/SourceBoardLinkFeedback';
import { Textarea } from '@/components/ui/textarea';
import { useDiffFileFilter } from '../useDiffFileFilter';
import { ProjectPullFileStats } from './ProjectPullFileStats';
import { invalidateProjectPullFileStats } from './useProjectPullFileStats';

const NO_FILES: Array<{ path: string }> = [];
const NO_CONTEXTS: readonly SourceControlReadContext[] = [];

const AcrossProjectPullFileStats: React.FC<{ context: SourceControlReadContext; pull: RepositoryChangeRequestReference }> = ({ context, pull }) => {
  const { excludedTypes } = useDiffFileFilter(getRuntimeKey(), context.directory, NO_FILES);
  return <ProjectPullFileStats context={context} pull={pull} excludedTypes={excludedTypes} />;
};

/** Retains the project PR list while the panel shows a detail or comparison. */
export const ProjectPullRequestList: React.FC<{ directory: string; workspaceDirectory: string; active: boolean }> = ({ directory, workspaceDirectory, active }) => {
  const { t } = useI18n();
  const { runtime, sourceControl } = useRuntimeAPIs();
  const { isMobile } = useDeviceInfo();
  const context = useRepositoryReadContext(directory);
  const diffServing = useChangeRequestDiffServing(context && context !== 'missing' ? context.provider : undefined);
  const openPull = useOpenSourceBoardPull();
  const diffContext = context && context !== 'missing' && diffServing !== 'not-served' ? context : null;
  const owner = useWorkspaceViewOwner(workspaceDirectory);
  const [savedScope, setScope] = useWorkspaceViewState('pullRequest', owner.project, 'projectScope');
  const canSearchProjects = !runtime.isVSCode && Boolean(sourceControl.referencesAcross)
    && (!context || context === 'missing' || context.provider === 'github');
  const scope = canSearchProjects ? savedScope : 'current';
  const directories = useProjectPullDirectories(directory, scope === 'all', active);
  const projects = useProjectsStore(state => state.projects);
  const worktrees = useSessionUIStore(state => state.availableWorktreesByProject);
  const groupForItem = React.useMemo(() => {
    if (!directories?.length) return undefined;
    const groups = new Map(directories.map(checkout => {
      const project = resolveProjectForSessionDirectory(projects, worktrees, checkout);
      const label = project?.label?.trim() || formatDirectoryName(project?.path ?? checkout);
      return [checkout, { key: project?.id ?? checkout, label }];
    }));
    return (item: ReferencePickerItem) => {
      const checkout = item.source === 'repository' ? item.directory ?? directory : directory;
      return groups.get(checkout) ?? { key: checkout, label: formatDirectoryName(checkout) };
    };
  }, [directories, directory, projects, worktrees]);
  const stateOwner = context && context !== 'missing' ? workspaceViewKey(owner.runtime, workspaceDirectory, workspaceRepositoryIdentity(context))
    : scope === 'all' ? workspaceViewKey(owner.runtime, workspaceDirectory, 'all-projects') : null;
  const browser = useReferenceBrowser({
    source: 'repository', directory, directories, groupForItem, isMobile, mode: 'project-pulls', active, onScreen: active,
    projectState: { owner: stateOwner, preferences: owner.project },
  });
  const scopeTriggerRef = React.useRef<HTMLButtonElement>(null);
  useWidthMorph(scopeTriggerRef);
  const scopeValueId = React.useId();
  const { restoreUrl, restored, orphan } = useProjectReferenceSelection(browser, {
    directory, context: context === 'missing' ? null : context, stateOwner, runtime: owner.runtime, active,
  });
  const [refreshingFromHost, setRefreshingFromHost] = React.useState(false);
  const fileFilter = useDiffFileFilter(getRuntimeKey(), directory, NO_FILES);
  const refreshPending = React.useRef(false);
  const contextsByDirectory = React.useMemo(() => new Map(browser.acrossContexts.map(({ directory, context }) => [directory, context])), [browser.acrossContexts]);
  const refreshContexts = browser.across ? [...contextsByDirectory.values()] : context && context !== 'missing' ? [context] : NO_CONTEXTS;
  const refreshFromHost = async () => {
    if (refreshContexts.length === 0 || refreshPending.current) return;
    const runtime = getRuntimeKey();
    const isCurrent = captureRuntimeInstance();
    refreshPending.current = true;
    setRefreshingFromHost(true);
    try {
      const accounts = new Map(refreshContexts.map(context => [JSON.stringify([context.instance, context.accountId]), context]));
      const results = await Promise.allSettled([...accounts.values()].map(context => sourceControl.refreshProviderReads(context)));
      const failed = results.find(result => result.status === 'rejected');
      if (isCurrent()) {
        if (!browser.across && failed) throw failed.reason;
        for (const context of refreshContexts) {
          invalidateRepositoryPullStatuses(context, runtime);
          invalidateProjectPullFileStats(context);
        }
        await browser.list.retry();
        if (failed) throw failed.reason;
      }
    } catch (error) {
      if (isCurrent()) toast.error(t('references.projectPulls.refreshFailed'), error instanceof Error ? { description: error.message } : undefined);
    } finally {
      refreshPending.current = false;
      setRefreshingFromHost(false);
    }
  };
  const returning = usePullRequestSelectionStore(state => state.returnRequests.get(pullRequestNavigationKey(getRuntimeKey(), workspaceDirectory)));
  const { closeMobilePreview, openItem } = browser;
  React.useEffect(() => {
    if (!active || returning?.tab !== 'project') return;
    if (returning.showList) closeMobilePreview();
    else if (!context || context === 'missing') return;
    else if (hasSameSourceControlReadContext(returning.context, context)) openItem({ source: 'repository', reference: returning.reference });
    usePullRequestSelectionStore.getState().settleReturnRequest(returning);
  }, [active, closeMobilePreview, context, openItem, returning]);
  const preview = browser.previewItem;
  const selectedPull = !restoreUrl && preview?.source === 'repository' && preview.reference.kind === 'pull' ? preview.reference : null;
  const showingDetail = selectedPull !== null;
  const showingList = active && !showingDetail && !restoreUrl;
  useBoardRevalidation(active);

  const detailRequest = (pull: RepositoryChangeRequestReference, sourceDirectory: string) => ({
    workspaceDirectory, sourceDirectory, url: pull.url, scope: 'repository' as const, failureBehavior: 'manual' as const,
  });
  const openDetails = (pull: RepositoryChangeRequestReference, itemDirectory?: string) => {
    if (itemDirectory) usePullRequestSelectionStore.getState().requestOpen(detailRequest(pull, itemDirectory));
    else openItem({ source: 'repository', reference: pull });
  };
  const openRow = (item: ReferencePickerItem) => {
    if (item.source !== 'repository' || item.reference.kind !== 'pull') return;
    const pull = item.reference;
    if (item.directory) {
      const source = contextsByDirectory.get(item.directory);
      if (!source) return;
      const projectFor = (directory: string | undefined) => resolveProjectForSessionDirectory(
        useProjectsStore.getState().projects, useSessionUIStore.getState().availableWorktreesByProject, directory ?? null,
      );
      const project = projectFor(item.directory) ?? { id: '', path: item.directory };
      openPull('diff', {
        pull, context: source, repository: item.directory,
        project, projectOwnsDirectory: candidate => projectFor(candidate)?.path === project.path,
        currentDirectory: workspaceDirectory,
        returnTo: { workspaceDirectory, tab: 'linked', request: { ...detailRequest(pull, item.directory), runtimeKey: owner.runtime }, showList: true },
      });
    } else if (diffContext) {
      openPull('diff', {
        pull, context: diffContext, repository: directory,
        project: { id: '', path: workspaceDirectory },
        projectOwnsDirectory: path => path === workspaceDirectory,
        currentDirectory: workspaceDirectory,
        returnTo: { workspaceDirectory, tab: 'project', showList: true },
      });
    } else {
      browser.showItem(referencePickerItemKey(item));
    }
  };
  const goBack = useProjectReferenceBack(browser, showingList);

  return (
    <div hidden={!active} className={active ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {restoreUrl ? <>
        <ProjectReferenceBackButton onBack={goBack} />
        <SourceBoardLinkFeedback url={restoreUrl} state={restored.error ? 'error' : restored.unavailable === 'disconnected' ? 'disconnected'
          : restored.unavailable === 'no-repo' ? 'noRepository' : restored.status === 'ready' && !restored.refreshing ? 'notFound' : 'loading'}
          error={restored.error} onRetry={() => void restored.retry()} />
        {orphan && restored.status === 'ready' ? <div className="shrink-0 px-4 pb-4"><Textarea value={orphan.value} readOnly rows={4} aria-label={t('sourceBoard.reply.label')} /></div> : null}
      </> : null}
      {showingDetail ? (
        <>
          <ProjectReferenceBackButton onBack={goBack} />
          {active && selectedPull && context && context !== 'missing' ? (
            <PullRequestDetail
              key={`${selectedPull.sourceRepo.owner}/${selectedPull.sourceRepo.repo}#${selectedPull.number}`}
              reference={selectedPull}
              context={context}
              githubDetail={browser.repositoryDetail}
              now={browser.now}
              onChanged={browser.list.retry}
              onSubmitted={goBack}
              refreshDetail={browser.refreshRepositoryDetail}
              pullLinks={<SourceBoardPullLinks pull={selectedPull} repository={directory} project={{ id: '', path: workspaceDirectory }} context={context} projectOwnsDirectory={(directory) => directory === workspaceDirectory} currentDirectory={workspaceDirectory}
                returnTo={{ workspaceDirectory, tab: 'project' }} />}
            />
          ) : null}
        </>
      ) : null}
      <ProjectReferenceList
        browser={browser}
        stateOwner={stateOwner}
        showingList={showingList}
        label={t('gitView.pullRequest.tab.project')}
        refreshLabel={t('gitView.pr.actions.refresh')}
        refreshEnabled={refreshContexts.length > 0}
        refreshing={refreshingFromHost}
        onRefresh={() => void refreshFromHost()}
        onOpenItem={openRow}
        headerAction={canSearchProjects ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              ref={scopeTriggerRef}
              className={cn(dropdownTriggerVariants({ size: isMobile ? 'touch' : 'default' }), 'min-w-0 max-w-44')}
              aria-label={t('references.projectPulls.scope.label')}
              aria-describedby={scopeValueId}
            >
              <span id={scopeValueId} className="truncate">
                {t(scope === 'all' ? 'references.projectPulls.scope.all' : 'references.projectPulls.scope.current')}
              </span>
              <Icon name="arrow-down-s" className="size-4 opacity-50" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={scope} onValueChange={value => {
                if ((value !== 'current' && value !== 'all') || value === scope) return;
                browser.setLoadedCount(0);
                setScope(value);
              }}>
                <DropdownMenuRadioItem value="current" closeOnClick>{t('references.projectPulls.scope.current')}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="all" closeOnClick>{t('references.projectPulls.scope.all')}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        notice={browser.across ? <SourceBoardAcrossNote leftOut={browser.leftOut} root={workspaceDirectory} askedProvider={browser.acrossProvider} /> : null}
        renderPullFileStats={(pull, itemDirectory) => {
          const source = itemDirectory ? contextsByDirectory.get(itemDirectory) : context;
          if (!source || source === 'missing') return null;
          return itemDirectory ? <AcrossProjectPullFileStats context={source} pull={pull} />
            : <ProjectPullFileStats context={source} pull={pull} excludedTypes={fileFilter.excludedTypes} />;
        }}
        renderPullAction={browser.across || diffContext ? (pull, rememberScroll, itemDirectory) => {
          const label = t('references.projectPulls.viewDetails', { reference: formatChangeRequestLabel(browser.descriptor, pull.number) });
          return (
            <Button type="button" size="icon" variant="ghost" className={isMobile ? 'size-9' : 'size-6'}
              title={label} aria-label={label} onClick={(event) => {
                event.stopPropagation();
                rememberScroll();
                openDetails(pull, itemDirectory);
              }}>
              <Icon name="file-text" className="size-3.5" />
            </Button>
          );
        } : undefined}
      />
    </div>
  );
};
