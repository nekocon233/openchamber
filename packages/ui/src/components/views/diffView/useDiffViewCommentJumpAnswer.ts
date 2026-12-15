import React from 'react';
import { useAnswerCommentJump } from '@/hooks/useReviewScopeCommentJump';
import type { GitStatus } from '@/lib/api/types';
import type { DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import type { ComparisonDiffResult, DiffScope, FileEntry } from './types';

type AnswerCommentJumpOptions = Parameters<typeof useAnswerCommentJump>[0];

interface DiffViewCommentJumpAnswerOptions {
    commentJump: AnswerCommentJumpOptions['commentJump'];
    activeDiffScope: DiffScope;
    effectiveDirectory: string | undefined;
    currentBranch: string | null;
    shownBaseMissing: boolean;
    status: GitStatus | null;
    diffHideWhitespace: boolean;
    commentOrigin: DiffCommentOrigin | undefined;
    comparisonRangeKey: string | null;
    comparison: { files: readonly unknown[] | null; error: string | null };
    prComparison: { diffUnavailable: boolean };
    selectedPr: { number: number } | null | undefined;
    allChangedFiles: readonly FileEntry[];
    comparisonDiffData: ReadonlyMap<string, ComparisonDiffResult>;
    unreviewedOnly: boolean;
    reviewedPaths: ReadonlySet<string>;
    setUnreviewedOnly: React.Dispatch<React.SetStateAction<boolean>>;
    fileFilter: { hiddenCount: number; restoreAll: () => void };
    changedFiles: readonly FileEntry[];
    handleSelectFileAndScroll: (path: string) => void;
    scrollToLocation: AnswerCommentJumpOptions['scrollToLocation'];
}

export function useDiffViewCommentJumpAnswer({
    commentJump, activeDiffScope, effectiveDirectory, currentBranch, shownBaseMissing, status, diffHideWhitespace, commentOrigin,
    comparisonRangeKey, comparison, prComparison, selectedPr, allChangedFiles, comparisonDiffData, unreviewedOnly, reviewedPaths,
    setUnreviewedOnly, fileFilter, changedFiles, handleSelectFileAndScroll, scrollToLocation,
}: DiffViewCommentJumpAnswerOptions) {
    const revealCommentFile = React.useCallback((path: string) => {
        if (unreviewedOnly && reviewedPaths.has(path)) setUnreviewedOnly(false);
        if (fileFilter.hiddenCount > 0 && !changedFiles.some((file) => file.path === path)) {
            fileFilter.restoreAll();
        }
        handleSelectFileAndScroll(path);
    }, [changedFiles, fileFilter, handleSelectFileAndScroll, reviewedPaths, unreviewedOnly]);
    const showsWholeFile = useAnswerCommentJump({
        commentJump,
        scope: activeDiffScope,
        directory: effectiveDirectory,
        branch: currentBranch,
        branchBaseMissing: shownBaseMissing,
        statusLoaded: status != null,
        hideWhitespace: diffHideWhitespace,
        commentOrigin,
        comparison: { key: comparisonRangeKey, files: comparison.files, error: comparison.error },
        withheldPullRequest: prComparison.diffUnavailable ? selectedPr?.number ?? null : null,
        changedFiles: allChangedFiles,
        filesShown: allChangedFiles.length > 0,
        comparisonEntry: (path) => comparisonDiffData.get(path),
        openComparison: () => {},
        revealFile: revealCommentFile,
        scrollToLocation,
    });
    return showsWholeFile;
}
