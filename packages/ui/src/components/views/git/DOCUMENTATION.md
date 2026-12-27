# Git view controls

## Ownership

This module owns the shared Git controls, branch comparison helpers, publish
chooser, operation recovery presentation and history graph. The desktop Git
view, `../GitView.tsx`, composes them into the panel for repository
operations: staging, commit, sync, branches, stashes, conflicts, integration
and history. Reading and reviewing changes belongs to the separate Changes
view, `../DiffView.tsx`, documented in
[`../diffView/DOCUMENTATION.md`](../diffView/DOCUMENTATION.md). It uses the
comparison pickers, hunk actions and path labels from here. Mobile Changes,
described in [`../../../apps/DOCUMENTATION.md`](../../../apps/DOCUMENTATION.md),
uses the changes list, commit form, sync and recovery controls and the helpers
in *Repositories of a project*. The project PR, issue and CI views in this
folder are described in the parent's *Project issues, pull requests and CI
runs*. Shared view lifecycles, repository selection, comparison scopes and
push-for-review presentation are documented in
[`../DOCUMENTATION.md`](../DOCUMENTATION.md). Git execution and durable network
operation contracts belong to the runtime APIs and source-control modules.

## Invariants

### Comparison references

- A comparison base must resolve to an existing ref and must never be the
  current branch itself. Automatic detection also skips the current branch's
  remote-tracking copy; an explicit choice may name that copy, which compares
  the local branch with what was pushed. A guessed `main` cannot make a
  comparison available by itself.
- Remote branch matching compares the whole branch name after the remote
  prefix. A suffix match would mistake `origin/feature/main` for `main`.
- The repository default read from `remote/HEAD` has authority over conventional
  branch-name guesses. It stays separate from the root worktree's current
  branch hint because those inputs answer different questions.
- Cross-repository pull request generation starts from the upstream default's
  SHA. A bare name can resolve to the local branch and produce an empty range
  such as `main..main`.

### Publication and branch switching

- A dirty branch switch requires an explicit commit-or-revert choice before
  checkout, so local work cannot silently follow the switch or be lost. Cancel
  leaves the working tree untouched; an empty commit message uses the commit
  panel's generation pipeline.
- Revert all, the dirty-branch choices, and the branch, merge, commit, History, Stash and retry, and stash create, apply, pop and drop actions on the desktop and the phone belong to the server visit in which they start. After a switch an action sends no later request and shows no result. Returning to the server does not restart the queue, dispatch an unsent push, start checkout, or publish the old dialog result. A change of transport within the same server keeps the visit. If the client is already back when a stopped write other than a checkout finishes, it refreshes that server's status to show the writes that landed. Losing a relay reply can leave a write running. Its runtime and repository keep a status refresh due until a read can wait for the accepted writes on that server.
- A dirty-switch push preserves the tracked destination branch even when its
  name differs from the local branch. An upstream outside the available
  remotes has no automatic fallback because another destination could expose
  work kept on a local path.
- A new branch's automatic publish destination comes from its bound identity
  or its sole eligible remote. Inherited fork access permits fetching and
  requires an explicit choice before publication to that fork.
- Only a destination confirmed in the mounted panel can supply reusable push
  authority. Tracking alone grants none, and a failed post-push read cannot
  undo a completed push or preserve authority for another one.
- `useGitPublishChooser` keeps a prepared sync, publish or push valid while
  the view switches to another repository. A change of that repository's
  branch, a runtime change or unmounting the chooser makes it stale. A
  remembered publish selection is reused only in the directory it was
  confirmed in.
- Commit and push is disabled while the repository's recovery scope is blocked
  by an operation running or unresolved there. Commit stays available.
- Review hosts receive changes through push for review. A regular branch push
  could land the commits without review.
- Change-Id preflight examines the newest 50 commits. Only a missing Change-Id
  on the tip can be repaired by the panel's amend action; older missing trailers
  require a rebase and hold the push back.
