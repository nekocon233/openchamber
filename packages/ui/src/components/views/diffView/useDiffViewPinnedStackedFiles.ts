import React from 'react';
import { isFindRevealFor } from './diffData';
import type { DiffFindReveal, FileEntry } from './types';

interface DiffViewPinnedStackedFilesOptions {
    pinnedStackedTarget: string | null;
    diffFind: { isOpen: boolean };
    findReveal: DiffFindReveal | null;
    changedFiles: readonly FileEntry[];
}

export function useDiffViewPinnedStackedFiles({ pinnedStackedTarget, diffFind, findReveal, changedFiles }: DiffViewPinnedStackedFilesOptions) {
    const pinnedStackedFiles = React.useMemo(() => {
        const paths = new Set<string>();
        if (pinnedStackedTarget) paths.add(pinnedStackedTarget);
        if (diffFind.isOpen && findReveal) {
            const file = changedFiles.find(({ path }) => isFindRevealFor(path, findReveal.key));
            if (file) paths.add(file.path);
        }
        return paths;
    }, [changedFiles, diffFind.isOpen, findReveal, pinnedStackedTarget]);
    return pinnedStackedFiles;
}
