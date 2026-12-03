import { useEffect, useRef } from 'react';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useOpenSourceBoardPull, type PullLinkProps } from '@/components/sourceBoard/useOpenSourceBoardPull';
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
    const opened = useRef<BoardFocus>(null);
    useEffect(() => {
        if (!mobile || !isHostedMobileWeb() || !focus || opened.current === focus || !links?.currentDirectory
            || !links.onLeave || links.context.provider !== 'github' || links.context.linked || diffServing !== 'served') return;
        const pending = useSourceBoardStore.getState().repositoryFocus;
        if (pending && pending !== focus) return;
        opened.current = focus;
        openPull('diff', {
            ...links,
            returnTo: { workspaceDirectory: links.currentDirectory, tab: 'project', showList: true, returnToConversation: true },
            onLeave: () => {
                onDismiss();
                links.onLeave?.();
            },
        });
    }, [diffServing, focus, links, mobile, onDismiss, openPull]);
}