- A Change-Id counts only in the final trailer block of the commit message; a
  mention in the body does not count. The rule comes from
  https://gerrit-review.googlesource.com/Documentation/user-changeid.html.
- The remembered merge-method preference excludes Submit because a review
  host offers no alternative method to choose.

### Change request state

- Project and linked PR previews hand Changes and Walkthrough the checkout
  directory used by the preview. The repository ID stays in the read context
  as the binding's identity across worktrees.
- The squash shortcut in Changes requires the compared head and a matching
  open, non-draft PR in the bound repository context. An exact lookup supplies
  the target when the comparison picker's page lacks that head. Clicking the
  squash shortcut dispatches directly without confirmation or a blocking stack
  detail read; non-squash merge confirmations in PR detail still read stack
  detail when detail has no stack answer yet.
- A created change request is associated with the open session only when that
  session works in the Git view's directory. The view can show another worktree.
- An automatically detected base can arrive after the form opens and updates
  it until the person chooses a base. A manual choice stays authoritative.
- The default branch remains the trunk when inferring a stack parent, even if
  it has an open release request.
- A failed refresh preserves the last authoritative result for its context.
  Status supplies the current request state and head; a list lookup adds missing
  labels and counts without replacing those fresher fields.
- The request's own detail supplies its stack when available. The branch
  status's stack is a fallback only until that detail answers.
- Explicit refresh invalidates the server's short-lived request answers and
  refreshes its followed item where supported. Refreshing branch status alone
  leaves the sidebar badge stale. Focus refresh reads staleness at event time
  because a request can change while the app is away.
- Provider identity and terminology remain available when no connected account
  can read the project, so an authentication failure still names the right host.
- The PR tab's branch preview, `BranchPullRequestPreview`, and
  `PullRequestDetail` compose the shared reference preview. Thread replies,
  reviewer picking and reviewer states, labels and review submission come from
  [`components/references`](../../references/DOCUMENTATION.md) and
  [`components/sourceBoard`](../../sourceBoard/DOCUMENTATION.md), which own
  their rules. The branch preview shows its state menu only when
  `canChangeReferenceState` allows a change for the loaded detail, so the menu
  stays hidden while the detail loads and for a merged request.

### Recovery and repository resolution

- An unreadable repository shows Git's diagnostic and retry. Initialization is
  unavailable because failure to read a repository does not establish its
  absence. Home and disk roots also exclude initialization because a repository
  there would cover every file. A readable nested repository the user picked
  shows its own content even when the project root is unreadable, as a worktree
  inside a bare clone does. An automatic selection keeps the root's diagnostic.
  `repositoriesKnown` is true for such a pick once discovery has answered:
  surfaces wait for it to open a file, and an unreadable root never answers.
- Once a repository becomes readable again, recovery re-reads its binding so a
  `safe.directory` refusal cannot leave a stale blocker behind.
- Failed durable-operation reads and writes retain the blocker. An immediate
  reconciliation failure still permits delayed reads to resolve an interrupted
  mutation.
- Nested resolution keeps loading while a discovered repository awaits
  selection or probing. An unsupported discovery runtime shows the plain
  not-a-repository state because retry cannot provide the missing capability.
- The repository picker, and mobile Changes' repository list, include a
  repository root even before its first commit, so working in a nested
  repository does not remove the route back.
- A recovery handle from `useGitOperationRecovery` answers `isCurrent` while
  the runtime and the repository are unchanged, and `sameRuntime` while the
  runtime is. Mobile Changes reports a sync, fetch or pull and refreshes the
  repository it started in while `sameRuntime` holds. The desktop Git view
  reports success and refreshes only while `isCurrent` holds, so switching
  repositories meanwhile drops both. Each opens the conflict dialog only while
  `isCurrent` holds.
- Conflict resolution uses prompts from the repository's project even for a
  temporary worktree. Failure to read those prompts leaves the dialog open
  without opening a session or filling its input.
- Cherry-pick conflict prompts name the machine's own filesystem paths.
  The prompt lookup and draft directory retain the machine's routing keys.
