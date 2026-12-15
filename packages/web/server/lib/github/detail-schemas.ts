import { z } from 'zod';
import { checkContextSchema } from './pr-summaries.js';
import { detailCommentSchema, userSchema } from './reference-contracts.js';

const reviewThreadSchema = z.object({
  id: z.string().min(1), isOutdated: z.boolean().optional(), isResolved: z.boolean(),
  viewerCanResolve: z.boolean(), viewerCanUnresolve: z.boolean(), viewerCanReply: z.boolean(),
  comments: z.object({ nodes: z.array(detailCommentSchema.extend({
    path: z.string().nullable(), line: z.number().int().nullable(), originalLine: z.number().int().nullable(),
    startLine: z.number().int().nullable().optional(), originalStartLine: z.number().int().nullable().optional(),
    diffHunk: z.string().nullable().optional(),
  })) }),
});
export const detailThreadsSchema = z.object({ repository: z.object({
  pullRequest: z.object({ reviewThreads: z.object({ nodes: z.array(reviewThreadSchema) }) }).nullable(),
}).nullable() });

export const detailSchema = z.object({
  repository: z.object({
    viewerPermission: z.string().nullable().optional(),
    issueOrPullRequest: z.discriminatedUnion('__typename', [
      z.object({
        __typename: z.literal('Issue'),
        number: z.number().int(),
        body: z.string().optional(),
        viewerCanUpdate: z.boolean().optional(),
        assignees: z.object({
          nodes: z.array(z.object({ login: z.string(), avatarUrl: z.string().nullable().optional() })),
        }).optional(),
        comments: z.object({ totalCount: z.number().int(), nodes: z.array(detailCommentSchema) }),
      }),
      z.object({
        __typename: z.literal('PullRequest'),
        number: z.number().int(),
        body: z.string().optional(),
        viewerCanUpdate: z.boolean().optional(),
        state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
        reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
        headCommit: z.object({
          nodes: z.array(z.object({
            commit: z.object({
              statusCheckRollup: z.object({ contexts: z.object({ nodes: z.array(checkContextSchema) }) }).nullable(),
            }),
          })),
        }),
        reviewRequests: z.object({
          nodes: z.array(z.object({
            requestedReviewer: z.object({
              __typename: z.string(),
              login: z.string().optional(),
              avatarUrl: z.string().nullable().optional(),
            }).nullable(),
          })),
        }),
        additions: z.number().int(),
        deletions: z.number().int(),
        changedFiles: z.number().int(),
        comments: z.object({ totalCount: z.number().int(), nodes: z.array(detailCommentSchema) }),
        commits: z.object({
          totalCount: z.number().int(),
          nodes: z.array(z.object({
            commit: z.object({
              oid: z.string(),
              messageHeadline: z.string(),
              committedDate: z.string().nullable(),
              url: z.string().nullable(),
              author: z.object({ name: z.string().nullable(), user: userSchema }).nullable(),
            }),
          })),
        }),
        reviews: z.object({
          nodes: z.array(z.object({
            author: userSchema,
            body: z.string(),
            state: z.string(),
            createdAt: z.string().nullable(),
            url: z.string(),
          })),
        }),
      }),
    ]).nullable(),
  }).nullable(),
});
