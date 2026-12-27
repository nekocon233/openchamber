import type { WalkthroughTarget } from '@/lib/walkthrough/types';
import type { DiffScope } from './types';

export function localWalkthroughTarget(
    activeDiffScope: DiffScope,
    selectedCommitHash: string | null | undefined,
    qualifiedBranchBase: string | null | undefined,
    currentBranch: string | null | undefined,
): WalkthroughTarget {
    return {
        source: activeDiffScope === 'commit' && selectedCommitHash ? {
            kind: 'commit', hash: selectedCommitHash,
        } : activeDiffScope === 'branch' && qualifiedBranchBase && currentBranch ? {
            kind: 'branch', baseRef: qualifiedBranchBase, headRef: currentBranch,
        } : {
            kind: 'working-tree',
            scope: activeDiffScope === 'staged' || activeDiffScope === 'working' ? activeDiffScope : 'all',
        },
    };
}
