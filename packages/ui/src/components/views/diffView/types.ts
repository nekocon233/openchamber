import { type PendingDiffScope } from '@/stores/useUIStore';
import { type GitStatus, type GitSubmoduleState } from '@/lib/api/types';
import { type GitPathUnavailableReason } from '@/lib/api/git-path-diff';
import { type FileDiffMetadata } from '@pierre/diffs';

export type ChangedFile = GitStatus['files'][number] & { keptDiff?: DiffData; insertions?: number; deletions?: number };

export type FileEntry = ChangedFile & {
    insertions: number;
    deletions: number;
    isNew: boolean;
};

export type DiffContextMode = 'patch' | 'full';
export type DiffData = {
    original: string;
    modified: string;
    isBinary?: boolean;
    patch?: string;
    fileDiff?: FileDiffMetadata;
    contextMode?: DiffContextMode;
    reviewHeadSha?: string | null;
    /** Set for a live working or staged diff of a submodule; its patch alone can be empty. */
    submodule?: GitSubmoduleState | null;
};
export type DiffLoadFailure =
    | { kind: 'error'; message: string }
    | { kind: 'unavailable'; reason: GitPathUnavailableReason };
export type DiffScope = 'all' | PendingDiffScope;


export type ComparisonDiffResult =
    | { status: 'loading' }
    | { status: 'ready'; data: DiffData }
    | { status: 'large'; patch: string; changedLines: number; contextMode?: DiffContextMode; versions?: { original: string; modified: string }; reviewHeadSha?: string | null }
    | { status: 'error'; message: string };
export interface DiffFindReveal {
    key: string;
    nonce: number;
}
export interface DiffViewProps {
  directory?: string | null;
    /** In editor layout navigation remains in its tool zone while details occupy a document tab. */
    fileListHost?: {
        host: HTMLElement | null;
        headerSlot?: HTMLElement | null;
        isZoneOpen: boolean;
        visible: boolean;
        onSelect: () => void;
    };
    onLeaveChanges?: () => void;
    visible?: boolean;
    hideStackedFileSidebar?: boolean;
    stackedDefaultCollapsedAll?: boolean;
    pinSelectedFileHeaderToTopOnNavigate?: boolean;
    showOpenInEditorAction?: boolean;
    diffScope?: DiffScope | null;
    onDiffScopeChange?: (scope: PendingDiffScope) => void;
    targetFilePath?: string | null;
    flushContent?: boolean;
}
