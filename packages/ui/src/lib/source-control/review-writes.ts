import type { ReviewCommentSide } from './review-state.js';
import type {
  ChangeRequestReviewState,
  SourceControlEmptyMutationResult,
  SourceControlExistingMutationTarget,
  SourceControlMutationContext,
  SourceControlMutationReceipt,
} from './types';

export type ReviewVerdict = 'approve' | 'request-changes' | 'comment';

export type ReviewCommentPosition =
  | { path: string; side: ReviewCommentSide; line: number; startLine?: number }
  | { path: string; side?: never; line?: never; startLine?: never };

export type ReviewCommentInput = SourceControlMutationContext<SourceControlExistingMutationTarget> & ReviewCommentPosition & {
  body: string;
};

export interface ReviewCommentUpdateInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  commentId: string;
  body: string;
}

export interface ReviewCommentDeleteInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  commentId: string;
}

export type ReviewDiscardInput = SourceControlMutationContext<SourceControlExistingMutationTarget>;

export interface ReviewDismissInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  reviewId?: string;
  message?: string;
  dismissed?: boolean;
}

export interface SourceControlReviewWrites {
  changeRequestReviewComment(payload: ReviewCommentInput): Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;
  changeRequestReviewCommentUpdate(payload: ReviewCommentUpdateInput): Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;
  changeRequestReviewCommentDelete(payload: ReviewCommentDeleteInput): Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;
  changeRequestReviewDiscard(payload: ReviewDiscardInput): Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;
  changeRequestDismissReview(payload: ReviewDismissInput): Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;
}

export type ChangeRequestReviewStateResult =
  | { connected: false }
  | ({ connected: true } & ChangeRequestReviewState);

export interface SetReviewersInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  reviewers: string[];
}

export type ReviewChangeRequestInput = SourceControlMutationContext<SourceControlExistingMutationTarget> & {
  body?: string;
} & (
  | { verdict: ReviewVerdict; votes?: never }
  | { votes: Record<string, number>; verdict?: never; publishDrafts?: boolean }
);
