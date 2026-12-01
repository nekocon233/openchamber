import * as React from 'react';
import { trackerOfSource, trackerReferenceSource } from '@/components/references/referencePickerItems';
import { useFolderRepositories } from '@/hooks/useLinkRepository';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { normalizePath } from '@/lib/pathNormalization';
import type { NestedRepoDiscovery } from '@/stores/useGitStore';
import type { SourceBoardTab } from '@/stores/useSourceBoardStore';
import { normalizeContextPanelDirectoryKey } from '@/stores/useUIStore';

export { folderOfRepository, useLinkRepository, type FolderRemotes, type LinkRepository } from '@/hooks/useLinkRepository';

export type BoardRepository = {
    status: 'pending' | 'failed' | 'ready';
    directory: string | null;
    repositories: readonly string[];
    all: boolean;
    allAvailable: boolean;
    choosable: boolean;
};

export type RepositoryChoice = {
    path: string | null;
    all: boolean | undefined;
};

export function resolveBoardRepository(
    root: string | null,
    rootIsGitRepo: boolean | null,
    nestedRepos: NestedRepoDiscovery | undefined,
    choice: RepositoryChoice,
    acrossAvailable: boolean,
): BoardRepository {
    if (!root) return { status: 'ready', directory: null, repositories: [], all: false, allAvailable: false, choosable: false };
    const atRoot = (status: BoardRepository['status']): BoardRepository => ({ status, directory: root, repositories: [], all: false, allAvailable: false, choosable: false });
    if (rootIsGitRepo === true) {
        const repositories = Array.isArray(nestedRepos) ? [root, ...nestedRepos] : [root];
        const directory = choice.path && repositories.includes(choice.path) ? choice.path : root;
        return { status: 'ready', directory, repositories, all: false, allAvailable: false, choosable: repositories.length > 1 };
    }
    if (rootIsGitRepo === null || nestedRepos === undefined) return atRoot('pending');
    if (nestedRepos === null) return atRoot('failed');
    if (nestedRepos === 'unsupported') return atRoot('ready');
    const first = nestedRepos[0];
    if (first === undefined) return atRoot('ready');
    if (acrossAvailable && (choice.all ?? choice.path === null)) {
        return { status: 'ready', directory: root, repositories: nestedRepos, all: true, allAvailable: true, choosable: true };
    }
    const directory = choice.path && nestedRepos.includes(choice.path) ? choice.path : first;
    return { status: 'ready', directory, repositories: nestedRepos, all: false, allAvailable: acrossAvailable, choosable: true };
}

export const choiceForFocus = (choice: RepositoryChoice, focusPending: boolean): RepositoryChoice => (
    focusPending ? { ...choice, all: true } : choice
);

export const shouldRememberAll = (resolution: BoardRepository, storedAll: boolean | undefined, focusPending: boolean): boolean => (
    focusPending && resolution.all && storedAll !== true
);

export function resolveBoardTab(options: {
    chosen: SourceBoardTab;
    hasRepository: boolean;
    repositoryStatus: BoardRepository['status'];
    trackers: {
        connected: readonly string[];
        pending: boolean;
    };
}): SourceBoardTab | null {
    const { chosen, hasRepository, repositoryStatus, trackers } = options;
    const chosenTracker = trackerOfSource(chosen);
    if (chosenTracker && trackers.connected.includes(chosenTracker)) return chosen;
    if (chosenTracker && trackers.pending) return null;
    if (hasRepository) return 'repository';
    if (repositoryStatus === 'pending' || trackers.pending) return null;
    const first = trackers.connected[0];
    return first === undefined ? null : trackerReferenceSource(first);
}

export const repositoryLabel = (repository: string, root: string): string => {
    if (repository === root) return root.split('/').filter(Boolean).pop() ?? root;
    const prefix = `${root}/`;
    return repository.startsWith(prefix) ? repository.slice(prefix.length) : repository;
};

export type PullLinkTarget = {
    panelDirectory: string;
    targetDirectory: string | null;
    requestDirectory: string;
    mobileDirectory: string;
    mobileRequestDirectory: string;
    mobileRepository: string | null;
};

export function resolvePullLinkTarget(options: {
    projectPath: string;
    repository: string | null;
    currentDirectory: string | null;
    owned: boolean;
}): PullLinkTarget {
    const { projectPath, repository, owned } = options;
    const currentDirectory = options.currentDirectory ? normalizePath(options.currentDirectory) ?? options.currentDirectory : null;
    const ownedDirectory = owned ? currentDirectory : null;
    const projectRoot = normalizePath(projectPath) ?? projectPath;
    const nested = repository ? normalizePath(repository) ?? repository : null;
    const readsNested = nested !== null && nested !== projectRoot && nested !== ownedDirectory;
    const panelDirectory = options.currentDirectory ?? projectPath;
    const target = readsNested
        ? nested
        : ownedDirectory || !currentDirectory ? null : projectRoot;
    const targetDirectory = target ? normalizeContextPanelDirectoryKey(target) : null;
    const showsOtherRepository = nested !== null && nested !== projectRoot && ownedDirectory !== null
        && ownedDirectory !== projectRoot && ownedDirectory !== nested;
    const mobileDirectory = owned && options.currentDirectory && !showsOtherRepository ? options.currentDirectory : projectPath;
    const mobileRequestDirectory = normalizePath(mobileDirectory) ?? mobileDirectory;
    return {
        panelDirectory,
        targetDirectory,
        requestDirectory: targetDirectory ?? panelDirectory,
        mobileDirectory,
        mobileRequestDirectory,
        mobileRepository: nested !== null && nested !== projectRoot && nested !== mobileRequestDirectory ? nested : null,
    };
}

export function useBoardRepository(root: string | null, choice: RepositoryChoice): BoardRepository & { retry: () => void; discoveryFailed: boolean; discoveryPending: boolean } {
    const { sourceControl } = useRuntimeAPIs();
    const acrossAvailable = Boolean(sourceControl.referencesAcross);
    const { rootIsGitRepo, nestedRepos, retry } = useFolderRepositories(root);
    const resolution = React.useMemo(
        () => resolveBoardRepository(root, rootIsGitRepo, nestedRepos, { path: choice.path, all: choice.all }, acrossAvailable),
        [acrossAvailable, choice.all, choice.path, nestedRepos, root, rootIsGitRepo],
    );
    return { ...resolution, retry, discoveryFailed: nestedRepos === null, discoveryPending: nestedRepos === undefined };
}
