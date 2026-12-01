import * as React from 'react';
import type { ProjectEntry } from '@/lib/api/types';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { useSourceBoardStore } from '@/stores/useSourceBoardStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useLinkRepository } from './useLinkRepository';

export function useBoardLinkProject(projects: ProjectEntry[], chosenProjectId: string | null, activeProjectId: string | null, onScreen: boolean) {
    const pendingRepositoryFocus = useSourceBoardStore(state => state.repositoryFocus);
    const worktrees = useSessionUIStore(state => state.availableWorktreesByProject);
    const chosen = projects.find(project => project.id === chosenProjectId)
        ?? projects.find(project => project.id === activeProjectId)
        ?? projects[0]
        ?? null;
    const sourcePath = projects.find(project => project.id === pendingRepositoryFocus?.projectId)?.path;
    const linkRepository = useLinkRepository(sourcePath ?? '', pendingRepositoryFocus?.query ?? '', {
        enabled: Boolean(onScreen && sourcePath && pendingRepositoryFocus),
        searchProjects: true,
    });
    const destination = linkRepository.owned ? resolveProjectForSessionDirectory(projects, worktrees, linkRepository.directory) : null;
    React.useEffect(() => {
        if (!pendingRepositoryFocus || !destination || destination.id === chosenProjectId) return;
        const board = useSourceBoardStore.getState();
        if (board.repositoryFocus === pendingRepositoryFocus) board.update({ projectId: destination.id });
    }, [chosenProjectId, destination, pendingRepositoryFocus]);

    return { project: destination ?? chosen, pendingRepositoryFocus, linkDiscovery: linkRepository.status === 'ready' ? null : linkRepository };
}
