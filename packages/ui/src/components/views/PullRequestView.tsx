import { useBranchPullRequestBase } from '@/hooks/useBranchComparisonBase';
import { useChangeRequestTerm } from '@/lib/source-control/providers/registry';
import { useWorkspaceViewOwner } from '@/hooks/useWorkspaceViewOwner';
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useDetectedWorktreeMetadata } from '@/hooks/useDetectedWorktreeRoot';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { getAttachedSessionDirectory } from '@/sync/session-worktree-contract';
import { useGitStatus, useGitBranches, useGitStore, useIsGitRepo } from '@/stores/useGitStore';
import { useShallow } from 'zustand/react/shallow';
import { getRootBranch } from '@/lib/worktrees/worktreeStatus';
import { useI18n } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useRepositoryHost } from '@/components/references/referenceSources';
import { dismissSubmittedPullRequest } from '@/components/sourceBoard/dismissSubmittedPullRequest';
import { normalizePath } from '@/lib/pathNormalization';
import { ScrollShadow } from '@/components/ui/ScrollShadow';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { PullRequestSection } from './git/PullRequestSection';
import { NestedRepoResolutionStates } from './git/NestedRepoResolutionStates';
import { GitRepositoryUnreadableState } from './git/GitRepositoryUnreadableState';
import { NestedRepoPicker } from './git/NestedRepoPicker';
import { deriveBaseBranch } from './git/baseBranch';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { sourceControlReadContextParts, hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { parseChangeRequestReference } from '@/lib/source-control/changeRequestReference';
import { ProjectPullRequestList } from './git/ProjectPullRequestList';
import { pullRequestNavigationKey, usePullRequestSelectionStore, type PullRequestOpenRequest } from '@/stores/usePullRequestSelectionStore';
import { LinkedPullRequestView } from './git/LinkedPullRequestView';
import { useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { useUIStore } from '@/stores/useUIStore';

/** A link temporarily previews its own repository without replacing the workspace's retained list. */
export const PullRequestView: React.FC<{ directory: string; visible?: boolean }> = ({ directory, visible = true }) => {
  const runtimeKey = useGitStore(state => state.runtimeKey);
  const navKey = pullRequestNavigationKey(runtimeKey, directory);
  const pending = usePullRequestSelectionStore(state => state.openRequests.get(navKey));
  const returning = usePullRequestSelectionStore(state => state.returnRequests.get(navKey));
  const [opened, setOpened] = React.useState<PullRequestOpenRequest | null>(null);
  const currentRequest = React.useRef<PullRequestOpenRequest | null>(null);
  const owner = useWorkspaceViewOwner(directory);
  const [savedLink, setSavedLink] = useWorkspaceViewState('pullRequest', owner.workspace, 'link');
  const restoredLink = React.useMemo<PullRequestOpenRequest | null>(() => savedLink ? {
    ...savedLink, runtimeKey, workspaceDirectory: directory, failureBehavior: 'manual',
  } : null, [directory, runtimeKey, savedLink]);
  // Normal list view consumes its own return request when Activity reconnects.
  // Drop the link before that child effect can remove the request.
  if (visible && returning && returning.tab !== 'linked' && opened) setOpened(null);
  const request = visible && returning
    ? returning.tab === 'linked' ? returning.request : null
    : (visible ? pending : null) ?? (opened?.runtimeKey === runtimeKey ? opened : restoredLink);
  React.useEffect(() => {
    if (!visible || !pending) return;
    if (usePullRequestSelectionStore.getState().openRequests.get(navKey) !== pending) return;
    setOpened(pending);
    setSavedLink({ sourceDirectory: pending.sourceDirectory, url: pending.url, scope: pending.scope, returnToChat: pending.returnToChat });
    usePullRequestSelectionStore.getState().settleOpenRequest(pending);
  }, [navKey, pending, setSavedLink, visible]);
  React.useEffect(() => {
    if (!visible || !returning || returning.tab !== 'linked') return;
    if (usePullRequestSelectionStore.getState().returnRequests.get(navKey) !== returning) return;
    setOpened(returning.request);
    setSavedLink({ sourceDirectory: returning.request.sourceDirectory, url: returning.request.url, scope: returning.request.scope, returnToChat: returning.request.returnToChat });
    usePullRequestSelectionStore.getState().settleReturnRequest(returning);
  }, [navKey, returning, setSavedLink, visible]);
  React.useLayoutEffect(() => {
    currentRequest.current = request;
    if (visible && returning && returning.tab !== 'linked'
      && usePullRequestSelectionStore.getState().returnRequests.get(navKey) === returning) setSavedLink(null);
  }, [navKey, request, returning, setSavedLink, visible]);
  const closeLink = React.useCallback(() => {
    if (currentRequest.current !== request) return false;
    const pending = usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(runtimeKey, directory));
    if (request) {
      if (pending && pending !== request) return false;
      usePullRequestSelectionStore.getState().settleOpenRequest(request);
    }
    const closingPending = pending === request;
    setOpened(previous => closingPending || previous === request ? null : previous);
    setSavedLink(previous => closingPending || (previous === savedLink && previous?.url === request?.url && previous?.sourceDirectory === request?.sourceDirectory) ? null : previous);
    return true;
  }, [directory, request, runtimeKey, savedLink, setSavedLink]);
  const submitted = () => {
    if (closeLink() && request?.returnToChat) dismissSubmittedPullRequest(directory);
  };
  const reference = request ? parseChangeRequestReference(request.url) : null;
  const key = request ? JSON.stringify([runtimeKey, request.sourceDirectory,
    reference?.project?.owner.toLowerCase(), reference?.project?.name.toLowerCase(), reference?.number]) : '';
  return (
    <>
      <RepositoryPullRequestView directory={directory} visible={visible && !request} />
      {request ? <LinkedPullRequestView key={key} request={request} visible={visible} onBack={closeLink} onSubmitted={submitted} /> : null}
    </>
  );
};

/** Repository browsing stays available even when the checkout cannot create a PR. */
const RepositoryPullRequestView: React.FC<{ directory: string; visible: boolean }> = ({ directory, visible }) => {
  const { runtime, sourceControl } = useRuntimeAPIs();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);
  const acrossProjects = showAllProjects && !runtime.isVSCode && Boolean(sourceControl.referencesAcross);
  const { rootIsGitRepo, gitDirectory, nestedRepos } = useNestedGitDirectory(directory, { enabled: visible });
  const isGitRepo = useIsGitRepo(gitDirectory ?? null);
  const binding = useRepositoryBinding(gitDirectory, sourceControl);
  const host = useRepositoryHost(gitDirectory ?? directory);
  const returning = usePullRequestSelectionStore(state => state.returnRequests.get(pullRequestNavigationKey(getRuntimeKey(), directory)));
  const selectNestedRepo = useGitStore((state) => state.selectNestedRepo);
  const context = binding.contexts.find((candidate) => candidate.provider === 'github');
  React.useEffect(() => {
    if (!returning || returning.tab === 'linked') return;
    if (host?.provider === 'gitlab' || (!returning.showList && context && !hasSameSourceControlReadContext(returning.context, context))) {
      usePullRequestSelectionStore.getState().settleReturnRequest(returning);
    }
  }, [context, host?.provider, returning]);
  const scopeKey = JSON.stringify([getRuntimeKey(), gitDirectory ?? directory, context ? sourceControlReadContextParts(context) : null]);

  if (!directory || (!acrossProjects && rootIsGitRepo === false && isGitRepo !== true)) {
    return <React.Activity mode={visible ? 'visible' : 'hidden'}><CurrentBranchPullRequestView directory={directory} /></React.Activity>;
  }
  // Keep the binding owner outside Activity: its last subscription releasing
  // clears read contexts, which would otherwise replace the retained view's key.
  return (
    <React.Activity mode={visible ? 'visible' : 'hidden'}>
      <div className="flex h-full min-h-0 flex-col" data-pull-request-directory={directory}>
        {!acrossProjects && rootIsGitRepo === false && Array.isArray(nestedRepos) && nestedRepos.length > 0 ? (
          <div className="shrink-0 border-b border-border/60 px-4 py-2">
            <NestedRepoPicker
              repositories={nestedRepos}
              selectedRepository={gitDirectory ?? null}
              onSelectRepository={(repository) => selectNestedRepo(directory, repository)}
              repositoryRoot={directory}
            />
          </div>
        ) : null}
        {!acrossProjects && host?.provider === 'gitlab'
          ? <CurrentBranchPullRequestView directory={directory} />
          : <ProjectPullRequestList key={scopeKey} directory={gitDirectory ?? directory} workspaceDirectory={directory} active={visible} />}
      </div>
    </React.Activity>
  );
};

