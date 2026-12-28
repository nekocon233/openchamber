import React from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/components/icon/Icon';
import type { AcrossExclusion } from '@/components/references/acrossRepositories';
import { SourceBoardAcrossNote } from '@/components/sourceBoard/SourceBoardAcrossNote';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { repositoryLabel } from '@/lib/nestedRepositories';
import { selectNestedRepos } from '@/stores/nestedRepoDiscovery';
import { WorkspacePanelBackButton } from '@/components/layout/WorkspacePanelChrome';
import { WorkspaceProjectGroups } from '@/components/layout/WorkspaceProjectGroups';
import { SourceBoardLinkFeedback, type BoardLinkFeedbackState } from '@/components/sourceBoard/SourceBoardLinkFeedback';
import { useLinkRepository } from '@/hooks/useLinkRepository';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { useCiProjectResult, type CiProjectResult } from '@/hooks/useProjectCiListReads';
import { usePanelProjects, type PanelProject } from '@/hooks/usePanelProjects';
import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useGitStore, useIsGitRepo } from '@/stores/useGitStore';
import { useShallow } from 'zustand/react/shallow';
import { useRepositoryHost } from '@/components/references/referenceSources';
import { NestedRepoResolutionStates } from './git/NestedRepoResolutionStates';
import { NestedRepoPicker } from './git/NestedRepoPicker';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { sourceControlReadContextParts } from '@/lib/source-control/identity';
import { useSourceControlProviders } from '@/lib/source-control/providers/registry';
import { repositoryLinkFromRemotes } from '@/lib/source-control/repositoryUrl';
import type { GitHubActionsRunLink } from '@/lib/source-control/githubActionsRunLink';
import { useI18n } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { normalizePath } from '@/lib/pathNormalization';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { ProjectCiList, type GroupedCiList } from './git/ProjectCiList';
import { CiRunsControls } from './git/CiRunsControls';
import { CiRunDetail } from './git/CiRunDetail';
import { pullRequestNavigationKey, usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { getSourceControlAuthKey, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { useUIStore } from '@/stores/useUIStore';
import { workspaceRepositoryIdentity, workspaceViewKey } from '@/stores/useWorkspaceViewStateStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

type CiRunsViewProps = { directory: string; visible?: boolean };

/** Standalone GitHub Actions CI workflow runs surface for desktop and mobile workspaces. */
export const CiRunsView: React.FC<CiRunsViewProps & { workspaceDirectory?: string }> = ({ directory, workspaceDirectory = directory, visible = true }) => {
  const { runtime } = useRuntimeAPIs();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);
  const request = usePullRequestSelectionStore(state => state.ciOpenRequests.get(
    pullRequestNavigationKey(getRuntimeKey(), normalizePath(directory) ?? directory),
  ));
  const link = runtime.isVSCode ? null : request?.link;
  return (
    <>
      <React.Activity mode={link ? 'hidden' : 'visible'}>
        {showAllProjects && !runtime.isVSCode
          ? <WorkspaceCiRuns directory={directory} workspaceDirectory={workspaceDirectory} visible={visible && !link} />
          : <RepositoryCiRuns directory={directory} visible={visible && !link} />}
      </React.Activity>
      {request && link ? (
        <React.Activity mode={visible ? 'visible' : 'hidden'}>
          <LinkedCiRun sourceDirectory={request.sourceDirectory} workspaceDirectory={workspaceDirectory} runId={request.runId} link={link}
            active={visible} onBack={() => usePullRequestSelectionStore.getState().settleCiRunRequest(request)} />
        </React.Activity>
      ) : null}
    </>
  );
};

function LinkedCiRun({ sourceDirectory, workspaceDirectory, runId, link, active, onBack }: {
  sourceDirectory: string;
  workspaceDirectory: string;
  runId: string;
  link: GitHubActionsRunLink;
  active: boolean;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const { sourceControl } = useRuntimeAPIs();
  const descriptors = useSourceControlProviders();
  const discovery = useLinkRepository(sourceDirectory, link.url, { searchProjects: true });
  const binding = useRepositoryBinding(discovery.owned ? discovery.directory : null, sourceControl);
  const identity = { provider: 'github', instance: link.instance } as const;
  const auth = useSourceControlAuthStore(state => state.entries[getSourceControlAuthKey(identity)]);
  const context = binding.contexts.find(candidate => {
    if (candidate.provider !== identity.provider || candidate.instance !== identity.instance) return false;
    const remote = binding.read?.repository.remotes.find(item => item.name === candidate.primaryRemote);
    return remote && repositoryLinkFromRemotes(
      [{ name: remote.name, fetchUrl: remote.fetch.displayUrl, pushUrl: '' }], [identity], descriptors,
    )?.url.toLowerCase() === link.repositoryUrl;
  });
  let state: BoardLinkFeedbackState = 'noRepository';
  if (discovery.status === 'failed' || binding.status === 'error' || (discovery.owned && auth?.status?.status === 'unreachable')) {
    state = 'error';
  } else if (discovery.status === 'pending' || (discovery.owned && (binding.status !== 'ready' || !auth?.hasChecked))) {
    state = 'loading';
  } else if (discovery.owned && !auth?.status?.connected) {
    state = 'disconnected';
  }
  const retry = () => {
    if (discovery.status === 'failed') discovery.retry();
    else {
      void useSourceControlAuthStore.getState().refreshStatus(sourceControl, identity, { force: true });
      void binding.retry();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-ci-runs-directory={workspaceDirectory}>
      <WorkspacePanelBackButton onBack={onBack} label={t('header.actions.backAria')} />
      {context ? (
        <CiRunDetail key={JSON.stringify([sourceControlReadContextParts(context), runId])}
          runId={runId} initialRun={null} context={context} workspaceDirectory={workspaceDirectory} active={active}
          linkedUrl={link.url} />
      ) : (
        <SourceBoardLinkFeedback url={link.url} state={state} error={binding.error?.message}
          onRetry={state === 'error' || state === 'disconnected' ? retry : undefined} />
      )}
    </div>
  );
}

function WorkspaceCiRuns({ directory, workspaceDirectory, visible = true }: CiRunsViewProps & { workspaceDirectory: string }) {
  const { t } = useI18n();
  const checkout = normalizePath(directory);
  const owner = useProjectContextOwner(checkout);
  const current = React.useMemo(() => owner ?? (checkout ? { id: checkout, path: checkout } : null), [checkout, owner]);
  const projects = usePanelProjects(current);
  const registered = useProjectsStore(state => state.projects);
  const worktrees = useSessionUIStore(state => state.availableWorktreesByProject);
  const request = usePullRequestSelectionStore(state => {
    const pending = state.ciOpenRequests.get(pullRequestNavigationKey(getRuntimeKey(), directory));
    return pending?.link ? undefined : pending;
  });
  const currentProject = projects.find(project => project.path === normalizePath(current?.path));
  const requestProject = request ? resolveProjectForSessionDirectory(registered, worktrees, request.sourceDirectory) : null;
  const requested = requestProject ? projects.find(project => project.id === requestProject.id) : currentProject;
  const listOwner = workspaceViewKey(getRuntimeKey(), directory, 'all-ci-projects');
  const [filter, setFilter] = useWorkspaceViewState('ci', listOwner, 'filter');
  const [query, setQuery] = useWorkspaceViewState('ci', listOwner, 'query');
  const [workspaceDetail, setWorkspaceDetail] = useWorkspaceViewState('ci', listOwner, 'workspaceDetail');
  const [results, setResults] = React.useState<ReadonlyMap<string, CiProjectResult>>(() => new Map());
  const reportResult = React.useCallback((projectId: string, result: CiProjectResult | null) => {
    setResults(previous => {
      if ((previous.get(projectId) ?? null) === result) return previous;
      const next = new Map(previous);
      if (result) next.set(projectId, result);
      else next.delete(projectId);
      return next;
    });
  }, []);
  const refreshers = React.useRef(new Set<() => Promise<void>>());
  const [refreshing, setRefreshing] = React.useState(false);
  const registerRefresh = React.useCallback((refresh: () => Promise<void>) => {
    refreshers.current.add(refresh);
    return () => { refreshers.current.delete(refresh); };
  }, []);
  const refresh = async () => {
    setRefreshing(true);
    await Promise.allSettled([...refreshers.current].map(reload => reload()));
    setRefreshing(false);
  };
  const [handoff, setHandoff] = React.useState<{ request: typeof request; checkouts: ReadonlyMap<string, string> }>(
    () => ({ request: undefined, checkouts: new Map() }),
  );
  if (request && requested && request !== handoff.request) {
    setHandoff({ request, checkouts: new Map(handoff.checkouts).set(requested.id, request.sourceDirectory) });
  }
  if (projects.length === 0) return <RepositoryCiRuns directory={directory} visible={visible} />;
  const sourceOf = (project: PanelProject) => {
    if (request && project.id === requested?.id) return request.sourceDirectory;
    if (workspaceDetail?.projectId === project.id) return workspaceDetail.directory;
    return handoff.checkouts.get(project.id) ?? (project.id === currentProject?.id ? directory : project.path);
  };
  return (
    <div className="flex h-full min-h-0 flex-col" data-ci-runs-directory={directory}>
      <WorkspaceProjectGroups projects={projects} currentId={currentProject?.id ?? null}
        reveal={request && requested ? { projectId: requested.id, request } : undefined} visible={visible}
        searching={filter !== 'all' || query.trim().length > 0} listLabel={t('gitView.pullRequest.tab.ci')}
        scrollOwner={listOwner ? JSON.stringify([listOwner, 'scroll', filter, query.trim()]) : null}
        keepListProjectsMounted includesProject={project => results.get(project.id) === 'runs'}
        notice={<CiListNotice projects={projects} results={results} directory={directory} sourceOf={sourceOf} />}
        detailProjectId={workspaceDetail?.projectId ?? null}
        onCloseDetail={id => setWorkspaceDetail(current => current?.projectId === id ? null : current)}
        toolbar={<CiRunsControls filter={filter} query={query} onSelect={setFilter} onChange={setQuery}
          onRefresh={() => void refresh()} refreshing={refreshing} />}>
        {(project, groupVisible, detail, listVisible) => {
          const selection = workspaceDetail?.projectId === project.id ? workspaceDetail : null;
          return (
            <RepositoryCiRuns directory={sourceOf(project)} workspaceDirectory={directory} visible={groupVisible}
              group={{ detail, filter, query, registerRefresh, selection, projectId: project.id, listVisible, reportResult, workspaceDirectory,
                openRun: (context, runId) => setWorkspaceDetail({
                  projectId: project.id, directory: context.directory, repositoryIdentity: workspaceRepositoryIdentity(context), runId,
                }),
              }}
              acceptsRequest={project.id === requested?.id} />
          );
        }}
      </WorkspaceProjectGroups>
    </div>
  );
}

function CiRepositoryPicker({ projects }: { projects: readonly PanelProject[] }) {
  const { t } = useI18n();
  const choices = useGitStore(useShallow(state => projects.map(({ path }) => {
    if (state.directories.get(path)?.isGitRepo !== false) return null;
    const repositories = selectNestedRepos(state, path);
    return Array.isArray(repositories) && repositories.length > 1 ? repositories : null;
  })));
  const selected = useGitStore(state => state.nestedRepoSelection);
  const select = useGitStore(state => state.selectNestedRepo);
  if (!choices.some(Boolean)) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="xs" variant="ghost" className="mx-1.5 mt-1 w-fit">
          <Icon name="git-repository" className="size-3.5" />
          {t('contextTooltips.git.switchRepository')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        {choices.map((repositories, index) => {
          if (!repositories) return null;
          const { id, label, path } = projects[index];
          return (
            <React.Fragment key={id}>
              <DropdownMenuLabel><bdi>{label}</bdi></DropdownMenuLabel>
              <DropdownMenuRadioGroup value={selected.get(path) ?? ''} onValueChange={repository => select(path, repository)}>
                {repositories.map(repository => (
                  <DropdownMenuRadioItem key={repository} value={repository} closeOnClick>
                    <bdi className="truncate">{repositoryLabel(repository, path)}</bdi>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </React.Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CiListNotice({ projects, results, directory, sourceOf }: {
  projects: readonly PanelProject[];
  sourceOf: (project: PanelProject) => string;
  results: ReadonlyMap<string, CiProjectResult>;
  directory: string;
}) {
  const { t } = useI18n();
  const leftOut: AcrossExclusion[] = [];
  const errors: React.ReactNode[] = [];
  const more: Array<Extract<CiProjectResult, { kind: 'more' }>> = [];
  let hasRuns = false;
  let pending = false;
  let noBranch = 0;
  for (const project of projects) {
    const result = results.get(project.id);
    if (result === 'empty') continue;
    if (!result) pending = true;
    else if (result === 'runs') hasRuns = true;
    else if (result === 'noBranch') noBranch++;
    else if (result === 'gitlab') leftOut.push({ directory: project.path, reason: 'unsupportedProvider', provider: 'gitlab' });
    else if (result === 'missing' || result === 'disconnected') leftOut.push({ directory: project.path, reason: result });
    else if (result.kind === 'more') more.push(result);
    else {
      errors.push(
        <div key={project.id} role="alert" className="mx-1.5 mt-1 flex items-center justify-between gap-2 rounded-md bg-[var(--status-error-background)] px-3 py-2 typography-micro text-[var(--status-error-text)]">
          <span className="min-w-0 break-words"><bdi>{project.label}</bdi> · {t('ciRuns.loadFailed', { error: result.message })}</span>
          <Button size="xs" variant="outline" onClick={result.retry}>{t('settings.sourceControl.transport.retry')}</Button>
        </div>,
      );
    }
  }
  const availablePages = more.filter(page => !page.loading);
  const omitted = projects.filter(project => results.get(project.id) !== 'runs')
    .map(project => ({ ...project, path: sourceOf(project) }));
  const showStatus = !hasRuns && !errors.length && !more.length;
  return (
    <>
      <div className="flex flex-wrap">
        <SourceBoardAcrossNote leftOut={leftOut} root={directory} askedProvider="github" />
        <CiRepositoryPicker projects={omitted} />
      </div>
      {errors}
      {more.length ? (
        <div className="flex justify-center py-2">
          <Button size="sm" variant="ghost" disabled={!availablePages.length} onClick={() => availablePages.forEach(page => page.load())}>
            {!availablePages.length ? <Icon name="loader-4" className="size-4 animate-spin" /> : null}
            {t('ciRuns.loadMore')}
          </Button>
        </div>
      ) : null}
      {showStatus && pending ? (
        <div role="status" className="flex justify-center py-12"><Icon name="loader-4" className="size-5 animate-spin text-muted-foreground" /></div>
      ) : null}
      {showStatus && !pending && leftOut.length < projects.length ? (
        <p role="status" className="px-6 py-12 text-center typography-meta text-muted-foreground">
          {t(noBranch + leftOut.length === projects.length ? 'ciRuns.empty.noBranch' : 'ciRuns.empty.filtered')}
        </p>
      ) : null}
    </>
  );
}

const RepositoryCiRuns: React.FC<CiRunsViewProps & {
  workspaceDirectory?: string;
  group?: GroupedCiList;
  acceptsRequest?: boolean;
}> = ({ directory, visible = true, workspaceDirectory = directory, group, acceptsRequest = true }) => {
  const { t } = useI18n();
  const { git, sourceControl } = useRuntimeAPIs();
  const reading = visible || group?.listVisible === true;
  const { rootIsGitRepo, gitDirectory, nestedRepos, repositoriesKnown } = useNestedGitDirectory(directory, { enabled: reading });
  const isGitRepo = useIsGitRepo(gitDirectory ?? null);
  const binding = useRepositoryBinding(gitDirectory, sourceControl);
  const host = useRepositoryHost(gitDirectory ?? directory);
  const ciPending = usePullRequestSelectionStore((state) => (
    acceptsRequest ? state.ciOpenRequests.get(pullRequestNavigationKey(getRuntimeKey(), workspaceDirectory)) : undefined
  ));
  const { ensureNestedRepos, ensureStatus, selectNestedRepo } = useGitStore(useShallow((state) => ({
    ensureNestedRepos: state.ensureNestedRepos,
    ensureStatus: state.ensureStatus,
    selectNestedRepo: state.selectNestedRepo,
  })));

  React.useEffect(() => {
    if (!reading) return;
    if (gitDirectory && gitDirectory !== directory && isGitRepo === null) {
      void ensureStatus(gitDirectory, git);
    }
    if (!visible || !ciPending) return;
    if (!directory || host?.provider === 'gitlab') {
      usePullRequestSelectionStore.getState().settleCiRunRequest(ciPending);
      return;
    }
    if (
      rootIsGitRepo === false
      && Array.isArray(nestedRepos)
      && nestedRepos.includes(ciPending.sourceDirectory)
      && gitDirectory !== ciPending.sourceDirectory
    ) {
      selectNestedRepo(directory, ciPending.sourceDirectory);
    }
  }, [ciPending, directory, ensureStatus, git, gitDirectory, host?.provider, isGitRepo, nestedRepos, reading, rootIsGitRepo, selectNestedRepo, visible]);

  const context = binding.contexts.find((candidate) => candidate.provider === 'github');
  const scopeKey = JSON.stringify([
    getRuntimeKey(),
    gitDirectory ?? directory,
    context ? sourceControlReadContextParts(context) : null,
  ]);

  const bindingFailure = React.useMemo(() => binding.status === 'error'
    ? { kind: 'error' as const, message: binding.error.message, retry: binding.retry }
    : undefined, [binding.error, binding.retry, binding.status]);
  const resolvingRepository = Boolean(directory) && rootIsGitRepo === false && isGitRepo !== true;
  const discoveryResult = React.useMemo<CiProjectResult | null>(() => {
    if (!resolvingRepository || !repositoriesKnown) return null;
    if (nestedRepos === null) {
      return { kind: 'error', message: t('gitView.empty.discoverFailed'), retry: () => void ensureNestedRepos(directory, { force: true }) };
    }
    return gitDirectory && gitDirectory !== directory && isGitRepo === null ? null : 'missing';
  }, [directory, ensureNestedRepos, gitDirectory, isGitRepo, nestedRepos, repositoriesKnown, resolvingRepository, t]);
  useCiProjectResult(group, discoveryResult);

  if (resolvingRepository) {
    const resolving = <NestedRepoResolutionStates root={directory} rootIsGitRepo={rootIsGitRepo}
      resolvedIsGitRepo={isGitRepo} nestedRepos={nestedRepos} onRetryDiscovery={() => {
        void ensureNestedRepos(directory, { force: true });
      }} />;
    if (group?.detail.isOpen && group.detail.host) {
      return createPortal(<><WorkspacePanelBackButton onBack={group.detail.close} />{resolving}</>, group.detail.host);
    }
    return (
      <React.Activity mode={visible ? 'visible' : 'hidden'}>
        {resolving}
      </React.Activity>
    );
  }

  return (
    <React.Activity mode={reading ? 'visible' : 'hidden'}>
      <div hidden={!visible} className={!visible ? 'hidden' : group ? 'flex min-w-0 flex-col' : 'flex h-full min-h-0 flex-col'}
        data-ci-runs-directory={group ? undefined : directory}>
        {visible && directory && rootIsGitRepo === false && Array.isArray(nestedRepos) && nestedRepos.length > (group ? 1 : 0) ? (
          <div className={group ? 'px-2.5 py-1' : 'shrink-0 border-b border-border/60 px-4 py-2'}>
            <NestedRepoPicker
              repositories={nestedRepos}
              selectedRepository={gitDirectory ?? null}
              onSelectRepository={(repository) => selectNestedRepo(directory, repository)}
              repositoryRoot={directory}
            />
          </div>
        ) : null}
        <ProjectCiList
          key={scopeKey}
          directory={gitDirectory ?? directory}
          workspaceDirectory={workspaceDirectory}
          active={visible}
          group={group && bindingFailure ? { ...group, bindingFailure } : group}
          acceptsRequest={acceptsRequest}
        />
      </div>
    </React.Activity>
  );
};
