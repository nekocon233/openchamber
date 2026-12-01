import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { repositoryUrlOfItemLink } from '@/components/sourceBoard/openTrackerItem';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitRemote, SourceControlIdentity } from '@/lib/api/types';
import { discoversNestedRepos } from '@/lib/nestedRepositories';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { parseGitHubActionsRunLink } from '@/lib/source-control/githubActionsRunLink';
import { defaultSourceControlIdentities } from '@/lib/source-control/identity';
import { repositoryBindingOwner, useRepositoryBindings } from '@/lib/source-control/repository-binding';
import { repositoryLinkFromRemotes } from '@/lib/source-control/repositoryUrl';
import type { SourceControlProviderDescriptor } from '@/lib/source-control/providers/descriptor';
import { useSourceControlProviders } from '@/lib/source-control/providers/registry';
import { useRepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore, useIsGitRepo, useNestedRepos, type NestedRepoDiscovery } from '@/stores/useGitStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';

const NO_FOLDERS: string[] = [];

export function useFolderRepositories(root: string | null, { checkGitStatus = true } = {}) {
    const { git } = useRuntimeAPIs();
    const homeDirectory = useDirectoryStore((state) => state.homeDirectory);
    const searchesNested = root !== null && discoversNestedRepos(root, homeDirectory);
    const rootIsGitRepo = useIsGitRepo(checkGitStatus ? root : null);
    const nestedRepos = useNestedRepos(root);
    const ensureStatus = useGitStore((state) => state.ensureStatus);
    const ensureNestedRepos = useGitStore((state) => state.ensureNestedRepos);

    React.useEffect(() => {
        if (checkGitStatus && root && rootIsGitRepo === null) void ensureStatus(root, git);
    }, [checkGitStatus, ensureStatus, git, root, rootIsGitRepo]);
    React.useEffect(() => {
        if (root && searchesNested && (!checkGitStatus || rootIsGitRepo !== null)) void ensureNestedRepos(root);
    }, [checkGitStatus, ensureNestedRepos, root, rootIsGitRepo, searchesNested]);

    const retry = React.useCallback(() => {
        if (root && searchesNested) void ensureNestedRepos(root, { force: true });
    }, [ensureNestedRepos, root, searchesNested]);
    return { rootIsGitRepo, nestedRepos: searchesNested ? nestedRepos : NO_FOLDERS, retry };
}

export type FolderRemotes = { directory: string; remotes: readonly GitRemote[] | null };

export function folderOfRepository(
    repositoryUrl: string,
    folders: readonly FolderRemotes[],
    identities: readonly SourceControlIdentity[],
    descriptors: readonly SourceControlProviderDescriptor[],
): string | 'none' | null {
    const names = (remote: GitRemote) => repositoryLinkFromRemotes([remote], identities, descriptors)?.url.replace(/\/+$/, '').toLowerCase() === repositoryUrl;
    const byOrigin = folders.find((folder) => folder.remotes?.some((remote) => remote.name === 'origin' && names(remote)));
    if (byOrigin) return byOrigin.directory;
    if (folders.some((folder) => folder.remotes === null)) return null;
    return folders.find((folder) => folder.remotes?.some(names))?.directory ?? 'none';
}

export type LinkRepository = {
    status: 'pending' | 'failed' | 'ready';
    directory: string;
    owned: boolean;
    retry: () => void;
};

function useMatchingRepository(repositoryUrl: string | null, candidates: readonly string[], githubInstance?: string) {
    const { sourceControl } = useRuntimeAPIs();
    const runtimeKey = getRuntimeKey();
    const generation = repositoryBindingOwner.generation;
    const bindings = useRepositoryBindings(candidates, sourceControl);
    const knownIdentities = useSourceControlAuthStore((state) => state.identities);
    const descriptors = useSourceControlProviders();
    const match = React.useMemo(() => {
        if (!repositoryUrl || candidates.length === 0) return 'none';
        const folders = candidates.map((directory, index): FolderRemotes => {
            const binding = bindings[index];
            if (binding?.read) {
                let remotes = binding.read.repository.remotes;
                if (githubInstance) {
                    const sameInstance = (identity: SourceControlIdentity) => identity.provider === 'github' && identity.instance === githubInstance;
                    const contexts = binding.contexts.filter(sameInstance);
                    const primaries = contexts.length > 0 ? contexts : binding.read.binding?.providers.filter(sameInstance) ?? [];
                    if (primaries.length > 0) remotes = remotes.filter(remote => primaries.some(context => context.primaryRemote === remote.name));
                }
                return {
                    directory,
                    remotes: remotes.map((remote) => ({
                        name: remote.name,
                        fetchUrl: remote.fetch.displayUrl,
                        pushUrl: githubInstance ? '' : remote.push.displayUrl,
                    })),
                };
            }
            return { directory, remotes: binding?.status === 'error' ? [] : null };
        });
        return folderOfRepository(repositoryUrl, folders, [...knownIdentities, ...defaultSourceControlIdentities(descriptors)], descriptors);
    }, [bindings, candidates, descriptors, githubInstance, knownIdentities, repositoryUrl]);
    const retry = React.useCallback(() => {
        candidates.forEach((directory, index) => {
            if (bindings[index]?.status === 'error') void repositoryBindingOwner.reconcile({ runtimeKey, generation, directory }, sourceControl);
        });
    }, [bindings, candidates, generation, runtimeKey, sourceControl]);
    return { match, bindings, retry };
}