- Open reintegration conflicts are read from the server through
  `useIntegrateConflicts` and shown as cards in the reintegrate dialog, so they
  outlive a reload. A card reads its conflict again before Resolve and acts
  only on the revision it shows. Move stays disabled for a target branch with
  an open conflict.
- Stash actions name a stash by its commit hash. Every worktree of a repository
  shares one stash list, so `stash@{n}` can point at another worktree's stash
  by the time an action runs. `StashesDialog` offers no action on an entry
  without a full hash.
- Stash-and-retry, `retryStash.ts`, restores only the stash it pushed. Its
  message ends with an id of that retry alone, and its stash is the one new
  entry with that message; any other number of matches restores nothing and
  leaves every stash in place. A stash list that cannot be read before the
  push stops the retry before anything is stashed.
- With restore checked, the Git view pops that stash by its hash after a merge
  or rebase that succeeded or threw, and leaves it after a conflict. Whenever
  the stash stays in the list, because its hash was not found, the operation
  stopped on a conflict or the pop failed, a toast asks to restore it by hand.
  A stash push that fails ends the retry, and the same toast follows the error
  when the list then shows the stash or cannot be read, since the reply can be
  lost after the server stashed. With restore unchecked, the list is read
  before the push only, for that warning.

### Interaction and layout

- An explicit GitHub PR link in desktop Editor layout opens the Changes
  document after its reference resolves. Its handoff clears the link preview so
  returning to the PR list cannot reopen the document.
- The desktop Issue tab keeps an explicit link and its source checkout in the
  runtime's workspace navigation state. Going back restores the Issue list,
  its filters, and its selected item. Link previews follow the Tracker item's
  repository discovery and binding rules.
- Revert actions require confirmation because they sit beside staging actions
  and an adjacent click must not discard work. Revert-all deduplicates paths
  shared by staged and unstaged groups.
- Prefetch starts at the first visible row, excluding overscan above the scroll
  offset, so offscreen files cannot consume the visible-path budget.
- Given a `memoryKey`, `ChangesPanel` keeps its scroll offset under that key
  and restores it before the remounted list paints. A list of 1,000 rows or
  more is virtualized, and its virtualizer reads the first offset while
  rendering, before the scroller mounts, so its `initialOffset` is the saved
  offset. Mobile Changes passes a key; the desktop Git view passes none.
- Collapsed directory chains retain the deepest node's expansion key. A
  directory path's trailing slash remains meaningful to its displayed name.
- The branch picker builds its menu only while open, since building it for a
  repository's remote branches slows every header render.
- Check and failed-step expansion state belongs to the caller so closing the
  list does not erase it. Mounted previews keep a live clock because the Git
  panel can remain mounted for hours.
- Workflow jobs in CI detail and PR check dialogs start expanded. Manual folds
  follow the job ID through refreshes that add or reorder jobs.
- Integration cannot be cancelled or closed while its operation runs; its
  dialog remains available to show progress. Net-deletion celebration waits
  for the push when a commit includes one.

### Repositories of a project

- The desktop Git view shows one repository at a time. Its header shows the
  repository picker, `NestedRepoPicker`, whenever `useNestedGitDirectory`
  offers more than one repository. Mobile Changes lists every repository of
  the project in one `ChangesPanel`.
- `workingSectionId` in `workingEntry.ts` names a section of working changes
  by its side, the repository's length and the repository. Mobile Changes uses
  it as each group's id, from which `ChangesPanel` builds row and folder keys,
  and as the reviewed-files lane id, so the same path in two repositories, or
  a `:` in a folder name, never turns two rows into one.
- A repository's row enters the panel's row list before its first section
  through `rowsBefore`, or after the last one through `rowsAfter`. `revertIn`
  names the repository Revert all acts in and limits the button, its count and
  its question to that repository's groups, and the button is absent while
  that repository has nothing to revert.
- A group that carries a `repositoryName` names that repository in the
  question before a file is discarded, because two repositories can hold the
  same path. Mobile Changes sets it when several repositories are listed.