// Remotes rarely change; remembering the last fetched list per directory lets
// a remount pick the same PR-status key immediately instead of flashing
// through the remote-less "checking status" state while remotes reload.
// Runtime-scoped so a backend switch never serves another runtime's remotes.
/**
 * Standalone pull-request surface: resolves the same repository context
 * GitView does (branch, base branch, remotes) from the shared git stores and
 * renders the pull-request workflow full-size in the context panel.
 */
const CurrentBranchPullRequestView: React.FC<{ directory: string }> = ({ directory: currentDirectory }) => {
  const { t } = useI18n();
  const { git, sourceControl } = useRuntimeAPIs();
  // When the root is not itself a repository, the pull-request workflow
  // operates on the resolved nested repository instead.
  const { rootIsGitRepo, gitDirectory, nestedRepos, unreadable } = useNestedGitDirectory(currentDirectory ?? null, { recheckOnOpen: true });
  const status = useGitStatus(gitDirectory ?? null);
  const branches = useGitBranches(gitDirectory ?? null);
  const isGitRepo = useIsGitRepo(gitDirectory ?? null);
  const binding = useRepositoryBinding(gitDirectory, sourceControl);
  const { ensureAll, ensureNestedRepos } = useGitStore(useShallow((state) => ({
    ensureAll: state.ensureAll,
    ensureNestedRepos: state.ensureNestedRepos,
  })));

  const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
  const worktreeMap = useSessionUIStore((s) => s.worktreeMetadata);
  const availableWorktrees = useSessionUIStore((s) => s.availableWorktrees);

  const normalizedCurrentDirectory = normalizePath(currentDirectory);
  const inferredWorktreeMetadata = React.useMemo(() => {
    if (!normalizedCurrentDirectory) {
      return undefined;
    }

    const fromAvailable = availableWorktrees.find(
      (metadata) => normalizePath(metadata.path) === normalizedCurrentDirectory
    );
    if (fromAvailable) {
      return fromAvailable;
    }

    for (const metadata of worktreeMap.values()) {
      if (normalizePath(metadata.path) === normalizedCurrentDirectory) {
        return metadata;
      }
    }

    return undefined;
  }, [availableWorktrees, normalizedCurrentDirectory, worktreeMap]);

  const storeWorktreeMetadata = React.useMemo(() => {
    const sessionMetadata = currentSessionId ? worktreeMap.get(currentSessionId) : undefined;
    return sessionMetadata && normalizePath(sessionMetadata.path) === normalizedCurrentDirectory
      ? sessionMetadata
      : inferredWorktreeMetadata;
  }, [currentSessionId, inferredWorktreeMetadata, normalizedCurrentDirectory, worktreeMap]);

  const worktreeAttachment = useSessionWorktreeStore((s) =>
    currentSessionId ? s.getAttachment(currentSessionId) : undefined
  );
  const authoritativeProjectRoot = worktreeAttachment && getAttachedSessionDirectory(worktreeAttachment) === normalizedCurrentDirectory
    && !worktreeAttachment.degraded && !worktreeAttachment.legacy
    ? worktreeAttachment.worktreeRoot ?? undefined
    : undefined;

  const worktreeMetadata = useDetectedWorktreeMetadata(currentDirectory, storeWorktreeMetadata, status?.current ?? undefined);

  React.useEffect(() => {
    if (!gitDirectory || !git) {
      return;
    }
    void ensureAll(gitDirectory, git);
  }, [gitDirectory, ensureAll, git]);

  const [rootBranchHint, setRootBranchHint] = React.useState<string | null>(null);
  React.useEffect(() => {
    const projectRoot = authoritativeProjectRoot || worktreeMetadata?.projectDirectory;
    if (!projectRoot) {
      setRootBranchHint(null);
      return;
    }

    let cancelled = false;
    void getRootBranch(projectRoot)
      .then((branch) => {
        if (cancelled) return;
        const normalized = branch.trim();
        setRootBranchHint(normalized && normalized !== 'HEAD' ? normalized : null);
      })
      .catch(() => {
        if (!cancelled) {
          setRootBranchHint(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authoritativeProjectRoot, worktreeMetadata?.projectDirectory]);

  const localBranches = React.useMemo(() => {
    if (!branches?.all) return [];
    return branches.all
      .filter((branchName: string) => !branchName.startsWith('remotes/'))
      .sort();
  }, [branches]);

  const remoteBranches = React.useMemo(() => {
    if (!branches?.all) return [];
    return branches.all
      .filter((branchName: string) => branchName.startsWith('remotes/'))
      .map((branchName: string) => branchName.replace(/^remotes\//, ''))
      .sort();
  }, [branches]);

  const currentBranch = status?.current ?? null;

  const defaultBranch = React.useMemo(() => {
    const primaryRemote = binding.contexts[0]?.primaryRemote;
    return primaryRemote ? branches?.defaultBranches?.[primaryRemote] : undefined;
  }, [binding.contexts, branches]);

  const derivedBaseBranch = React.useMemo(() => deriveBaseBranch({
    remoteNames: new Set(binding.contexts[0]?.primaryRemote ? [binding.contexts[0].primaryRemote] : []),
    knownRemoteNames: new Set(binding.read?.repository.remotes.map((remote) => remote.name) ?? []),
    localBranches,
    worktreeCreatedFromBranch: worktreeMetadata?.createdFromBranch,
    rootBranchHint,
    defaultBranch,
    headBranch: currentBranch,
    fallbackToConventional: false,
  }), [
    currentBranch,
    defaultBranch,
    binding.contexts,
    binding.read,
    localBranches,
    rootBranchHint,
    worktreeMetadata?.createdFromBranch,
  ]);
  const baseBranch = useBranchPullRequestBase(gitDirectory ?? null, currentBranch, true, binding, branches, derivedBaseBranch);

  const changeRequestTerm = useChangeRequestTerm(useRepositoryHost(currentDirectory ?? null)?.provider);

  if (!currentDirectory) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Icon name="git-pull-request" className="h-12 w-12 text-muted-foreground/50" />
        <div className="typography-ui-header text-foreground">{t(changeRequestCopy('gitView.pullRequest.title', changeRequestTerm))}</div>
        <div className="max-w-sm typography-micro text-muted-foreground">{t(changeRequestCopy('gitView.pullRequest.createHint', changeRequestTerm))}</div>
      </div>
    );
  }

  if (unreadable) {
    return <GitRepositoryUnreadableState directory={unreadable.directory} message={unreadable.message} />;
  }

  if (rootIsGitRepo === false && isGitRepo !== true) {
    return (
      <NestedRepoResolutionStates
        root={currentDirectory}
        rootIsGitRepo={rootIsGitRepo}
        resolvedIsGitRepo={isGitRepo}
        nestedRepos={nestedRepos}
        onRetryDiscovery={() => {
          void ensureNestedRepos(currentDirectory, { force: true });
        }}
      />
    );
  }

  if (!currentBranch) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <Icon name="git-pull-request" className="h-12 w-12 text-muted-foreground/50" />
        <div className="typography-ui-header text-foreground">{t(changeRequestCopy('gitView.pullRequest.title', changeRequestTerm))}</div>
        <div className="max-w-sm typography-micro text-muted-foreground">{t(changeRequestCopy('gitView.pullRequest.createHint', changeRequestTerm))}</div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScrollableOverlay
        as={ScrollShadow}
        outerClassName="h-full min-h-0 flex-1"
        className="h-full"
        disableHorizontal
        preventOverscroll
      >
        <PullRequestSection
          directory={gitDirectory ?? currentDirectory}
          workspaceDirectory={currentDirectory}
          branch={currentBranch}
          baseBranch={baseBranch}
          trackingBranch={status?.tracking ?? undefined}
          ahead={status?.ahead ?? 0}
          remoteBranches={remoteBranches}
        />
      </ScrollableOverlay>
    </div>
  );
};
