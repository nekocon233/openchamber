import { useCallback, useId, useMemo, useRef, type RefObject } from 'react';
import {
  VirtualizedFileDiff,
  type FileDiff as PierreFileDiff,
  type FileDiffMetadata,
} from '@pierre/diffs';
import { toPierreAnnotationId, type ReviewLineItem } from '@/components/comments';
import {
  useDiffScrollbarMarkersRegistry,
  useRegisterDiffScrollbarMarkers,
  type DiffCommentMarkerKind,
  type DiffCommentMarkerSpec,
} from '@/hooks/useDiffScrollbarMarkers';
import { useFrameRetry } from '@/hooks/useFrameRetry';
import type { DiffFindSide } from '@/lib/diff/diffFind';
import type { InlineCommentDraft } from '@/stores/useInlineCommentDraftStore';
import { getDiffShadowRoot } from './diffDom';
import { isWithinHunk, rowMatchesSide } from './findHighlights';
import type { DiffAnnotation } from './types';

const COMMENT_JUMP_WAIT_MS = 3000;

interface DiffCommentMarkersInput {
  enableComments: boolean;
  fileName: string | undefined;
  fileDiff: FileDiffMetadata | undefined;
  fileDrafts: readonly InlineCommentDraft[];
  editingDraftId: string | null;
  reviewItems: readonly ReviewLineItem[];
  diffInstanceRef: RefObject<PierreFileDiff<DiffAnnotation> | null>;
  diffContainerRef: RefObject<HTMLDivElement | null>;
  commentHostsRef: RefObject<Map<string, HTMLDivElement>>;
  scrollToLine: (target: { lineNumber: number; side: DiffFindSide; align?: 'start' | 'center' }) => boolean;
}

const findScrollRoot = (container: HTMLElement | null): HTMLElement | null => {
  const root = container?.closest('[data-diff-virtual-root]');
  return root instanceof HTMLElement ? root : null;
};

