import { useProjectReferenceScope } from '@/hooks/useProjectReferenceScope';
import { useProjectReferenceBack, useProjectReferenceSelection } from '@/hooks/useProjectReferenceSelection';
import { useWorkspaceViewOwner } from '@/hooks/useWorkspaceViewOwner';
import * as React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { DiffViewIcon } from '@/components/icons/DiffIcon';
import { type ReferencePickerItem } from '@/components/references/referencePickerItems';
import { invalidateRepositoryPullStatuses, useRepositoryReadContext } from '@/components/references/referenceSources';
import { useReferenceBrowser } from '@/components/references/useReferenceBrowser';
import { SourceBoardAcrossNote } from '@/components/sourceBoard/SourceBoardAcrossNote';
import { SourceBoardPullLinks } from '@/components/sourceBoard/SourceBoardActions';
import { useOpenSourceBoardPull } from '@/components/sourceBoard/useOpenSourceBoardPull';
import { useBoardRevalidation } from '@/components/sourceBoard/useBoardRevalidation';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { RepositoryChangeRequestReference, SourceControlReadContext } from '@/lib/api/types';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { isHostedMobileWeb } from '@/lib/runtimeSurface';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { useChangeRequestDiffServing } from '@/lib/source-control/providers/registry';
import { formatChangeRequestLabel } from '@/lib/source-control/providers/terminology';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { pullRequestNavigationKey, usePullRequestSelectionStore, type PullRequestReviewTab } from '@/stores/usePullRequestSelectionStore';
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
export const ProjectPullRequestList: React.FC<{ directory: string; workspaceDirectory: string; scopeDirectory: string; active: boolean }> = ({ directory, workspaceDirectory, scopeDirectory, active }) => {
  const { t } = useI18n();
  const { runtime, sourceControl } = useRuntimeAPIs();
  const { isMobile, screenWidth } = useDeviceInfo();
  const mobile = useMobileAppActions();
  const context = useRepositoryReadContext(directory);
  const openPull = useOpenSourceBoardPull();
  const owner = useWorkspaceViewOwner(scopeDirectory);
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);
  const acrossProjects = showAllProjects && !runtime.isVSCode && Boolean(sourceControl.referencesAcross);
  const { directories, groupForItem, ready: scopeReady } = useProjectReferenceScope(directory, acrossProjects, active);
  const stateOwner = acrossProjects
    ? workspaceViewKey(owner.runtime, scopeDirectory, 'all-projects')
    : context && context !== 'missing' ? workspaceViewKey(owner.runtime, workspaceDirectory, workspaceRepositoryIdentity(context)) : null;
  const browser = useReferenceBrowser({
    source: 'repository', directory, directories, groupForItem, isMobile, mode: 'project-pulls', active, onScreen: active,
    projectState: { owner: stateOwner, preferences: owner.project },
  });
  const activeProvider = browser.across
    ? browser.acrossProvider
    : context && context !== 'missing' ? context.provider : undefined;
  const diffServing = useChangeRequestDiffServing(activeProvider);
  const diffServed = diffServing !== 'not-served';
  const diffContext = !browser.across && context && context !== 'missing' && diffServed ? context : null;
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
    if (returning.showList) {
      closeMobilePreview();
      usePullRequestSelectionStore.getState().settleReturnRequest(returning);
      return;
    }
    if (browser.across) {
      const matched = browser.acrossContexts.find(({ context: candidate }) => hasSameSourceControlReadContext(returning.context, candidate));
      if (matched) openItem({ source: 'repository', reference: returning.reference, directory: matched.directory });
      else if (!scopeReady || !browser.acrossReady) return;
      usePullRequestSelectionStore.getState().settleReturnRequest(returning);
      return;
    }
    if (!context || context === 'missing') return;
    if (hasSameSourceControlReadContext(returning.context, context)) openItem({ source: 'repository', reference: returning.reference });
    usePullRequestSelectionStore.getState().settleReturnRequest(returning);
  }, [active, browser.across, browser.acrossContexts, browser.acrossReady, closeMobilePreview, context, openItem, returning, scopeReady]);
  const preview = browser.previewItem;
  const selectedPull = !restoreUrl && preview?.source === 'repository' && preview.reference.kind === 'pull' ? preview.reference : null;
  const selectedDirectory = preview?.source === 'repository' ? preview.directory : undefined;
  const detailDirectory = selectedDirectory ?? directory;
  const detailContext = selectedDirectory
    ? contextsByDirectory.get(selectedDirectory) ?? null
    : context && context !== 'missing' ? context : null;
  const showingDetail = selectedPull !== null;
  const showingList = active && !showingDetail && !restoreUrl;
  useBoardRevalidation(active);

  const projectFor = (candidate: string | undefined) => resolveProjectForSessionDirectory(
    useProjectsStore.getState().projects, useSessionUIStore.getState().availableWorktreesByProject, candidate ?? null,
  );
  const projectScopeFor = (sourceDirectory: string) => {
    const project = projectFor(sourceDirectory) ?? { id: '', path: sourceDirectory };
    return {
      project,
      projectOwnsDirectory: (candidate: string | undefined) => Boolean(
        candidate && (project.id ? projectFor(candidate)?.id === project.id : candidate === project.path),
      ),
    };
  };
  const detailRequest = (pull: RepositoryChangeRequestReference, sourceDirectory: string) => ({
    workspaceDirectory, sourceDirectory, url: pull.url, scope: 'repository' as const, failureBehavior: 'manual' as const,
  });
  const openDetails = (pull: RepositoryChangeRequestReference, itemDirectory?: string) => {
    if (itemDirectory && usePullRequestSelectionStore.getState().requestOpen(detailRequest(pull, itemDirectory))) return;
    openItem(itemDirectory ? { source: 'repository', reference: pull, directory: itemDirectory } : { source: 'repository', reference: pull });
  };
  const openChanges = (pull: RepositoryChangeRequestReference, itemDirectory?: string, initialTab?: PullRequestReviewTab) => {
    if (itemDirectory) {
      const source = diffServed ? contextsByDirectory.get(itemDirectory) ?? null : null;
      if (!source) return false;
      const { project, projectOwnsDirectory } = projectScopeFor(itemDirectory);
      const returnTo = source.provider === 'github'
        ? { workspaceDirectory, tab: 'linked' as const, request: { ...detailRequest(pull, itemDirectory), runtimeKey: owner.runtime }, showList: true as const }
        : { workspaceDirectory, tab: 'project' as const, showList: true as const };
      openPull('diff', {
        pull, context: source, repository: itemDirectory,
        project, projectOwnsDirectory,
        currentDirectory: workspaceDirectory,
        returnTo,
        initialTab,
      });
      return true;
    }
    if (!diffContext) return false;
    openPull('diff', {
      pull, context: diffContext, repository: directory,
      project: { id: '', path: workspaceDirectory },
      projectOwnsDirectory: path => path === workspaceDirectory,
      currentDirectory: workspaceDirectory,
      returnTo: { workspaceDirectory, tab: 'project', showList: true },
      initialTab,
    });
    return true;
  };
  const openRow = (item: ReferencePickerItem) => {
    if (item.source !== 'repository' || item.reference.kind !== 'pull') return;
    const pull = item.reference;
    const source = item.directory ? contextsByDirectory.get(item.directory) ?? null : diffContext;
    const opensMobileReview = Boolean(mobile && isHostedMobileWeb());
    const opensDesktopReview = !mobile && !runtime.isVSCode && !isMobile && screenWidth > 768
      && useUIStore.getState().workspaceLayout === 'editor';
    if ((opensMobileReview || opensDesktopReview) && diffServed && source?.provider === 'github' && !source.linked
      && openChanges(pull, item.directory, opensMobileReview ? 'overview' : undefined)) return;
    openDetails(pull, item.directory);
  };
  const goBack = useProjectReferenceBack(browser, showingList);
  const detailScope = selectedDirectory
    ? projectScopeFor(selectedDirectory)
    : { project: { id: '', path: workspaceDirectory }, projectOwnsDirectory: (candidate: string | undefined) => candidate === workspaceDirectory };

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
          {active && selectedPull && detailContext ? (
            <PullRequestDetail
              key={`${detailDirectory}:${selectedPull.sourceRepo.owner}/${selectedPull.sourceRepo.repo}#${selectedPull.number}`}
              reference={selectedPull}
              context={detailContext}
              githubDetail={browser.repositoryDetail}
              now={browser.now}
              onChanged={browser.list.retry}
              onSubmitted={goBack}
              refreshDetail={browser.refreshRepositoryDetail}
              pullLinks={<SourceBoardPullLinks pull={selectedPull} repository={detailDirectory} project={detailScope.project} context={detailContext} projectOwnsDirectory={detailScope.projectOwnsDirectory} currentDirectory={workspaceDirectory}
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
        notice={browser.across ? <SourceBoardAcrossNote leftOut={browser.leftOut} root={scopeDirectory} askedProvider={browser.acrossProvider} /> : null}
        renderPullFileStats={(pull, itemDirectory) => {
          const source = itemDirectory ? contextsByDirectory.get(itemDirectory) : context;
          if (!source || source === 'missing') return null;
          return itemDirectory ? <AcrossProjectPullFileStats context={source} pull={pull} />
            : <ProjectPullFileStats context={source} pull={pull} excludedTypes={fileFilter.excludedTypes} />;
        }}
        renderPullAction={diffServed && (browser.across || diffContext) ? (pull, rememberScroll, itemDirectory) => {
          const source = itemDirectory ? contextsByDirectory.get(itemDirectory) ?? null : diffContext;
          if (!source) return null;
          const label = t('references.projectPulls.viewChanges', { reference: formatChangeRequestLabel(browser.descriptor, pull.number) });
          return (
            <Button type="button" size="icon" variant="ghost" className={isMobile ? 'size-9' : 'size-6'}
              title={label} aria-label={label} onClick={(event) => {
                event.stopPropagation();
                rememberScroll();
                openChanges(pull, itemDirectory);
              }}>
              <DiffViewIcon className="size-3.5" />
            </Button>
          );
        } : undefined}
      />
    </div>
  );
};
