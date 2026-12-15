import React from 'react';
import { useDiffScrollbarMarkers } from '@/hooks/useDiffScrollbarMarkers';
import type { DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import type { PierreDiffViewerHandle } from '../PierreDiffViewer';
import { useDiffViewStackedCommentMarkers } from './useDiffViewStackedCommentMarkers';
import type { DiffScope, FileEntry } from './types';

type StackedCommentMarkersOptions = Parameters<typeof useDiffViewStackedCommentMarkers>[0];

interface DiffViewScrollbarMarkersOptions {
    diffScrollRef: React.RefObject<HTMLElement | null>;
    visible: boolean;
    isTreeMode: boolean;
    registerViewerRef: (path: string, handle: PierreDiffViewerHandle | null) => void;
    registerSectionRef: (path: string, node: HTMLDivElement | null) => void;
    diffOwner: string | null;
    activeDiffScope: DiffScope;
    commentOrigin: DiffCommentOrigin | undefined;
    panelDirectory: StackedCommentMarkersOptions['composerDirectory'];
    visibleFiles: readonly FileEntry[];
    fileSectionRefs: React.RefObject<Map<string, HTMLDivElement | null>>;
    changeRequestReview: { state?: StackedCommentMarkersOptions['reviewState'] } | null | undefined;
    expandStackedFile: (path: string) => void;
    revealStackedFindFile: (path: string) => void;
}

export function useDiffViewScrollbarMarkers({
    diffScrollRef, visible, isTreeMode, registerViewerRef, registerSectionRef, diffOwner, activeDiffScope, commentOrigin, panelDirectory,
    visibleFiles, fileSectionRefs, changeRequestReview, expandStackedFile, revealStackedFindFile,
}: DiffViewScrollbarMarkersOptions) {
    const { registry: scrollbarMarkersRegistry, source: scrollbarMarkersSource } = useDiffScrollbarMarkers(diffScrollRef, {
        enabled: visible,
        includeFilePath: !isTreeMode,
    });
    const viewersRef = React.useRef(new Map<string, PierreDiffViewerHandle>());
    const handleRegisterViewerRef = React.useCallback((path: string, handle: PierreDiffViewerHandle | null) => {
        if (handle) viewersRef.current.set(path, handle);
        else viewersRef.current.delete(path);
        registerViewerRef(path, handle);
    }, [registerViewerRef]);
    const handleRegisterSectionRef = React.useCallback((path: string, node: HTMLDivElement | null) => {
        registerSectionRef(path, node);
        if (node) scrollbarMarkersRegistry.notifyLayout();
    }, [registerSectionRef, scrollbarMarkersRegistry]);
    const [commentRevealLarge, setCommentRevealLarge] = React.useState<{ owner: string | null; path: string; nonce: number } | null>(null);
    const revealLargeFileForComment = React.useCallback((path: string) => {
        setCommentRevealLarge((previous) => ({ owner: diffOwner, path, nonce: (previous?.nonce ?? 0) + 1 }));
    }, [diffOwner]);
    const stackedCommentOrigin = activeDiffScope === 'branch' || activeDiffScope === 'commit' || activeDiffScope === 'pr'
        ? commentOrigin
        : undefined;
    useDiffViewStackedCommentMarkers({
        enabled: visible && !isTreeMode,
        registry: scrollbarMarkersRegistry,
        composerDirectory: panelDirectory,
        changedFiles: visibleFiles,
        fileSectionRefs,
        diffScrollRef,
        viewersRef,
        reviewState: changeRequestReview?.state,
        commentOrigin: stackedCommentOrigin,
        expandStackedFile,
        revealLargeFile: revealLargeFileForComment,
        scrollToFile: revealStackedFindFile,
    });
    return { scrollbarMarkersRegistry, scrollbarMarkersSource, handleRegisterViewerRef, handleRegisterSectionRef, commentRevealLarge };
}
