import { z } from 'zod';

export const REFERENCE_PAGE_SIZE = 30;
const REPOSITORY_FIELDS = 'name owner { login }';

const COMMON_FIELDS = `
  number
  title
  url
  createdAt
  updatedAt
  body
  author { login avatarUrl }
  labels(first: 100) { nodes { name color } }
  comments { totalCount }
  repository { ${REPOSITORY_FIELDS} }
`;

const PULL_REFERENCE_FRAGMENT = `
fragment PullReference on PullRequest {
  ${COMMON_FIELDS}
  state
  isDraft
  headRefName
  baseRefName
  headRefOid
  headRepository { name url sshUrl owner { login } }
  reviewRequests(first: 100) @include(if: $withReviewRequests) {
    pageInfo { hasNextPage }
    nodes {
      requestedReviewer {
        __typename
        ... on User { isViewer }
        ... on Team { id }
      }
    }
  }
  repository @include(if: $withReviewRequests) {
    owner {
      __typename
      ... on Organization {
        teams(first: 100, role: MEMBER) {
          pageInfo { hasNextPage }
          nodes { id }
        }
      }
    }
  }
}
`;

const ISSUE_REFERENCE_FRAGMENT = `
fragment IssueReference on Issue {
  ${COMMON_FIELDS}
  state
  stateReason
}
`;

const REFERENCE_FRAGMENTS = `${ISSUE_REFERENCE_FRAGMENT}${PULL_REFERENCE_FRAGMENT}`;

export const ISSUE_VIEWER_FIELDS = 'viewerDidAuthor assignees(first: 10) { nodes { isViewer } }';

export const referenceSearchPageSchema = z.object({
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  nodes: z.array(z.unknown()),
});

export const MINE_REFERENCE_SEARCH_QUERY = `
query MineReferenceSearch(
  $reviewQuery: String!,
  $createdQuery: String!,
  $first: Int!,
  $reviewAfter: String,
  $createdAfter: String,
  $includeReview: Boolean!,
  $includeCreated: Boolean!,
  $withReviewRequests: Boolean!,
  $withIssueMembership: Boolean!
) {
  reviewRequested: search(type: ISSUE, query: $reviewQuery, first: $first, after: $reviewAfter) @include(if: $includeReview) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ...IssueReference
      ...PullReference
      ... on Issue @include(if: $withIssueMembership) { ${ISSUE_VIEWER_FIELDS} }
    }
  }
  created: search(type: ISSUE, query: $createdQuery, first: $first, after: $createdAfter) @include(if: $includeCreated) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ...IssueReference
      ...PullReference
      ... on Issue @include(if: $withIssueMembership) { ${ISSUE_VIEWER_FIELDS} }
    }
  }
}
${REFERENCE_FRAGMENTS}
`;

export const REPOSITORY_PULLS_QUERY = `
query RepositoryPulls($owner: String!, $repo: String!, $states: [PullRequestState!], $first: Int!, $after: String, $withReviewRequests: Boolean!) {
  repository(owner: $owner, name: $repo) {
    ${REPOSITORY_FIELDS}
    pullRequests(states: $states, orderBy: {field: UPDATED_AT, direction: DESC}, first: $first, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { __typename ...PullReference }
    }
  }
}
${PULL_REFERENCE_FRAGMENT}
`;

export const REPOSITORY_ISSUES_QUERY = `
query RepositoryIssues($owner: String!, $repo: String!, $states: [IssueState!], $first: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    ${REPOSITORY_FIELDS}
    issues(states: $states, orderBy: {field: UPDATED_AT, direction: DESC}, first: $first, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { __typename ...IssueReference }
    }
  }
}
${ISSUE_REFERENCE_FRAGMENT}
`;

export const REFERENCE_REPOSITORY_QUERY = `
query ReferenceRepository($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) { ${REPOSITORY_FIELDS} }
}
`;

export const userSchema = z.object({ login: z.string(), avatarUrl: z.string().nullable().optional() }).nullable();

export const referenceRepositorySchema = z.object({ name: z.string().min(1), owner: z.object({ login: z.string().min(1) }) });

const commonSchema = {
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  body: z.string().nullable(),
  author: userSchema,
  labels: z.object({ nodes: z.array(z.object({ name: z.string(), color: z.string().nullable() }).nullable()) }).nullable(),
  comments: z.object({ totalCount: z.number().int() }),
  repository: referenceRepositorySchema,
};

export const issueNodeSchema = z.object({
  __typename: z.literal('Issue'),
  ...commonSchema,
  state: z.enum(['OPEN', 'CLOSED']),
  stateReason: z.string().nullable(),
});

export const pullNodeSchema = z.object({
  __typename: z.literal('PullRequest'),
  ...commonSchema,
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  headRepository: z.object({
    name: z.string(),
    url: z.string(),
    sshUrl: z.string().nullable().optional(),
    owner: z.object({ login: z.string() }),
  }).nullable(),
});

export const discussionNodeSchema = z.object({
  __typename: z.literal('Discussion'),
  ...commonSchema,
  closed: z.boolean(),
  stateReason: z.string().nullable(),
  isAnswered: z.boolean().nullable(),
  locked: z.boolean(),
  upvoteCount: z.number().int(),
  category: z.object({ name: z.string(), emojiHTML: z.string().nullable().optional(), isAnswerable: z.boolean() }),
});

export const detailCommentSchema = z.object({
  databaseId: z.number().int().nullable().optional(),
  author: userSchema,
  body: z.string(),
  createdAt: z.string().nullable(),
  url: z.string(),
  viewerCanUpdate: z.boolean().optional(),
  viewerCanDelete: z.boolean().optional(),
});

export const discussionDetailSchema = z.object({
  repository: z.object({
    discussion: z.object({
      number: z.number().int(),
      body: z.string().optional(),
      locked: z.boolean(),
      viewerCanUpdate: z.boolean(),
      viewerCanClose: z.boolean(),
      viewerCanReopen: z.boolean(),
      category: z.object({ isAnswerable: z.boolean() }),
      comments: z.object({
        totalCount: z.number().int(),
        nodes: z.array(detailCommentSchema.extend({
          id: z.string().min(1),
          isAnswer: z.boolean(),
          viewerCanMarkAsAnswer: z.boolean(),
          viewerCanUnmarkAsAnswer: z.boolean(),
          replies: z.object({ nodes: z.array(detailCommentSchema.extend({ id: z.string().min(1) })) }),
        })),
      }),
    }).nullable(),
  }).nullable(),
});
