import * as React from 'react';
import { LIST_ROUTE, type ChangesMode, type ChangesNavigation } from '@/hooks/useMobileChangesNavigation';
import type { PullRequestSource } from '@/lib/diff/pullRequestDiff';
import { pullRequestNavigationKey, usePullRequestSelectionStore, type PullRequestReviewTab } from '@/stores/usePullRequestSelectionStore';

type PendingTab = {
  ownerKey: string;
  owner: string;
  repo: string;
  number: number;
  tab: PullRequestReviewTab;
};

const matchesPull = (pending: PendingTab, ownerKey: string, selectedPr: PullRequestSource | null) => Boolean(
  selectedPr?.sourceRepo
  && pending.ownerKey === ownerKey
  && pending.number === selectedPr.number
  && pending.owner === selectedPr.sourceRepo.owner.toLowerCase()
  && pending.repo === selectedPr.sourceRepo.repo.toLowerCase(),
);

export function useMobilePrReviewTab({
  ownerKey,
  rootDirectory,
  runtimeKey,
  requestedPr,
  mode,
  visible,
  selectedPr,
  reviewReady,
  comparisonKey,
  commentJumpNonce,
  setNavigation,
}: {
  ownerKey: string;
  rootDirectory: string;
  runtimeKey: string;
  requestedPr: PullRequestSource | undefined;
  mode: ChangesMode;
  visible: boolean;
  selectedPr: PullRequestSource | null;
  reviewReady: boolean;
  comparisonKey: string | null;
  commentJumpNonce: number;
  setNavigation: React.Dispatch<React.SetStateAction<ChangesNavigation>>;
}) {
  const [tabEntry, setTabEntry] = React.useState<{ scopeKey: string; tab: PullRequestReviewTab } | null>(null);
  const [pending, setPending] = React.useState<PendingTab | null>(null);
  const previousModeRef = React.useRef(mode);
  const previousOwnerKeyRef = React.useRef(ownerKey);
  const lastCommentJumpNonceRef = React.useRef(commentJumpNonce);

  React.useEffect(() => {
    const leftPrMode = previousModeRef.current === 'pr' && mode !== 'pr';
    const switchedOwner = previousOwnerKeyRef.current !== ownerKey;
    previousModeRef.current = mode;
    previousOwnerKeyRef.current = ownerKey;
    if (leftPrMode || switchedOwner) {
      setPending(null);
      setTabEntry(null);
    } else if (!visible) {
      setPending(null);
    }
  }, [mode, ownerKey, visible]);

  React.useEffect(() => {
    if (!requestedPr) return;
    const target = rootDirectory
      ? usePullRequestSelectionStore.getState().diffReturnTargets.get(pullRequestNavigationKey(runtimeKey, rootDirectory))
      : undefined;
    const initialTab = target?.source === requestedPr ? target.initialTab : undefined;
    if (initialTab && requestedPr.sourceRepo) {
      setPending({
        ownerKey,
        owner: requestedPr.sourceRepo.owner.toLowerCase(),
        repo: requestedPr.sourceRepo.repo.toLowerCase(),
        number: requestedPr.number,
        tab: initialTab,
      });
    } else {
      setPending(null);
      setTabEntry(null);
    }
    setNavigation((current) => (current.ownerKey === ownerKey && current.mode === 'pr' && current.route.type !== 'walkthrough'
      ? current
      : { ownerKey, mode: 'pr', route: LIST_ROUTE }));
  }, [ownerKey, requestedPr, rootDirectory, runtimeKey, setNavigation]);

  React.useEffect(() => {
    if (commentJumpNonce !== lastCommentJumpNonceRef.current) {
      lastCommentJumpNonceRef.current = commentJumpNonce;
      setPending(null);
      setTabEntry(comparisonKey ? { scopeKey: comparisonKey, tab: 'diff' } : null);
      return;
    }
    if (!pending || !visible || mode !== 'pr' || !reviewReady || !comparisonKey || !selectedPr?.sourceRepo) return;
    if (matchesPull(pending, ownerKey, selectedPr)) {
      setTabEntry({ scopeKey: comparisonKey, tab: pending.tab });
      setPending(null);
    } else if (pending.ownerKey === ownerKey && !requestedPr) {
      setPending(null);
    }
  }, [commentJumpNonce, comparisonKey, mode, ownerKey, pending, requestedPr, reviewReady, selectedPr, visible]);

  const setActiveTab = React.useCallback((tab: PullRequestReviewTab) => {
    setPending(null);
    if (comparisonKey) setTabEntry({ scopeKey: comparisonKey, tab });
  }, [comparisonKey]);

  const clearPendingTab = React.useCallback(() => {
    setPending(null);
  }, []);

  const commentJumping = commentJumpNonce !== lastCommentJumpNonceRef.current;
  const activeTab: PullRequestReviewTab = commentJumping
    ? 'diff'
    : pending && visible && mode === 'pr' && reviewReady && matchesPull(pending, ownerKey, selectedPr)
      ? pending.tab
      : comparisonKey && tabEntry?.scopeKey === comparisonKey
        ? tabEntry.tab
        : 'diff';

  return { activeTab, setActiveTab, clearPendingTab };
}
