# Source board

## Ownership

This module owns the desktop board, the phone board page, their project and repository scope, item focus, and the actions offered for the previewed item. The neighbouring `references` module owns shared lists, previews, caches, and live item status. Runtime source-control and tracker APIs own host reads and writes; the Git screen owns its separate repository selection.

## Invariants

- The board remembers its own project and repository. Browsing a different scope leaves the app's current project and Git selection unchanged; opening work or Changes can move the app.
- An established repository root remains readable during nested discovery and is the default choice. Submodules and nested checkouts remain selectable beside it. All-repository listing is available only under a root that is not a repository and on a runtime that supports it, avoiding duplicate root items.
- Pending discovery, failed discovery, and pending tracker status remain distinct from an authoritative empty result. A chosen tracker waits for its status before falling back, preventing a flash of the repository tab. Only connected trackers get tabs, and project pickers remain reachable on loading and no-source screens.
- Across-repository results retain their originating folder for reads and writes. The list discloses omitted repositories and their reasons, naming the affected provider or the provider the search asked, so partial results cannot appear complete.
- Link resolution prefers a matching origin over another matching remote. A possible origin still loading delays fallback to a fork's upstream; failed remote reads and pending reads remain distinguishable.
- A focused repository link searches the project's candidate repositories, including submodules under an established root. Pending focus survives discovery and source remounts; when focus selects all repositories, that choice is remembered.
- A chat or badge link with a matching checkout in another registered project
  selects that project for the board's lookup. The chat and its Git selection
  keep their existing directories. Repository discovery completes before a
  focused link can show an unavailable state.
- Desktop chat links and chips for GitHub issues select the workspace's Issue
  tab. The preview resolves the URL from the link's source directory and can
  find other registered repositories. The phone board handles these links in
  its own page.
- A focus request resolves its item separately from the list search, preserving the user's search. Only the matching result gets previewed and followed. Each request is consumed once, so a previous result cannot satisfy a newer request or reopen after the user moves on.
- A linked repository item outside the project's ownership is read only through a matching host account. Its read context never becomes a mutation context. A linked item can still be attached to the composer.
- Changes and Walkthrough use the item's repository and key requests by the folder that reads it. Nested repositories override the view's repository without altering the Git selection. Both links use the selected revision and are absent when the host cannot serve diffs.
- On the phone, Changes reads through the folder the app shows and uses its normalized request key. A PR in a sibling repository opens through the project's root with a repository override; another project's PR opens a project draft first. The phone offers no Walkthrough side panel.
- Attachment actions place chips on the current composer's draft without sending a message. A new-session draft opens before receiving its chips. A tracker item's starting project follows its container mapping, then the mapping default, then the board's project, with a user override available.
- A worktree requires the project itself to be a repository. Stacking requires a branch in the PR's own repository; a fork branch or revision-only head cannot supply that branch.
- Every user action gets a fresh idempotency key. Retries of that action reuse its key, while a separate click gets a new key.
- Change-request edits and verdicts name the head shown in the preview, allowing a push since that read to refuse the write. Votes use the latest revision SHA from the same context as the vote labels, because a listed item's head can lag an upload. Older revisions expose no vote action, and labels the account cannot vote on are omitted.
- Reply text remains until the host accepts it. A successful verdict with a failed text post keeps the text available to retry. Drafts are keyed by item so text cannot carry into another item's reply.
- Successful mutations refresh the item and list. Refused reviews and thread writes refresh too, because the refusal can mean the host changed since the preview was read. Locked discussions accept comments only from viewers allowed to update them.
- Submission requirements hold Submit until read and while unsatisfied, unevaluated, unreadable, or rejected by the host's mergeability result. Unknown merge methods are omitted so a newer server cannot break this client's actions; the remembered method applies only while allowed here.
- The Changes shortcut and PR detail share target locking and receipt handling. The shortcut always requests squash. Clicking Squash and merge dispatches directly without a confirmation dialog across Changes, PR details, previews, and scheduled GitHub auto-merge states, capturing any displayed GitHub auto-merge request to cancel before merging. Non-squash merge methods (`merge`, `rebase`, `submit`) keep their confirmation dialog from the existing merge control. The detail uses the same waiting label for each merge method.
- Landing counts include only open layers below the selected change, bottom first. A numbered GitHub stack lands its lower layers together, and submit lands a change-based relation chain; a GitLab branch chain merges one request at a time.
- Label and reviewer pickers preserve selected entries outside the host's listed page. Reviewers cannot be edited until detail establishes the current set. Selection uses the choice's original id because the command list trims the value it returns.
- Tracker mappings are scoped to tracker and account while the board is open. Workflow states follow category order, then position and name. Tracker product names remain untranslated.

