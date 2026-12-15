import React from 'react';
import { findDiffScrollAnchor, type DiffScrollAnchor } from '../diffScrollAnchor';

interface DiffViewScrollRefsOptions {
    setPinnedStackedTarget: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useDiffViewScrollRefs({ setPinnedStackedTarget }: DiffViewScrollRefsOptions) {
    const diffScrollRef = React.useRef<HTMLElement | null>(null);
    const diffContentRef = React.useRef<HTMLDivElement | null>(null);
    const diffRootRef = React.useRef<HTMLDivElement | null>(null);
    const fileSectionRefs = React.useRef(new Map<string, HTMLDivElement | null>());
    const stackedRowRefs = React.useRef(new Map<string, HTMLDivElement>());
    const registerStackedRow = React.useCallback((path: string, node: HTMLDivElement | null) => {
        if (node) stackedRowRefs.current.set(path, node);
        else stackedRowRefs.current.delete(path);
    }, []);
    const getFileSection = React.useCallback(
        (path: string) => stackedRowRefs.current.get(path) ?? fileSectionRefs.current.get(path),
        [],
    );
    const pendingScrollTargetRef = React.useRef<string | null>(null);
    const pendingScrollFrameRef = React.useRef<number | null>(null);
    const shouldPinAfterAlignRef = React.useRef(false);
    const lastScrollAnchorRef = React.useRef<DiffScrollAnchor | null>(null);
    const pendingScrollAnchorRestoreRef = React.useRef<DiffScrollAnchor | null>(null);
    const captureScrollAnchor = React.useCallback((): DiffScrollAnchor | null => {
        const scrollRoot = diffScrollRef.current;
        if (!scrollRoot) return null;
        const rootTop = scrollRoot.getBoundingClientRect().top;
        const stack = scrollRoot.querySelector('[data-stacked-diff-rows]');
        if (stack && stackedRowRefs.current.size) {
            let low = 0;
            let high = stack.children.length - 1;
            while (low < high) {
                const middle = Math.ceil((low + high) / 2);
                if (stack.children[middle].getBoundingClientRect().top <= rootTop) low = middle;
                else high = middle - 1;
            }
            const row = stack.children[low];
            const path = row?.getAttribute('data-stacked-diff-path');
            if (path) return { path, topOffset: row.getBoundingClientRect().top - rootTop };
        }
        const sections: Array<{ path: string; top: number }> = [];
        for (const [path, node] of fileSectionRefs.current) {
            if (node) sections.push({ path, top: node.getBoundingClientRect().top });
        }
        return findDiffScrollAnchor(rootTop, sections);
    }, []);
    const cancelPendingScrollAlignment = React.useCallback(() => {
        pendingScrollTargetRef.current = null;
        shouldPinAfterAlignRef.current = false;
        setPinnedStackedTarget(null);
        if (pendingScrollFrameRef.current !== null) {
            window.cancelAnimationFrame(pendingScrollFrameRef.current);
            pendingScrollFrameRef.current = null;
        }
    }, []);
    return {
        diffScrollRef, diffContentRef, diffRootRef, fileSectionRefs, registerStackedRow, getFileSection, pendingScrollTargetRef,
        pendingScrollFrameRef, shouldPinAfterAlignRef, lastScrollAnchorRef, pendingScrollAnchorRestoreRef, captureScrollAnchor,
        cancelPendingScrollAlignment,
    };
}
