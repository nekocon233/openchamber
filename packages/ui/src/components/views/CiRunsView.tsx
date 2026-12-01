import React from 'react';
import { createPortal } from 'react-dom';
import { WorkspacePanelBackButton } from '@/components/layout/WorkspacePanelChrome';
import { WorkspaceProjectGroups } from '@/components/layout/WorkspaceProjectGroups';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { usePanelProjects } from '@/hooks/usePanelProjects';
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
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useI18n } from '@/lib/i18n';
import { normalizePath } from '@/lib/pathNormalization';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { ProjectCiList, type GroupedCiList } from './git/ProjectCiList';
import { CiRunsControls } from './git/CiRunsControls';
import { pullRequestNavigationKey, usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { workspaceRepositoryIdentity, workspaceViewKey } from '@/stores/useWorkspaceViewStateStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

type CiRunsViewProps = { directory: string; visible?: boolean };

/** Standalone GitHub Actions CI workflow runs surface for desktop and mobile workspaces. */
export const CiRunsView: React.FC<CiRunsViewProps> = (props) => {
  const { runtime } = useRuntimeAPIs();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);
  return showAllProjects && !runtime.isVSCode ? <WorkspaceCiRuns {...props} /> : <RepositoryCiRuns {...props} />;
};

function WorkspaceCiRuns({ directory, visible = true }: CiRunsViewProps) {
  const { t } = useI18n();
  const checkout = normalizePath(directory);
  const owner = useProjectContextOwner(checkout);
  const current = React.useMemo(() => owner ?? (checkout ? { id: checkout, path: checkout } : null), [checkout, owner]);
  const projects = usePanelProjects(current);
  const registered = useProjectsStore(state => state.projects);
  const worktrees = useSessionUIStore(state => state.availableWorktreesByProject);
  const request = usePullRequestSelectionStore(state => state.ciOpenRequests.get(pullRequestNavigationKey(getRuntimeKey(), directory)));
  const currentProject = projects.find(project => project.path === normalizePath(current?.path));
  const requestProject = request ? resolveProjectForSessionDirectory(registered, worktrees, request.sourceDirectory) : null;
  const requested = requestProject ? projects.find(project => project.id === requestProject.id) : currentProject;
  const listOwner = workspaceViewKey(getRuntimeKey(), directory, 'all-ci-projects');
  const [filter, setFilter] = useWorkspaceViewState('ci', listOwner, 'filter');
  const [query, setQuery] = useWorkspaceViewState('ci', listOwner, 'query');
  const [workspaceDetail, setWorkspaceDetail] = useWorkspaceViewState('ci', listOwner, 'workspaceDetail');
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
  return (
    <div className="flex h-full min-h-0 flex-col" data-ci-runs-directory={directory}>
      <WorkspaceProjectGroups projects={projects} currentId={currentProject?.id ?? null}
        reveal={request && requested ? { projectId: requested.id, request } : undefined} visible={visible}
        searching={filter !== 'all' || query.trim().length > 0} listLabel={t('gitView.pullRequest.tab.ci')}
        scrollOwner={listOwner ? JSON.stringify([listOwner, 'scroll', filter, query.trim()]) : null}
        detailProjectId={workspaceDetail?.projectId ?? null}
        onCloseDetail={id => setWorkspaceDetail(current => current?.projectId === id ? null : current)}
        toolbar={<CiRunsControls filter={filter} query={query} onSelect={setFilter} onChange={setQuery}
          onRefresh={() => void refresh()} refreshing={refreshing} />}>
        {(project, groupVisible, detail) => {
          const selection = workspaceDetail?.projectId === project.id ? workspaceDetail : null;
          const source = request && project.id === requested?.id ? request.sourceDirectory
            : selection?.directory ?? handoff.checkouts.get(project.id) ?? (project.id === currentProject?.id ? directory : project.path);
          return (
            <RepositoryCiRuns directory={source} workspaceDirectory={directory} visible={groupVisible}
              group={{ detail, filter, query, registerRefresh, selection,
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

const RepositoryCiRuns: React.FC<CiRunsViewProps & {
  workspaceDirectory?: string;
  group?: GroupedCiList;
  acceptsRequest?: boolean;
}> = ({ directory, visible = true, workspaceDirectory = directory, group, acceptsRequest = true }) => {
  const { git, sourceControl } = useRuntimeAPIs();
  const { rootIsGitRepo, gitDirectory, nestedRepos } = useNestedGitDirectory(directory, { enabled: visible });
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
    if (!visible) return;
    if (gitDirectory && gitDirectory !== directory && isGitRepo === null) {
      void ensureStatus(gitDirectory, git);
    }
    if (!ciPending) return;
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
  }, [ciPending, directory, ensureStatus, git, gitDirectory, host?.provider, isGitRepo, nestedRepos, rootIsGitRepo, selectNestedRepo, visible]);

  const context = binding.contexts.find((candidate) => candidate.provider === 'github');
  const scopeKey = JSON.stringify([
    getRuntimeKey(),
    gitDirectory ?? directory,
    context ? sourceControlReadContextParts(context) : null,
  ]);

  if (directory && rootIsGitRepo === false && isGitRepo !== true) {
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
    <React.Activity mode={visible ? 'visible' : 'hidden'}>
      <div className={group ? 'flex min-w-0 flex-col' : 'flex h-full min-h-0 flex-col'} data-ci-runs-directory={group ? undefined : directory}>
        {directory && rootIsGitRepo === false && Array.isArray(nestedRepos) && nestedRepos.length > (group ? 1 : 0) ? (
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
          group={group}
          acceptsRequest={acceptsRequest}
        />
      </div>
    </React.Activity>
  );
};
