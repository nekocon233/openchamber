import React from 'react';
import type { FileEntry } from './types';

interface DiffViewDisplayFileResetOptions {
    contentReady: boolean;
    displayFile: string | null;
    changedFiles: FileEntry[];
    setDisplayFile: React.Dispatch<React.SetStateAction<string | null>>;
    setDisplayFileStaged: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useDiffViewDisplayFileReset({ contentReady, displayFile, changedFiles, setDisplayFile, setDisplayFileStaged }: DiffViewDisplayFileResetOptions) {
    React.useEffect(() => {
        if (!contentReady || !displayFile) {
            return;
        }
        const stillExists = changedFiles.some((file) => file.path === displayFile);
        if (!stillExists) {
            setDisplayFile(null);
            setDisplayFileStaged(false);
        }
    }, [changedFiles, contentReady, displayFile, setDisplayFile, setDisplayFileStaged]);
}