- `useCommitBox` gives mobile Changes a commit form per repository. Its draft
  and generated highlights live per directory in `gitViewSnapshots`, and its
  committing and generating states per repository. A commit or a generation
  writes its result, its clearing and its error into the repository it
  started in. Commit and push takes its recovery scope at the press, so the
  push and the refresh after it go to that repository whichever one is active
  when the commit returns.
- `useWorkingReviewedFiles` keeps one reviewed scope for each pair of
  repository and side, Staged or Changes, so two repositories holding the
  same path are marked apart.
- A repository's marks are shown, pruned and changed only once its status came
  from a full read, which the store tracks as `linesOwed` and `useLinesOwed`
  reads. A light status read lists files without line counts while a mark's
  fingerprint holds them, so reconciling against it would delete every mark of
  that repository.

## Decisions

### Why a Git view beside a separate Changes view and not one merged panel

Upstream v2.10.1 merged the Git panel and the Changes view into one Git and
Changes surface. The fork keeps `GitView` for repository operations and the
Changes view for reading and reviewing diffs, because the maintainer left the
merged panel out of the v2.10.1 merge on purpose. A later upstream merge
brings none of its components back without a new decision from the maintainer.

### Why qualified remote bases and not bare local names

The range API uses refs literally, so a bare base resolves to the bound remote's
copy before a local branch. Explicit `refs/heads/` choices stay local, and refs
on other remotes are rejected because matching names can belong to different
projects. The shared base-selection precedence remains documented in the parent.

### Why an explicit choice of the branch's own remote copy and not hiding it

The picker lists every branch except the local branch itself, and comparing a
branch with what was pushed is a real comparison. Automatic detection still
skips the copy so a fresh tab never defaults to comparing a branch with itself,
while a person choosing it asks for the unpushed range.

### Why a create form after closure and not a read-only preview

A closed or merged request remains visible as branch history while the form
offers the next request. Closure releases the branch for new work.

### Why a recovery card and not another progress indicator

The initiating control already shows a running transfer. The card reserves its
space for saved operations, failures and unknown outcomes, retaining the
operation ID so the person can investigate outside the app. A running transfer
the view did not start, as after a reload, has no such control, so the card
shows it with Check again. Check again reads every transfer the view still
holds unresolved, since a view can hold several that other views started. On
mobile Changes it then reads the repository status fresh, past the status
cache, because after a reload the client no longer tracks the transfer and its
end clears nothing on its own. That read is skipped when the server changed
while the transfer reads ran, so no request for the old folder reaches the new
server. The desktop Git view's Check again reads the transfers only.

### Why a measured wrapper and not canvas intrinsic sizing

The history graph measures a plain wrapper and absolutely insets its canvas.
A canvas in flex flow contributes its default 150px intrinsic height and changes
the commit row's height. Reused parent lanes keep their vertical passing segment
through merge rows because dropping it breaks continuity between commits.

### Why positioned virtual rows and not flow stacking

Changed-file rows use their virtual offsets because variable-height flow rows
can drift from the computed total height before measurement. The offset is
`top` and not a transform: each transform is its own paint property node, and
with about 45 rows Chromium spent 8 to 10 ms per frame of a panel animation
assigning layers, 3 ms with `top` (2026-12-25). Row heights are remembered per
kind, so a remounted list restores its offset over real heights, and a focused
row stays mounted with the rows before and after it, so Tab reaches the next
file after the list was scrolled away. Blur comes before the neighbor has
focus, so the rows stay until focus has landed. A hidden panel reports a zero
height, which the virtualizer ignores, or every row would unmount on close. A
row that is mounted again keeps its known height without a read: the resize
observer reports every row it starts to observe before that frame paints
(`useChangeRowVirtualizer`). When a key press removes the focused row, by
staging the file or marking it reviewed under the unreviewed filter, focus
moves to the same control of the next file, or of the previous one at the end
of the list (`useFocusAfterRemovedRow`). The narrow list does the same. Its
focused row has more buttons than its neighbors, so the review and stage buttons
are found by name (`data-row-control`). A row draws its review button only once
it has focus or the pointer, so focus goes to the header first and on to the
button before the paint. The next row can be far away after a scroll, so the
list mounts it for the focus (`onNextRow`). It keeps the control because the next
Space on a review button must not stage a file. A press with the pointer moves
no focus, so a later Space does not act on a file nobody chose. Tree actions
replace statistics on hover to keep
row geometry stable; touch layouts show both because hover is unavailable.