## Decisions

### Why keep the desktop board mounted and not remount on every open

Keeping the board mounted preserves selection, search, scroll positions, and an unfinished reply. Hidden boards stop following listed items; reopening restores search focus.

### Why revalidate on return and not rely only on live item status

Live status updates existing items, while revalidation also finds items that join or leave a list after host or agent activity. While visible, the board revalidates stale reads on opening, window return, and source-control activity; explicit refresh bypasses short-lived host answers for the preview or list and its checks.

### Why fall back to the browser only for newly opened Tracker tabs

A click-opened tab can fall back until it first displays its item. Restored tabs and tabs that already loaded report later failures in place, preventing an unsolicited browser opening; unsupported links or surfaces and missing runtimes use the browser directly, as do Cmd or Ctrl clicks.

### Why put error boundaries inside the board and not around the whole phone page

The desktop overlay contains its own recovery screen. The phone header stays outside the failing content because its close button is the way to leave the page on iOS.

### Why load check details on demand and not for every listed PR

Lists need totals, while individual runs, steps, and annotations are read for the opened PR. The dialog shares the PR panel's cache, refreshes on every open, and polls while checks run, so either view supplies the other's cached details.

### Why commit picker selections on close and not after each click

The host receives one replacement set for a group of label or reviewer choices. This keeps several clicks within a single edit.

### Why use phone bottom sheets and not scope popups

A popup cannot scroll far enough for a long project or repository list on the phone. Tracker accounts share the container menu because accounts are few and switched rarely.

### Why collapse the narrow list and not squeeze the preview

A narrow board puts the list in a dropdown and gives search its own row. Column sizing caps the remembered width at 60 percent and bounds its minimum by half the available board; the repository picker can truncate, and the fixed-width kind switch precedes variable-width scope names so changing scope cannot shift it.

### Why share the phone scroller and not preserve the preview's offset

The list and preview occupy the same phone page. Returning restores the list's offset, while each newly opened preview starts at the top.

## Project and branch PR previews

The project and branch panes reuse the board actions. Their callers own navigation and the shared components report the result.

- The phone web shell opens Changes after resolving a chat's GitHub PR against
  its bound repository. Changes reads the review details using that binding and
  retains the return target for the conversation.
- An installed mobile PWA returns to the conversation after dispatching a
  merge, approval, or request for changes from a conversation-linked PR.
  Browser and native board previews stay open for conversation links. A merge
  from a mobile board row restores the list with its search and filters.
  Ordinary comments keep the detail available. Non-squash merge methods
  confirm before dispatch, and squash dispatches directly.
- An in-flight merge, review or review-draft change locks its runtime, provider
  instance, credential account and target PR across detail unmounts, worktrees
  and binding revisions. Settling
  the action releases only its own lock. Other PRs remain available.
- Background feedback names the original repository and PR. Runtime-generation
  changes dismiss pending feedback and suppress old results without releasing
  a request that has not settled.
- Failure and partial success retain unposted text. Draft acknowledgement follows
  the successful receipt, independently of navigation. Pending-review retries
  retain the existing idempotency record and review-state refresh lock.
- PR previews place direct approval beside the merge actions. Approval uses the
  reply form's input, pending review check and submission lock. A queued merge
  shows its queue state, and an enabled automatic merge offers its cancellation.

### Why the footer approval uses the reply form

The footer and reply area share one review draft and one pending-review read.
The approval control mounts in the footer slot so it submits the exact text
and revision the reply form holds.

### Why squash dispatches immediately without confirmation

Squash and merge is the primary merge action across PR Changes and PR details, so clicking it sends the request right away without opening a confirmation dialog or waiting on a stack-detail read. Non-squash merge methods keep the confirmation dialog and its stack warning, and the shared synchronous PR lock still prevents duplicate dispatches on rapid or reopened clicks.

### Why action state outlives a detail

Immediate return unmounts the submitting controls while their requests are
still pending. A shared in-memory lock prevents duplicate submissions after
reopening, and runtime-bound feedback reports the result from the captured PR.
No completed action history is retained or persisted.
