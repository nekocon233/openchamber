import React from 'react';
import type { GitComparisonFile } from '@/hooks/useGitComparison';
import type { GitStatus } from '@/lib/api/types';
import { useDiffReviewedFiles } from './useDiffReviewedFiles';
import type { DiffData, DiffScope, FileEntry } from './types';

interface DiffViewReviewFilterOptions {
    activeDiffScope: DiffScope;
    turnDiffLoaded: boolean;
    comparison: { files: ReadonlyArray<GitComparisonFile> | null };
    status: GitStatus | null;
    stackedDefaultCollapsedAll: boolean;
    expandStackedFile: (path: string) => void;
    runtimeKey: string;
    effectiveDirectory: string | null | undefined;
    allChangedFiles: FileEntry[];
    qualifiedBranchBase?: string | null;
    currentBranch?: string | null;
    selectedCommitHash?: string | null;
    selectedPr?: { number: number; sourceRepo?: { owner: string; repo: string } } | null;
    turnSessionId?: string | null;
    turnId?: string;
    lastTurnDiffData?: ReadonlyMap<string, DiffData>;
    changedFiles: FileEntry[];
    unreviewedOnly: boolean;
    setUnreviewedOnly: React.Dispatch<React.SetStateAction<boolean>>;
    reviewRevealPath: string | null;
    setReviewRevealPath: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useDiffViewReviewFilter({
    activeDiffScope, turnDiffLoaded, comparison, status, stackedDefaultCollapsedAll, expandStackedFile, runtimeKey, effectiveDirectory,
    allChangedFiles, qualifiedBranchBase, currentBranch, selectedCommitHash, selectedPr, turnSessionId, turnId, lastTurnDiffData,
    changedFiles, unreviewedOnly, setUnreviewedOnly, reviewRevealPath, setReviewRevealPath,
}: DiffViewReviewFilterOptions) {
    const filesReady = activeDiffScope === 'turn'
        ? turnDiffLoaded
        : activeDiffScope === 'branch' || activeDiffScope === 'commit' || activeDiffScope === 'pr'
            ? comparison.files !== null
            : status !== null;
    const handleAutoUnreviewed = React.useCallback((paths: string[]) => {
        if (stackedDefaultCollapsedAll) return;
        for (const path of paths) {
            expandStackedFile(path);
        }
    }, [expandStackedFile, stackedDefaultCollapsedAll]);
    const handleReviewedChangeRef = React.useRef<(path: string, reviewed: boolean) => void>(() => {});
    const handleReviewedChange = React.useCallback((path: string, reviewed: boolean) => {
        handleReviewedChangeRef.current(path, reviewed);
    }, []);
    const { reviewedPaths, toggleReviewed } = useDiffReviewedFiles({
        runtimeKey,
        directory: effectiveDirectory,
        activeDiffScope,
        changedFiles: allChangedFiles,
        filesReady,
        qualifiedBranchBase,
        currentBranch,
        selectedCommitHash,
        selectedPr,
        turnSessionId,
        turnId,
        comparisonFiles: comparison.files,
        lastTurnDiffData,
        onAutoUnreviewed: handleAutoUnreviewed,
        onReviewedChange: handleReviewedChange,
    });
    const visibleFiles = React.useMemo(
        () => unreviewedOnly ? changedFiles.filter((file) => !reviewedPaths.has(file.path)) : changedFiles,
        [changedFiles, reviewedPaths, unreviewedOnly],
    );
    const reviewedVisibleCount = React.useMemo(
        () => changedFiles.reduce((count, file) => count + (reviewedPaths.has(file.path) ? 1 : 0), 0),
        [changedFiles, reviewedPaths],
    );
    const expandRequestedFile = React.useCallback((path: string) => {
        setReviewRevealPath(path);
        expandStackedFile(path);
    }, [expandStackedFile]);
    if (reviewRevealPath && filesReady) {
        if (reviewedPaths.has(reviewRevealPath)) setUnreviewedOnly(false);
        setReviewRevealPath(null);
    }
    return { handleReviewedChangeRef, reviewedPaths, toggleReviewed, visibleFiles, reviewedVisibleCount, expandRequestedFile };
}
