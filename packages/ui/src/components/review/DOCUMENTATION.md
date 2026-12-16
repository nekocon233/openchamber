# Change request review

## Ownership

This module lets a person review a change request from its diff: the comments under its lines and the form that sends the review. It owns the read of the review state and the writes to it, and the cards and the button. The comment field is `components/comments/InlineCommentInput.tsx`, shared with every surface that comments on code. The host-side mechanics are each provider's (`packages/web/server/lib/<provider>/`, contract in `source-control/review-position.js`).

## Invariants

- The draft lives on the host. Nothing here stores it, so a review started on a phone, on the host's own site or by an agent through `gh` shows in the same draft.
- Focus, visibility and source-control activity events refresh the review so drafts written outside the app appear when the reviewer returns or an agent finishes its turn.
- `ChangeRequestReviewContext` is null outside the diff of an open change request's current revision and on a host without `features.reviewDrafts`. Every shared surface reads null as "draw what you always did", so the comment field gains its review actions only where a review can take them.
- A current comparison in the file tree can read the bound account's review state for a closed change request. The tree receives that snapshot while the review action context remains null.
- A failed read leaves the last state in place and sets `readFailed`; it never reads as an empty review. `ReviewSubmitButton` stays on while `readFailed` is set, even on a draft-only host with no cached draft, so its form can show the warning.
- Every write reads the review again, a refused one too, because a refusal can mean the host state has changed. A refused comment keeps the field and its text open.
- Reads and write follow-up reads belong to their change request identity. A response for another change request cannot populate the current review or invalidate its pending read. Switching change requests clears the previous state.
- An unchanged read preserves the state object's identity so the comment cards stay in place.
- A review goes out for the commit the diff was read at; a push since is refused, and the draft stays.
- Approving on a draft begun on an older commit is refused, since the host would record the approval against that commit. Comments and change requests still go out with the draft, and approval follows on the commit read after the draft is sent as a comment. Review forms show the older-commit notice and disable Approve while keeping comment and change-request submission available.
- An explicit write denial (`writeAccess: false` from a change request's detail) holds for that provider, instance, account, repository and change request wherever the review opens: Changes and Walkthrough, mobile Changes included, read the draft but offer no add, edit, remove or discard, and the hook sends none of those writes. An explicit grant for the same key lifts it; a target without an access value keeps what was last learned.
- `owner` may be empty: a top-level project on a path-style host (Gerrit) has none.
- Authors can submit comments on their own change requests even when the provider disallows their verdicts or votes.
- A narrow toolbar keeps the pending-comment count visible when it folds the Review label.
- Approving or requesting changes from a comparison with a return target returns
  on dispatch. The shared PR action lock covers the pending write. The review
  summary stays in the comparison's workspace draft until the receipt
  acknowledges its text. Every accepted approval or request for changes
  refreshes the project PR list, including comparisons picked directly in Changes.

## Decisions

### Why the tree uses review ownership from the host

The review state names paths with published comments by the bound viewer,
including their replies. Draft paths come from the same snapshot. A review
snapshot belongs to its repository, credential and change request from the
first render, so a switch clears the tree's markers while the next read loads.

### Why the draft is on the host and not in the app

A local draft would need its own sync across devices and would hide what an agent wrote through `gh`. The host already keeps one draft per person, which is what the reviewer sees on its own site too.

### Why review fields default to Add to review

When the host accepts a review comment, the primary button and the field's
submit key both add it to the pending review. The Attach button puts the
comment in the composer and is the primary action outside a review.

### Why the review button and not a bar over the files

The toolbar already holds the actions of a diff, and the local Review button leaves that spot free on a change request's diff. A bar would take a row of height from the code.

### Why a denial is remembered by key and not carried in the selection

Changes and Walkthrough open a change request from a stored selection that a link, a restore or another surface also writes, and none of those know the account's access. Keying the denial like the review read makes it follow the same change request and account however the surface was reached, and drop away for another account.

### Why mobile discard uses an icon and not a fourth action label

A phone lacks room for four labeled actions in a row. Discard is infrequent, so its icon sits beside the draft hint and leaves room for the submission actions.