function localLinkRepository(root: string, enabled: boolean, match: string | null, rootProbePending: boolean, nestedRepos: NestedRepoDiscovery | undefined, bindingFailed: boolean, retry: () => void): LinkRepository {
    if (!enabled) return { status: 'ready', directory: root, owned: false, retry };
    if (rootProbePending) return { status: 'pending', directory: root, owned: false, retry };
    if (match !== null && match !== 'none') return { status: 'ready', directory: match, owned: true, retry };
    if (nestedRepos === undefined) return { status: 'pending', directory: root, owned: false, retry };
    if (nestedRepos === null) return { status: 'failed', directory: root, owned: false, retry };
    if (match === null) return { status: 'pending', directory: root, owned: false, retry };
    return { status: bindingFailed ? 'failed' : 'ready', directory: root, owned: false, retry };
}

function useRegisteredLinkRepository(root: string, repositoryUrl: string | null, githubInstance?: string): LinkRepository | null {
    const runtimeKey = getRuntimeKey();
    const generation = repositoryBindingOwner.generation;
    const home = useDirectoryStore(state => state.homeDirectory);
    const roots = useProjectsStore(useShallow(state => repositoryUrl ? state.projects.flatMap(project => {
        const path = normalizePath(project.path);
        return path && path !== root ? [path] : [];
    }) : NO_FOLDERS));
    const discovered = useGitStore(useShallow(state => roots.map(path => (
        discoversNestedRepos(path, home) ? state.nestedReposByRoot.get(path) : NO_FOLDERS
    ))));
    const candidates = React.useMemo(() => [...new Set([
        ...roots, ...discovered.flatMap(repos => Array.isArray(repos) ? repos : []),
    ])], [discovered, roots]);
    const { match, bindings, retry: retryBindings } = useMatchingRepository(repositoryUrl, candidates, githubInstance);
    const ensureNestedRepos = useGitStore(state => state.ensureNestedRepos);
    React.useEffect(() => {
        if (match !== 'none') return;
        roots.forEach((path, index) => {
            if (discovered[index] === undefined) void ensureNestedRepos(path);
        });
    }, [discovered, ensureNestedRepos, match, roots]);
    const retry = React.useCallback(() => {
        if (runtimeKey !== getRuntimeKey() || generation !== repositoryBindingOwner.generation) return;
        roots.forEach((path, index) => {
            if (discovered[index] === null) void ensureNestedRepos(path, { force: true });
        });
        retryBindings();
    }, [discovered, ensureNestedRepos, generation, retryBindings, roots, runtimeKey]);

    if (match !== null && match !== 'none') return { status: 'ready', directory: match, owned: true, retry };
    if (match === null || discovered.includes(undefined)) return { status: 'pending', directory: root, owned: false, retry };
    if (discovered.includes(null) || bindings.some(binding => binding.status === 'error')) return { status: 'failed', directory: root, owned: false, retry };
    return null;
}

export function useLinkRepository(root: string, url: string, options: { enabled?: boolean; searchProjects?: boolean } = {}): LinkRepository {
    const { enabled = true, searchProjects = false } = options;
    const urls = useRepositoryUrlMatcher();
    const ciLink = enabled ? parseGitHubActionsRunLink(url)?.link ?? null : null;
    const repositoryUrl = enabled ? ciLink?.repositoryUrl ?? repositoryUrlOfItemLink(url, urls) : null;
    const checkGitStatus = ciLink === null;
    const { rootIsGitRepo, nestedRepos, retry: retryDiscovery } = useFolderRepositories(enabled && root ? root : null, { checkGitStatus });
    const includeRoot = Boolean(root && (!checkGitStatus || rootIsGitRepo === true));
    const discovered = Array.isArray(nestedRepos) ? nestedRepos : NO_FOLDERS;
    const candidates = React.useMemo(
        () => (!repositoryUrl ? NO_FOLDERS : includeRoot ? [root, ...discovered] : discovered),
        [discovered, includeRoot, repositoryUrl, root],
    );
    const { match, bindings, retry: retryBindings } = useMatchingRepository(repositoryUrl, candidates, ciLink?.instance);
    const retry = React.useCallback(() => {
        retryDiscovery();
        retryBindings();
    }, [retryBindings, retryDiscovery]);
    const local = localLinkRepository(root, enabled, match, checkGitStatus && rootIsGitRepo === null, nestedRepos,
        bindings.some(binding => binding.status === 'error'), retry);
    const registered = useRegisteredLinkRepository(root, searchProjects && !local.owned && local.status !== 'pending' ? repositoryUrl : null, ciLink?.instance);
    if (registered?.status === 'failed' && local.status === 'failed') {
        return { ...registered, retry: () => { local.retry(); registered.retry(); } };
    }
    return registered ?? local;
}