The file tree of Commit, Branch, Pull requests and Last turn (`FileTree` in
`../diffView/DiffFileNavigation.tsx`) shares this window. It used to mount every
file and folder row, and the browser walked all of them on every toggle of the
panel: an 860-file commit was 1,022 rows and 17,000 elements.

### Why a commit's file list is read once

A commit cannot change, so `useGitComparison` keeps its list when the panel
opens again. Other comparisons are read again, and keep the shown array when
the answer is identical, so the tree is not rebuilt for nothing. A manual
refresh always reads.

### Why retained input focus and not immediate form collapse

The phone's commit form stays mounted while focused even after its draft clears,
so typing cannot remove the field and keyboard. Commit input sizing runs in the
layout phase against a reset baseline to avoid mount flicker.

### Why visible identity failures and not hidden menu choices

Binding failures sit beside the identity they affect. Ineligible identities stay
listed with their reason so an instance or transport mismatch has an explanation.
Identity and comparison menus scroll within their available popup height because
a low trigger and a growing list cannot assume space below the form.

### Why a section id carries the repository's length and not an escaped folder

`ChangesPanel` builds row and folder keys by appending raw path text to a
group's id, which is the section id in mobile Changes. Without the length, the
repository `/a` with the path `b:c` and the repository `/a:b` with the path
`c` would build the same key; the length keeps every key distinct whatever the
folder name holds. Escaping the folder
would need its own rule for every character a path can hold, and
`encodeURIComponent` throws on an unpaired surrogate, which a Windows folder
name can contain.

### Why one reviewed-files hook for every repository and not a subscription per repository

`useDiffReviewedFiles` in the Changes view holds one directory, and a hook
cannot be called once per repository of a list that grows and shrinks. A
component per repository could hold it, but then the reviewed state lives below
the list, while mobile Changes' unreviewed filter and its step to the next
unreviewed file need it for the whole list at once. `useReviewedFilesLanes` in
`hooks/useReviewedFiles.ts` therefore reads and reconciles any number of scopes
in one subscription, with the same fingerprint match and pruning as the
single-directory hook, and `useWorkingReviewedFiles` builds its lanes from the
groups.

### Why repository rows are rows of one list and not a list per repository

`ChangesPanel` owns its scroller, its row virtualizer from 1,000 rows and its
saved scroll offset. A panel per repository would either nest scrollers or
lose all three, so mobile Changes adds a repository's row as an extra row of
the same list. The caller decides which rows exist and where, and the panel
only renders them. A section carries its repository's `diffStats` and
`reverting` markers because a row's line counts and progress belong to its
repository, and two repositories can change the same path.

### Why a step answered after a server switch never settles and does not throw

`inVisit` in `gitActionRuntime.ts` answers a step that returns after its server visit ended with a promise that never settles, so nothing after that `await` runs. A thrown error would run the action's `catch` and `finally`, and those show errors, refresh and send restores on the server the window switched to. What stays undone is state of the Git view and the phone's Changes pane, which the switch remounts below the runtime epoch key of `SyncProvider`, and the Git store resets for the new server. The saved conflict record, owned with its dialog state by `hooks/useGitConflict.ts`, outlives that remount, so merge, continue and abort update it inside the guarded step. Its key names the server, the session and the repository: two servers can share session IDs and paths, and a late answer from one would otherwise overwrite or clear the other's record. A dialog reopened from a record closes once a status read after it shows no merge, rebase or conflicted file, because a late abort lands after the dialog reopened. A Git surface that stays mounted across a switch would need its steps to settle instead.
