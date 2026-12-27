import React from 'react';
import type { DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import { useI18n } from '@/lib/i18n';
import type { FileCommentPlace, UnfinishedCommentStore } from '@/lib/unfinishedComments';
import { ReviewDraftCard, ReviewThreadCard } from '@/components/review/ReviewCards';
import { useChangeRequestReviewContext } from '@/components/review/useChangeRequestReview';
import {
  useDiffScrollbarMarkersRegistry,
  useRegisterDiffScrollbarMarkers,
  type DiffCommentMarkerSpec,
} from '@/hooks/useDiffScrollbarMarkers';
import { InlineCommentCard } from './InlineCommentCard';
import { InlineCommentInput } from './InlineCommentInput';
import { useInlineCommentController } from './useInlineCommentController';
import { isWholeFileComment, isWholeFileReviewThread } from './wholeFileComment';

const WHOLE_FILE_RANGE = { start: 0, end: 0 };

export function useWholeFileComment({
  fileLabel,
  origin,
  source = 'diff',
  kept,
}: {
  fileLabel: string;
  origin?: DiffCommentOrigin;
  source?: 'diff' | 'file';
  kept?: { store: UnfinishedCommentStore; place: FileCommentPlace };
}) {
  const controller = useInlineCommentController<{ start: number; end: number }>({
    source,
    wholeFile: true,
    fileLabel,
    language: '',
    kept,
    origin,
    getCodeForRange: () => '',
    toStoreRange: () => ({ startLine: 0, endLine: 0 }),
    fromDraftRange: () => WHOLE_FILE_RANGE,
  });
  const { drafts, selection, setSelection, commentText, commentImages, setCommentText, editingDraftId, hasUnfinished, saveComment, cancel, reset, startEdit, deleteDraft } = controller;
  const { t } = useI18n();
  const fileDrafts = React.useMemo(() => drafts.filter(isWholeFileComment), [drafts]);
  const review = useChangeRequestReviewContext();
  const reviewDrafts = React.useMemo(
    () => (review?.state?.draft?.comments ?? []).filter((comment) => comment.path === fileLabel && comment.line === null),
    [fileLabel, review?.state],
  );
  const reviewThreads = React.useMemo(
    () => (review?.state?.threads ?? []).filter((thread) => thread.path === fileLabel && isWholeFileReviewThread(thread)),
    [fileLabel, review?.state],
  );

  const keepsPerFile = kept !== undefined;
  React.useEffect(() => {
    if (!keepsPerFile) reset();
  }, [fileLabel, keepsPerFile, reset]);

  const toggle = React.useCallback(() => {
    if (selection) cancel();
    else setSelection(WHOLE_FILE_RANGE);
  }, [selection, cancel, setSelection]);

  const shownDrafts = React.useMemo(
    () => fileDrafts.filter((draft) => draft.id !== editingDraftId),
    [editingDraftId, fileDrafts],
  );
  const threadsUnavailable = review?.readFailed === true && !review.state;

  const cardsRef = React.useRef<HTMLDivElement | null>(null);
  const markerRegistry = useDiffScrollbarMarkersRegistry();
  const markerSourceId = React.useId();

  const markerEntries = React.useMemo<DiffCommentMarkerSpec[]>(() => {
    if (!markerRegistry) return [];
    const total = shownDrafts.length + (review ? reviewDrafts.length + reviewThreads.length : 0);
    if (total === 0) return [];

    const measureTop = (scrollRoot: HTMLElement, scrollRootRect: DOMRect): number | null => {
      const node = cardsRef.current;
      if (!node || !node.isConnected) return null;
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0 && rect.width <= 0) return null;
      return rect.top - scrollRootRect.top + scrollRoot.scrollTop + Math.min(rect.height / 2, 24);
    };
    const jump = () => {
      cardsRef.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
    };

    const next: DiffCommentMarkerSpec[] = [];
    for (const draft of shownDrafts) {
      next.push({
        id: `${markerSourceId}:draft:${draft.id}`,
        kind: 'inline-draft',
        lineNumber: null,
        filePath: fileLabel,
        measureTop,
        jump,
      });
    }
    if (review) {
      for (const comment of reviewDrafts) {
        next.push({
          id: `${markerSourceId}:review-draft:${comment.id}`,
          kind: 'review-draft',
          lineNumber: null,
          filePath: fileLabel,
          measureTop,
          jump,
        });
      }
      for (const thread of reviewThreads) {
        next.push({
          id: `${markerSourceId}:thread:${thread.id}`,
          kind: thread.resolved ? 'review-thread-resolved' : 'review-thread',
          lineNumber: null,
          filePath: fileLabel,
          measureTop,
          jump,
        });
      }
    }
    return next;
  }, [fileLabel, markerRegistry, markerSourceId, review, reviewDrafts, reviewThreads, shownDrafts]);

  useRegisterDiffScrollbarMarkers(markerRegistry, markerSourceId, markerEntries);

  const cards = threadsUnavailable || shownDrafts.length + reviewDrafts.length + reviewThreads.length > 0 ? (
    <div ref={cardsRef} data-whole-file-comments="true" className="flex flex-col gap-2 px-3 py-2">
      {threadsUnavailable ? (
        <p className="typography-meta text-muted-foreground">{t('review.threadsUnavailable')}</p>
      ) : null}
      {shownDrafts.map((draft) => (
        <InlineCommentCard
          key={draft.id}
          draft={draft}
          onEdit={() => startEdit(draft)}
          onDelete={() => deleteDraft(draft)}
          forAgent={review !== null}
        />
      ))}
      {review ? reviewDrafts.map((comment) => (
        <ReviewDraftCard key={comment.id} comment={comment} review={review} excerpt={null} fileLabel={fileLabel} />
      )) : null}
      {review ? reviewThreads.map((thread) => (
        <ReviewThreadCard key={thread.id} thread={thread} review={review} excerpt={null} />
      )) : null}
    </div>
  ) : null;

  const reviewField = review?.fileComments && review.canWrite && editingDraftId === null ? {
    add: async (text: string) => {
      const added = await review.addComment({ path: fileLabel }, text);
      if (added) cancel();
      return added;
    },
  } : undefined;

  const editor = selection ? (
    <div className="px-3 py-2">
      <InlineCommentInput
        key={`${fileLabel}:${editingDraftId ?? ''}`}
        initialText={commentText}
        initialImages={commentImages}
        onTextChange={setCommentText}
        onSave={(text) => saveComment(text, WHOLE_FILE_RANGE)}
        onCancel={cancel}
        fileLabel={fileLabel}
        isEditing={editingDraftId !== null}
        band={false}
        wholeFile
        review={reviewField}
      />
    </div>
  ) : null;

  return { toggle, isOpen: selection !== null, hasUnfinished, cards, editor };
}