export const useDiffCommentMarkers = ({
  enableComments,
  fileName,
  fileDiff,
  fileDrafts,
  editingDraftId,
  reviewItems,
  diffInstanceRef,
  diffContainerRef,
  commentHostsRef,
  scrollToLine,
}: DiffCommentMarkersInput) => {
  const registry = useDiffScrollbarMarkersRegistry();
  const sourceId = useId();
  const frameRetry = useFrameRetry();
  const fileDiffRef = useRef(fileDiff);
  fileDiffRef.current = fileDiff;
  const scrollToLineRef = useRef(scrollToLine);
  scrollToLineRef.current = scrollToLine;
  const lastHeightRef = useRef(-1);

  const tryScrollToComment = useCallback((lineNumber: number, side: DiffFindSide, annotationId: string): boolean => {
    const hostEl = commentHostsRef.current.get(annotationId);
    if (hostEl?.isConnected) {
      const rect = hostEl.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        if (scrollToLineRef.current({ lineNumber, side, align: 'center' })) return true;
        hostEl.scrollIntoView({ block: 'center', inline: 'nearest' });
        return true;
      }
    }

    return scrollToLineRef.current({ lineNumber, side, align: 'center' });
  }, [commentHostsRef]);

  const jumpToLine = useCallback((lineNumber: number, side: DiffFindSide, annotationId: string) => {
    frameRetry.cancel();
    if (tryScrollToComment(lineNumber, side, annotationId)) return;

    const instance = diffInstanceRef.current;
    const resolvedDiff = fileDiffRef.current ?? instance?.fileDiff;
    if (resolvedDiff?.isPartial && !isWithinHunk(resolvedDiff, lineNumber, side)) return;

    frameRetry.start({
      step: () => tryScrollToComment(lineNumber, side, annotationId),
      maxWaitMs: COMMENT_JUMP_WAIT_MS,
      cancelOnElement: findScrollRoot(diffContainerRef.current),
    });
  }, [diffContainerRef, diffInstanceRef, frameRetry, tryScrollToComment]);

  const measureLineTop = useCallback((
    lineNumber: number,
    side: DiffFindSide,
    annotationId: string,
    scrollRoot: HTMLElement,
    scrollRootRect: DOMRect,
  ): number | null => {
    const hostEl = commentHostsRef.current.get(annotationId);
    if (hostEl?.isConnected) {
      const rect = hostEl.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        return rect.top - scrollRootRect.top + scrollRoot.scrollTop + Math.min(rect.height / 2, 24);
      }
    }

    const container = diffContainerRef.current;
    if (!container) return null;

    const shadowRoot = getDiffShadowRoot(container);
    if (shadowRoot) {
      for (const row of shadowRoot.querySelectorAll(`[data-line="${lineNumber}"]`)) {
        if (!(row instanceof HTMLElement) || !rowMatchesSide(row, side)) continue;
        const rect = row.getBoundingClientRect();
        if (rect.height > 0 || rect.width > 0) {
          return rect.top - scrollRootRect.top + scrollRoot.scrollTop + rect.height / 2;
        }
      }
    }

    const instance = diffInstanceRef.current;
    if (!(instance instanceof VirtualizedFileDiff)) return null;
    const resolvedDiff = fileDiffRef.current ?? instance.fileDiff;
    if (resolvedDiff?.isPartial && !isWithinHunk(resolvedDiff, lineNumber, side)) {
      return null;
    }
    const position = instance.getLinePosition(lineNumber, side);
    if (!position) return null;
    const diffHost = container.querySelector('diffs-container') ?? container;
    const hostTop = diffHost.getBoundingClientRect().top - scrollRootRect.top + scrollRoot.scrollTop;
    return hostTop + position.top + position.height / 2;
  }, [commentHostsRef, diffContainerRef, diffInstanceRef]);

  const entries = useMemo<DiffCommentMarkerSpec[]>(() => {
    if (!enableComments || !registry) return [];
    const next: DiffCommentMarkerSpec[] = [];

    for (const draft of fileDrafts) {
      if (!Number.isFinite(draft.endLine)) continue;
      const lineNumber = Math.max(1, Math.floor(draft.endLine));
      const side: DiffFindSide = draft.side === 'original' ? 'deletions' : 'additions';
      const annotationId = toPierreAnnotationId({ type: draft.id === editingDraftId ? 'edit' : 'saved', draft });
      next.push({
        id: `${sourceId}:draft:${draft.id}`,
        kind: 'inline-draft',
        lineNumber,
        filePath: fileName,
        measureTop: (scrollRoot, scrollRootRect) => measureLineTop(lineNumber, side, annotationId, scrollRoot, scrollRootRect),
        jump: () => jumpToLine(lineNumber, side, annotationId),
      });
    }

    for (const item of reviewItems) {
      const side: DiffFindSide = item.side === 'deletions' ? 'deletions' : 'additions';
      const annotationId = toPierreAnnotationId({ type: 'review', id: item.id });
      const kind: DiffCommentMarkerKind = item.kind === 'draft'
        ? 'review-draft'
        : item.thread.resolved
          ? 'review-thread-resolved'
          : 'review-thread';
      next.push({
        id: `${sourceId}:review:${item.id}`,
        kind,
        lineNumber: item.lineNumber,
        filePath: fileName,
        measureTop: (scrollRoot, scrollRootRect) => measureLineTop(item.lineNumber, side, annotationId, scrollRoot, scrollRootRect),
        jump: () => jumpToLine(item.lineNumber, side, annotationId),
      });
    }

    return next;
  }, [editingDraftId, enableComments, fileDrafts, fileName, jumpToLine, measureLineTop, registry, reviewItems, sourceId]);

  const hasCommentsRef = useRef(false);
  hasCommentsRef.current = entries.length > 0;
  if (entries.length === 0) lastHeightRef.current = -1;

  const layoutKey = fileDiff
    ? `${fileDiff.unifiedLineCount}:${fileDiff.splitLineCount}:${fileDiff.hunks.length}:${fileDiff.isPartial ? 1 : 0}`
    : null;
  useRegisterDiffScrollbarMarkers(registry, sourceId, entries, {
    enabled: enableComments,
    viewerFilePath: fileName,
    layoutKey,
  });

  const notifyPostRender = useCallback((
    node: HTMLElement,
    instance: PierreFileDiff<DiffAnnotation>,
    phase: 'mount' | 'update' | 'unmount',
  ) => {
    if (!registry || !hasCommentsRef.current) return;
    if (phase === 'unmount') {
      lastHeightRef.current = -1;
      return;
    }
    const height = instance instanceof VirtualizedFileDiff ? instance.height : node.offsetHeight;
    if (phase === 'mount' || Math.abs(height - lastHeightRef.current) >= 1) {
      lastHeightRef.current = height;
      registry.notifyLayout();
    }
  }, [registry]);

  return { notifyPostRender };
};
