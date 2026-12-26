import type { CommentInput, SetStateInput, SourceControlExistingMutationTarget, SourceControlMutationContext } from './types';

export interface SetAssigneesInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  assignees: string[];
}

export type IssueCloseReason = 'completed' | 'not_planned' | 'duplicate';

export interface SetIssueStateInput extends SetStateInput {
  reason?: IssueCloseReason;
}

export type DiscussionCloseReason = 'resolved' | 'outdated' | 'duplicate';

export interface DiscussionCommentInput extends CommentInput {
  replyTo?: string;
}

export type SetDiscussionStateInput = SourceControlMutationContext<SourceControlExistingMutationTarget> & (
  | { state: 'closed'; reason: DiscussionCloseReason }
  | { state: 'open'; reason?: never }
);

export interface SetDiscussionAnswerInput extends SourceControlMutationContext<SourceControlExistingMutationTarget> {
  commentId: string;
  answer: boolean;
}
