import { useEffect, useRef } from 'react';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useRepositoryReadContext } from '@/components/references/referenceSources';
import { useOpenSourceBoardPull, type PullLinkProps } from '@/components/sourceBoard/useOpenSourceBoardPull';
import { normalizePath } from '@/lib/pathNormalization';
import { isHostedMobileWeb } from '@/lib/runtimeSurface';
import { useChangeRequestDiffServing } from '@/lib/source-control/providers/registry';
import type { PullRequestOpenRequest } from '@/stores/usePullRequestSelectionStore';
import { useSourceBoardStore } from '@/stores/useSourceBoardStore';
import { useUIStore } from '@/stores/useUIStore';

export function useOpenLinkedPullReview(request: PullRequestOpenRequest, links: PullLinkProps | null, onBack: () => void) {
    const mobile = useMobileAppActions();
    const openPull = useOpenSourceBoardPull();
    const diffServing = useChangeRequestDiffServing(links?.context.provider);
    const openedReview = useRef<PullRequestOpenRequest | null>(null);
    useEffect(() => {
        const ui = useUIStore.getState();
        const opensReview = mobile ? isHostedMobileWeb() : ui.workspaceLayout === 'editor' && !ui.isMobile;
        if (!request.openReview || !links?.returnTo || diffServing !== 'served' || openedReview.current === request || !opensReview) return;
        openedReview.current = request;
        openPull('diff', { ...links, returnTo: { ...links.returnTo, showList: true } });
        onBack();
    }, [diffServing, links, mobile, onBack, openPull, request]);
}

type BoardFocus = ReturnType<typeof useSourceBoardStore.getState>['repositoryFocus'];

export function useOpenFocusedMobilePullReview(focus: BoardFocus, links: PullLinkProps | null, onDismiss: () => void) {
    const mobile = useMobileAppActions();
    const openPull = useOpenSourceBoardPull();
    const diffServing = useChangeRequestDiffServing(links?.context.provider);
    const projectPath = links ? normalizePath(links.project.path) : null;
    const repositoryPath = links?.repository ? normalizePath(links.repository) : null;
    const currentPath = links?.currentDirectory ? normalizePath(links.currentDirectory) : null;
    const isWorktree = Boolean(
        mobile && isHostedMobileWeb() && focus && links?.currentDirectory && projectPath && currentPath
        && currentPath !== projectPath && repositoryPath === projectPath
        && links.projectOwnsDirectory(links.currentDirectory),
    );
    const worktreeContext = useRepositoryReadContext(isWorktree ? links?.currentDirectory ?? null : null);
    const opened = useRef<BoardFocus>(null);
    useEffect(() => {
        if (!mobile || !isHostedMobileWeb() || !focus || opened.current === focus || !links?.currentDirectory
            || !links.onLeave || links.context.provider !== 'github' || links.context.linked || diffServing !== 'served') return;
        if (isWorktree && worktreeContext === null) return;
        const pending = useSourceBoardStore.getState().repositoryFocus;
        if (pending && pending !== focus) return;
        const context = isWorktree && worktreeContext && worktreeContext !== 'missing'
            && worktreeContext.provider === links.context.provider
            && worktreeContext.instance === links.context.instance
            && worktreeContext.accountId === links.context.accountId
            && worktreeContext.repositoryId === links.context.repositoryId
            ? worktreeContext
            : links.context;
        opened.current = focus;
        openPull('diff', {
            ...links,
            context,
            returnTo: { workspaceDirectory: links.currentDirectory, tab: 'project', showList: true, returnToConversation: true },
            initialTab: 'overview',
            onLeave: () => {
                onDismiss();
                links.onLeave?.();
            },
        });
    }, [diffServing, focus, isWorktree, links, mobile, onDismiss, openPull, worktreeContext]);
}
