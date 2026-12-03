import { useEffect, useRef } from 'react';
import { useOpenSourceBoardPull, type PullLinkProps } from '@/components/sourceBoard/useOpenSourceBoardPull';
import { useChangeRequestDiffServing } from '@/lib/source-control/providers/registry';
import type { PullRequestOpenRequest } from '@/stores/usePullRequestSelectionStore';
import { useUIStore } from '@/stores/useUIStore';

export function useOpenLinkedPullReview(request: PullRequestOpenRequest, links: PullLinkProps | null, onBack: () => void) {
    const openPull = useOpenSourceBoardPull();
    const diffServing = useChangeRequestDiffServing(links?.context.provider);
    const openedReview = useRef<PullRequestOpenRequest | null>(null);
    useEffect(() => {
        const ui = useUIStore.getState();
        if (!request.openReview || !links?.returnTo || diffServing !== 'served' || openedReview.current === request
            || ui.workspaceLayout !== 'editor' || ui.isMobile) return;
        openedReview.current = request;
        openPull('diff', { ...links, returnTo: { ...links.returnTo, showList: true } });
        onBack();
    }, [diffServing, links, onBack, openPull, request]);
}
