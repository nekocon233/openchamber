import React from 'react';
import { isWholeFileComment } from '@/components/comments';
import { useComposerDraftTarget } from '@/hooks/useComposerAddress';
import {
  useRegisterDiffScrollbarMarkers,
  type DiffCommentMarkerKind,
  type DiffCommentMarkerSpec,
  type DiffScrollbarMarkersRegistry,
} from '@/hooks/useDiffScrollbarMarkers';
import { useFrameRetry } from '@/hooks/useFrameRetry';
import type { DiffFindSide } from '@/lib/diff/diffFind';
import { diffCommentOriginKey, type DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { ChangeRequestReviewState } from '@/lib/source-control/types';
import {
  EMPTY_INLINE_COMMENT_DRAFTS,
  getInlineCommentDraftKey,
  useInlineCommentDraftStore,
} from '@/stores/useInlineCommentDraftStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { PierreDiffViewerHandle } from '../PierreDiffViewer';
import type { FileEntry } from './types';

const STACKED_JUMP_WAIT_MS = 5000;

interface UseDiffViewStackedCommentMarkersOptions {
  enabled: boolean;
  registry: DiffScrollbarMarkersRegistry;
  composerDirectory: string | null | undefined;
  changedFiles: readonly FileEntry[];
  fileSectionRefs: React.RefObject<Map<string, HTMLDivElement | null>>;
  diffScrollRef: React.RefObject<HTMLElement | null>;
  viewersRef: React.RefObject<Map<string, PierreDiffViewerHandle>>;
  reviewState: ChangeRequestReviewState | null | undefined;
  commentOrigin: DiffCommentOrigin | undefined;
  expandStackedFile: (path: string) => void;
  revealLargeFile: (path: string) => void;
  scrollToFile: (path: string) => boolean;
}

export function useDiffViewStackedCommentMarkers({
  enabled,
  registry,
  composerDirectory,
  changedFiles,
  fileSectionRefs,
  diffScrollRef,
  viewersRef,
  reviewState,
  commentOrigin,
  expandStackedFile,
  revealLargeFile,
  scrollToFile,
}: UseDiffViewStackedCommentMarkersOptions) {
  const sourceId = React.useId();
  const frameRetry = useFrameRetry();
  const originKey = diffCommentOriginKey(commentOrigin);

  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const sessionDirectory = useSessionUIStore(
    React.useCallback(
      (state) => (currentSessionId ? state.getDirectoryForSession(currentSessionId) : null),
      [currentSessionId],
    ),
  );
  const target = useComposerDraftTarget(sessionDirectory ?? composerDirectory ?? null);
  const targetKey = enabled && target
    ? getInlineCommentDraftKey(getRuntimeKey(), target.directory, target.sessionKey)
    : null;
  const sessionDrafts = useInlineCommentDraftStore(
    React.useCallback(
      (state) => (targetKey ? state.drafts[targetKey] ?? EMPTY_INLINE_COMMENT_DRAFTS : EMPTY_INLINE_COMMENT_DRAFTS),
      [targetKey],
    ),
  );

  const jumpToStackedComment = React.useCallback((filePath: string, lineNumber: number, side: DiffFindSide) => {
    frameRetry.cancel();
    expandStackedFile(filePath);
    revealLargeFile(filePath);
    scrollToFile(filePath);

    const existing = viewersRef.current.get(filePath);
    if (existing?.scrollToLine({ lineNumber, side, align: 'center' })) return;

    frameRetry.start({
      step: () => Boolean(viewersRef.current.get(filePath)?.scrollToLine({ lineNumber, side, align: 'center' })),
      maxWaitMs: STACKED_JUMP_WAIT_MS,
      cancelOnElement: diffScrollRef.current,
    });
  }, [diffScrollRef, expandStackedFile, frameRetry, revealLargeFile, scrollToFile, viewersRef]);

  const measureSectionTop = React.useCallback((
    filePath: string,
    scrollRoot: HTMLElement,
    scrollRootRect: DOMRect,
  ): number | null => {
    const section = fileSectionRefs.current.get(filePath);
    if (!section || !section.isConnected) return null;
    const rect = section.getBoundingClientRect();
    if (rect.height <= 0 && rect.width <= 0) return null;
    return rect.top - scrollRootRect.top + scrollRoot.scrollTop + Math.min(rect.height / 2, 18);
  }, [fileSectionRefs]);

  const visiblePaths = React.useMemo(
    () => new Set(changedFiles.map((file) => file.path)),
    [changedFiles],
  );

  const entries = React.useMemo<DiffCommentMarkerSpec[]>(() => {
    if (!enabled || visiblePaths.size === 0) return [];
    const next: DiffCommentMarkerSpec[] = [];

    for (const draft of sessionDrafts) {
      if (draft.source !== 'diff' || isWholeFileComment(draft)) continue;
      if (diffCommentOriginKey(draft.origin) !== originKey) continue;
      if (!visiblePaths.has(draft.fileLabel) || !Number.isFinite(draft.endLine)) continue;
      const lineNumber = Math.max(1, Math.floor(draft.endLine));
      const side: DiffFindSide = draft.side === 'original' ? 'deletions' : 'additions';
      next.push({
        id: `${sourceId}:draft:${draft.id}`,
        kind: 'inline-draft',
        lineNumber,
        filePath: draft.fileLabel,
        fallbackForFile: draft.fileLabel,
        measureTop: (scrollRoot, scrollRootRect) => measureSectionTop(draft.fileLabel, scrollRoot, scrollRootRect),
        jump: () => jumpToStackedComment(draft.fileLabel, lineNumber, side),
      });
    }

    if (reviewState) {
      for (const thread of reviewState.threads) {
        if (thread.line === null || !visiblePaths.has(thread.path)) continue;
        const side: DiffFindSide = thread.side === 'old' ? 'deletions' : 'additions';
        const lineNumber = thread.line;
        const kind: DiffCommentMarkerKind = thread.resolved ? 'review-thread-resolved' : 'review-thread';
        next.push({
          id: `${sourceId}:thread:${thread.id}`,
          kind,
          lineNumber,
          filePath: thread.path,
          fallbackForFile: thread.path,
          measureTop: (scrollRoot, scrollRootRect) => measureSectionTop(thread.path, scrollRoot, scrollRootRect),
          jump: () => jumpToStackedComment(thread.path, lineNumber, side),
        });
      }

      for (const comment of reviewState.draft?.comments ?? []) {
        if (comment.line === null || !visiblePaths.has(comment.path)) continue;
        const side: DiffFindSide = comment.side === 'old' ? 'deletions' : 'additions';
        const lineNumber = comment.line;
        next.push({
          id: `${sourceId}:review-draft:${comment.id}`,
          kind: 'review-draft',
          lineNumber,
          filePath: comment.path,
          fallbackForFile: comment.path,
          measureTop: (scrollRoot, scrollRootRect) => measureSectionTop(comment.path, scrollRoot, scrollRootRect),
          jump: () => jumpToStackedComment(comment.path, lineNumber, side),
        });
      }
    }

    return next;
  }, [enabled, jumpToStackedComment, measureSectionTop, originKey, reviewState, sessionDrafts, sourceId, visiblePaths]);

  useRegisterDiffScrollbarMarkers(registry, sourceId, entries, { enabled });
}
