# Knowledge panel

Notes, todos and saved plans in one store that every project, session and chat
shares, and agent memory, which follows the current conversation's project.
Rendered by the `notes` surface in the desktop context rail (named Knowledge)
and by the mobile workspace drawer.

The current conversation's project comes from `useConversationProject`
(`components/layout`): `useProjectContextOwner` with worktrees resolved to their
project, managed chats to the Chats root, and a machine session to the hub
project its Git identity matches. That project drives the memory tab and the
actions that need a project; session pins come from the selected conversation.

## Files

| File | Owns |
|---|---|
| `ProjectNotesTodoPanel.tsx` | container: store subscription, refresh observation, failure toast, the category strip, open entry, the todo write |
| `NotesSection.tsx` | note list, per-note title/preview, the open note, pin, delete |
| `NoteEditor.tsx` | the note editor: Markdown that reads formatted while you type, redrawn when CodeMirror finishes parsing in the background |
| `TodosSection.tsx` | todo list, add/toggle/edit/delete/clear, drag reorder, the plan a todo belongs to |
| `todoList.ts` | todo list order: completed last, check and uncheck, where a dragged todo may land, what a todo waits for |
| `PlansSection.tsx` | plan list, create, import, pin, open; the progress mark |
| `usePlanActions.ts` | a plan's menu actions, shared by its row and the open plan: open session, delete |
| `PlanTodos.tsx` | the todos filed under a plan, under the open plan's text |
| `useSessionKnowledgePins.ts` | the current session's pins for the lists and the open plan, read from the store Work status and the phone's pinned row share |
| `MemorySection.tsx` | agent memory list, project/global scope switch, new/changed badges, edit, forget, the Tidy up button |
| `memoryTidy.ts` | starting the tidy-up session: the store as prompt text, the default model, the send |
| `KnowledgeCard.tsx` | the list card for notes and memory: fixed height, opens on click |
| `KnowledgeEntryView.tsx` | the shell an opened note or memory renders in, in place of the list |
| `KnowledgeComposer.tsx` | the add field every section except memory uses |
| `KnowledgeActions.tsx` | the row actions: pin toggle, the ⋯ menu, the row's right-click menu, hover reveal |
| `pendingKnowledgeDeletes.ts` | deletes that wait out an undo window |
| `knowledgeFormat.ts` | note title from the first line, entry dates |
| `useProjectTodoSend.ts` | sending a todo into the current conversation, a new session (a new Chat in a Chat), or a new worktree session |

## Layout

The panel has one layout, on desktop, web and both phone surfaces, the same as
PRs, Issues and CI: the category strip (Notes, Todo, Plans, and Memory when it
is on) is the workspace list toolbar row under the context panel header, the
list fills the rest, and an opened entry takes the whole panel under a Back to
list row. Back returns to the list's scroll position and focuses the card that
opened the entry. The strip shows the category names only. Opened notes and
memories keep a readable line length (`max-w-3xl`) at any width.

An earlier standalone layout put the tabs, with counts, in the context panel
header and split a wide panel into a list column and the open entry. Once
every host used the workspace layout nothing mounted it, so it was removed.

## Adding entries

Notes, todos and plans add through the same `KnowledgeComposer`: one line that
grows with its text, Enter to add, an Add button at its end. The button is a
word: a plus read as "attach a file", and the chat's send glyph as "send to the
agent", which is what the same glyph on a todo row does. Notes follow the
chat composer: Shift+Enter starts a new line on desktop, and on a phone, whose
keyboard has no Shift+Enter, Return starts a new line and Add adds.
Todos and plan titles are one line, and pasted line breaks become spaces. The length counter appears
only near the limit. An empty, always-open 3000-character box used to take a
third of the panel above notes that are read far more often than written.

The field clears as soon as an entry is sent and stays enabled while it saves,
so the next entry can be typed right away; a failed add puts the text back if
nothing new was typed. Disabling the field during the save dropped its focus,
and an entry typed straight after the first one went nowhere.

### Why the field's text is a stored draft

An entry exists only once it is added, so until then the field's text is the
whole draft. The sections render only while their tab and the Knowledge
surface are on screen, and that text used to live in the field's state alone: a
tab switch, another rail surface or a reload threw it away. The field keeps one
draft per runtime and section in the workspace draft store, under the panel's
one view owner. It saves after a 500 ms pause in typing and at once when the
field unmounts or the page hides or unloads, and an added entry clears it.
Drafts typed before knowledge became global sit under the old per-project owner
or, older still, in the chat composer's store (`lib/chatDraftPersistence`,
composer key `knowledge:<note|todo|plan>`). The field adopts the current
project's old draft the first time it shows there; when the field already holds
other text, the old draft waits beside it as an input to restore.

With no notes yet, the notes tab shows only the field: its placeholder already
says what goes there, and a second line repeating it was noise.

A plan is created from its title and opens straight away in the editor. Import
from a file is a button inside the same field.

## Row actions

Every row has the same actions in the same place: at most one direct control
(pin for notes and plans, send for todos), then a menu with the rest (open the
plan's session, delete). With a mouse the menu is the row's right click (Shift+F10 from the
keyboard, `KnowledgeRowContextMenu`), and the direct control appears on hover
or keyboard focus; touch screens show it always, with a ⋯ button for the menu.
An opened entry keeps its ⋯ in the toolbar.

A todo's menu includes Edit todo. Its row opens a multiline field with Save
and Cancel; Ctrl/Cmd+Enter saves, Escape cancels, and IME composition keeps its
normal key behavior. Blank text cannot be saved. The draft stays local through
peer refreshes and save failure. A successful edit replaces only that item's
text through PATCH, retaining its completion, position, id and creation time.
The editor is keyed by runtime, and a move to another project leaves it
open: the todo is the same one there. A todo removed elsewhere is refreshed away
and is never recreated by Save.

Editing disables reordering and that row's completion control. Mouse drag uses a
distance threshold, touch uses a hold threshold, and variable-height rows
translate without scaling while reordered. A dragged todo is offered only rows
in its own state, open among open and completed among completed, so the preview
shows where the drop lands; a drop on its own row or outside the list writes
nothing (`moveTodoOnDrop`). The row's right-click menu wraps the handle, and on
touch its 500 ms long press would open mid-drag, so the handle's touchstart
starts the drag and stops there. Writes are disabled while an edit
saves, and clearing completed items waits until the editor closes.
Todo text supports selection and copying. A plain click or Enter/Space toggles
its expansion; selecting text leaves that expansion unchanged. Only the separate
handle starts reordering.

The pin attaches a note or plan to the current session's context, and a pinned
note says so in its footer. The icon alone read as "pin to the top of the
list".

The pin attaches a note or plan to the current session's context. At rest a
pinned note says so in its footer and a pinned plan carries a small filled pin
before its date; the toggle itself shows with the other actions. Both are muted:
a pin is not a state that needs colour. The icon alone read as "pin to the top
of the list".

A plan row keeps its date in place and shows its actions over it on hover, the
date fading out underneath (`useKnowledgeYieldClass`). Reserving a column for
actions that show only on hover left an empty, highlighted slot at the end of
every row, and a row whose plan had a session got one more button that pushed
its date sideways. The session button is a menu item now. The actions take
clicks only while they show, so a plain click on the date opens the plan.

Lists are flat: todos and plans are rows with no frame, notes and memories are
tiles set off by tone (`oc-tile`). The bordered table and bordered cards they
replaced boxed a list inside a panel that is already a surface.

## Editing a todo

A click on a todo's text edits it in place: the whole text shows in a field,
Enter or leaving the field saves, Escape puts the old text back, and an emptied
field is a cancel rather than a delete. The menu has Edit too, the way in on a
phone. The click used to expand a long todo, which spent the main click on the
least needed action and left no way to edit at all. An edit sends that one todo
(`ProjectTodoChange` `edit`, a `PATCH` of its text).

Clear completed lives in the menu of a completed todo, the only rows it acts on.

A todo an agent filed under a plan (`planId`) names that plan at the end of its
row, and the name opens the plan; one that waits for unfinished todos
(`dependsOn`) carries a lock with their text in its tooltip. The same todos show
under the open plan's text (`PlanTodos`), with their checkboxes, so the plan
shows what is left of it. They stay in the Todos list as well: what to do next
should not have to be looked for plan by plan.

The send control on a todo sends directly to the current conversation. The
row's More menu also offers a new session and a new worktree session in the
current conversation's project. In a Chat a new session is a new Chat (a fresh
chat folder, removed again when the session cannot be created) and the worktree
target is unavailable. Those two targets create the session,
pick its model, agent and effort in `TodoSendDialog`, and send the todo with the
`plan.todo` magic prompt, which asks for a plan before any implementation.

"Send to current session" writes the todo into the conversation as a user
message right away, the way pressing send in the composer does. The send carries
the session's own agent and model, and the app-wide selection only when the
session has none of its own (`resolveSessionSendSelection` in
`lib/defaultSendSelection.ts`); a todo sent from the panel cannot quietly switch
a configured session to another model. When the conversation is working, the
message goes into the running turn (`delivery: 'steer'`), and an open permission
or question is superseded first, as a composer send supersedes it. A failed send
reports the error and leaves the todo in the list.

An empty main chat uses its open new-session draft. Sending captures the draft
target and current model, agent and effort, then uses the composer's existing
materialization/send path. Existing conversations keep their own selection.
A pinned chat uses its own conversation and cannot borrow the main chat's
draft. Target, directory and runtime identity are captured before asynchronous
permission handling; double clicks share one pending send. The draft's created
session ID supplies the scroll target, and a failed first prompt leaves that
created conversation available for retry.

An earlier version wrapped the todo in a Markdown code fence and appended it to
the composer, so the toast said "sent" while the user still had to press send a
second time.

## Delete with undo

Deleting a note, plan or memory hides it at once and shows a toast with Undo.
The delete is sent only when the undo window ends (`pendingKnowledgeDeletes`).
The window is a timer, not the toast: Sonner pauses a hovered toast and never
closes one without a mounted Toaster. When the delete goes out the toast is
dismissed, so Undo never outlives it. A project memory delete carries the
project it was asked in, because the panel may have moved to another project
before it runs.
Waiting beats re-creating on undo: a re-created note or plan gets a new id and
loses its pins and its origin. The pending set is module state, so the delete
still goes out if the panel unmounts; if the app closes inside the window the
delete is never sent and the entry stays. A failed delete brings the entry back
with an error toast.

## Lists never move; entries open in place

Every section works the same way: the list shows fixed-height cards, and a
click opens the entry in place of the list and the category strip, under the
Back to list row. Plans open `PlanView`; notes and memories open in
`KnowledgeEntryView`. The panel owns which entry is open (`openEntry`); Back to
list closes it, and Escape goes back too.

Notes and memories used to expand inside the list instead. Every open and close
pushed every card below it down and back up, and an expanded 3000-character note
turned the list into a wall of text. Note and memory cards keep a fixed height.

A note card has a header line with the title and the row actions, a rendered
Markdown preview of the rest that fades out where it is cut, and a footer with
the source ("From chat" links to the message the note came from), the date and
the pin state. A note's title is its first non-empty line with Markdown markers
dropped. A link in a preview opens the link.

An open note is `NoteEditor`, a CodeMirror editor that is always editable and
always reads as formatted text: headings, emphasis, code and links keep their
look while you type, and Markdown markers (`#`, `**`, backticks, link targets)
are hidden except on the lines the cursor is on. List markers show as bullets.
Without focus every line is formatted. An earlier version opened the note
rendered and swapped it for a plain textarea on click, so the same note looked
like two different things depending on whether you were touching it. Escape
leaves the note; the toolbar carries the source, date, pin and menu. The stored
text is plain Markdown either way. The editor loads lazily, since it brings
CodeMirror and most visits never open a note.

An open memory has its title and text as plain fields that save on blur and
when the entry is left. A save carries the project the memory was opened in,
because switching to a session of another project is one way to leave it.
The toolbar shows the new/changed badge, the scope and
the type. `MemorySection` stays mounted while one is open, so the "last looked"
mark is not advanced by opening a single entry.

An entry deleted elsewhere while open (an agent, another window) closes, and a
delete from the open entry's menu closes it before the undo toast appears.

## Plans open in place

An open plan reads first: `PlanView` opens on the rendered preview, without the
`# Title` line the toolbar already shows. A plan with nothing under its title
opens in the editor, since there is nothing to read yet. The toolbar has the
title and progress, Implement as a worded button with its menu (new session,
worktree, or "Run on several models" outside the phone), the preview toggle, and ⋯ with the rest: Improve, Read aloud, Copy,
the pin, the session and Delete.

Improve and Implement were two icons that each opened the same menu, and
neither said what it did without a hover.
Pins come from `useSessionKnowledgePins`, so pinning in the open plan and in the
list beside it shows in both at once. It reads `useSessionKnowledgeStore`, the
store Work status and the phone's pinned row read too, and writes through that
store's one writer, so an unpin in any of them shows in the others at once. The
store keeps pins per session: a read that started before a toggle is read
again, and a toggle that ends after a session switch lands on its own session.

Clicking a plan replaces the list with its editor under the Back to list row, as
for every entry. Sending the reader to another tab to read a plan made them
leave the surface they were browsing.

The editor is `PlanView`, lazily imported — it is a large view and most panel
visits never open one. It scrolls itself, so the content column stops scrolling
while a plan is open; two scrollbars for one document is what nesting them gives.
The open entry and reading positions are one set per runtime, so a move to
another project keeps them. The phone opens a
plan an agent shows, or one picked in Work Status, in its own fullscreen
surface (`MobileApp`); the drawer's list opens plans in place.

A plan an agent shows (`knowledge.show`) opens the same way. The desktop layout
turns the request into `useUIStore.openProjectKnowledgePlan`, which opens the
Knowledge surface and leaves a `projectKnowledgePlanRequest`. The visible panel
takes the request and opens the plan in place, and Back returns to the category
that was showing. A project id on the agent's event is ignored: there is only the
one store to open it from.

Agents change saved plans too, through the knowledge tool or by editing the
plan's file directly. An open, visible plan with no unsaved edits takes the
new text: at once for a save through the API, which announces itself, and
within two seconds for a file edit, which `PlanView` finds with the same
`fileContentPoller` the file panel uses. Unsaved typing is never replaced; the
next save writes it over the agent's version. The editor ignores its own echo
of text it was handed, so opening a plan no longer writes it back.

### Progress and the session working on a plan

A plan row and the open plan's title show how many steps of its `## Steps`
checklist are ticked ("2/4"), and a check once all are; the server counts them (`project-context`, *Plan
progress*). The check is a mark only: finished plans are deleted from the row menu,
not archived. Agents tick steps with their own file tools, which announce
nothing, so `PlansSection` re-reads the list every 10 seconds while it is
mounted and the window is visible. The answer carries counts, never plan text.

Implement and Improve in `PlanView` record the session they create on the plan
(`linkPlanSession`), and the row's menu and the open plan's menu get an item
that opens that session. A run on several models records its first lane, and
the same item opens the run's overview instead while the run lasts. A
failed link costs only the button and never holds up the send. A plan an agent
picked up on its own has no session to show.

`PlanView` receives the plan id only; load, autosave, the file poll and the
open plan's todos all go to the one store. Implement, Improve and Run on
several models use the current conversation's project (`useConversationProject`)
for the new session, its magic prompts and the multi-run composer. In a Chat,
Implement and Improve start a new Chat, and the worktree target and runs on
several models are unavailable; with no project at all the send actions are
disabled. Plan files live outside every repository, so the open plan polls them
every two seconds and starts no repository file watch. The context panel has no
plan surface anymore: OpenCode 2.x dropped plan mode, and saved plans open
here. Persisted `plan` tabs from older builds are dropped on rehydrate as an
unknown mode.

## A note opened by request

The phone's pinned row opens a note here (`projectKnowledgeNoteRequest` in
`stores/ui`, set by `requestProjectKnowledgeNote`). The panel completes the
request only while it is visible and shows the request's project on the same
host. A note it already holds opens at once, over an open search and another
open entry; leaving an open note saves what was typed in it. A note it does not
hold earns one forced read first: a cold Notes tab is still loading, and
`NotesSection` drops an open id it cannot find. After that read a note still
absent is reported as gone, and a read that failed is reported as failed, never
as a missing note. The request is dropped when it names another project or
host, and when the panel is hidden after it was visible (the drawer closed, or
another tab was chosen), so it cannot open on a later visit. A request that
arrives while the panel is still hidden waits: the row asks only once the drawer
agreed to open. The opened note stays open in the drawer, as one opened by hand.

Only the phone's row asks. The desktop has no caller and the request is not
routed to a detached context window.

"From chat" on a note calls `onNavigatedToChat` when a chat is selected for it
(`onArrive` of `openSession`): at once for a known chat, after admission for one
the list does not hold, or at the new id of a chat that moved. A chat that could
not be opened, or one another choice overtook, never calls it. The phone's drawer
covers the chat and closes on it; the tablet's side panel sits beside the chat
and passes nothing, so it stays open.

## Pins belong to one session

Notes and plans are shared by every project, but attaching one writes its id to
the current session metadata. Other sessions do not inherit it. Pinning is
offered on every entry. In a machine session a pin is a copy: the hub sends the
entry's text along and stores the pin as `hub:knowledge:<id>`. Pins copied
before knowledge became global (`hub:<project>:<id>`) still count as pinned, and
unpinning removes the exact id that matched. A pin made
while a new-session draft is open lives on that draft and transfers only to the
session created by its first message. Work status lists and detaches draft pins
before that first message, then reads them from the created session metadata.

## Memory is not a fifth kind of note

The first three sections hold what the user wrote. Memory holds what the **agent**
wrote for itself, in its own store (`packages/web/server/lib/agent-memory`) and
through its own client (`useAgentMemoryStore`). They share the panel and nothing
else — keeping the stores apart is what stops an agent mistake from landing in
the user's notes.

Two consequences shape this tab:

- **Entries are editable.** A memory worded badly enough to mislead should be
  fixable where it is read; deleting it and hoping the agent learns it again,
  better, is not a repair. The panel edits through `PATCH`; the agent rewrites
  through `memory.save`, by wording or by `memoryId`.
- **Nothing gates the agent, and nothing asks the user to click.** An earlier
  version had a confirm button. It was theatre: the agent already had the
  memory whether or not the button was pressed, so the click bought the user
  nothing. Entries now carry `new` and `changed` badges derived from
  `createdAt` / `updatedAt` against a per-scope "last looked" mark, and looking
  at the tab is the acknowledgement. Nothing about review is stored server-side.
- **The tab opens on a scope with entries.** Starting on an empty Project
  scope read as "no memory at all" while About you had entries; once the user
  picks a scope, it stays theirs.
- **The scopes are a switch, never one merged list.** A claim about the user
  reaches every project, so which store an entry sits in is the most important
  thing about it and must not be something the reader has to infer. The switch
  is a chip group, not a tab strip: it picks which store you are reading, not
  which view you are in, and the pressed state reads plainly against the
  panel background.

The mark is frozen while the tab is open and advanced on the way out, or every
badge would clear the instant the tab appeared — the one moment the user is
trying to read them. Each project keeps its own mark, so opening one project
cannot silently clear another's badges.

The store is loaded by `useAgentMemorySync`, called from both app roots (`App.tsx`
and `apps/MobileApp.tsx`; the phone once had no call, so it showed no memory and
sent no memory index), and reloads on
`openchamber:agent-memory-changed`, because the agent writes mid-turn through
its own tool. It feeds this panel only — what a session is told about memory is
decided server-side by `packages/web/server/lib/session-knowledge`, so it
reaches sessions that have no UI at all and survives compaction.

`useProjectContextOwner` is the client authority shared by this panel's memory
tab and actions and the memory sync. It resolves managed chat directories to the Chats root and a
worktree to its project before either consumer touches a store. The server uses
`agent-memory/project-resolution` for the same worktree rule. Keying by a
worktree session directory would file memories under a project nothing reads.

Project memory is rendered only when the store's `projectPath` matches the
panel owner. An owner switch hides the previous project's entries before the
new request starts. A failed request marks the new owner unavailable instead of
presenting that hidden list as authoritative empty memory.

The memory scope choice, memory drafts and memory scroll positions stay per
project under `projectKnowledgeViewKey`, the view owner every knowledge tab had
before knowledge became global, so they survived that change; the open memory
entry lives with the panel's other view state.

Turning the switch back on re-reads the store only after the setting has
finished being written. The switch flips the client immediately, which makes the
panel ask the server straight away — and mid-write the server truthfully answers
"disabled", which used to latch the tab hidden until a restart. Loads are also
sequenced, so that stale answer cannot land after the good one.

`agentMemoryToolEnabled` is one switch for the whole feature: it removes the
tool from the agent, this tab from the panel, and the index from new sessions.
The tab also hides when the server reports the surface disabled, so a stale
client cannot keep showing memory that is off. A persisted `memory` tab
selection falls back to `notes` rather than opening a tab that no longer exists.

### Tidy up

Agents save as they work and rarely come back to an entry, while the code and
decisions under it keep moving. Tidy up, beside the scope chips, starts a new
session in the project (`memoryTidy.ts`) with the default model and agent
(`lib/defaultSendSelection.ts`), sends the `memory.tidy` magic prompt with every
entry of both scopes in full, and switches to that session. The agent checks the
entries against the project, deletes, merges and rewrites by `memoryId` on its
own, and ends with a report. A reversed decision is rewritten to the one that
holds now with a line on what it replaced, never just deleted: the abandoned
choice and its reason are what the code does not keep. Two contradicting
entries are settled by their dates when the newer one records a decision; the
agent asks only when it merely proposes one or the dates cannot tell. Nothing waits
for approval and nothing is backed up: if the user disputes a change, the agent
restores it from the text it was given.

The button is disabled until both scopes are loaded for this project and hold at
least one entry. A scope that failed to load would reach the agent as an empty
list, and it would tidy against half the store.

### Dreaming

With Organize memory on (Settings, under the memory tool), the server tidies the store
on its own in a session nobody sees (`packages/web/server/lib/agent-memory/DOCUMENTATION.md`).
The panel shows only the last pass of the scope on show, one line under the
chips: when it ran, how many entries it merged, removed and rewrote, and Undo.
There is no review and no notification: checking memories by hand is the chore
dreaming removes. Undo puts back the store as the pass found it and keeps what
was written after the pass. When the pass found project entries that belong in
the project's agent docs, a second line counts the ones still in memory and
offers Move: it starts a visible session (`memoryTidy.ts`, the `memory.toDocs`
magic prompt) that adds each entry to the right AGENTS.md, skill or module doc,
deletes it from memory and leaves the edits uncommitted. The pass itself never
writes to the repository; moving is the user's click, in a session they watch
and a diff they review. The lines come with `/api/agent-memory/all`, so they are
as fresh as the list, and a pass that ends announces itself with the same
`openchamber:agent-memory-changed` event a tool write does.

## Data flow

Storage is server-owned; see
`packages/web/server/lib/project-context/DOCUMENTATION.md`. The panel never
touches `/api/fs/*` and never handles a plan path — plans are addressed by id.

```
useProjectContextStore  ->  ProjectNotesTodoPanel  ->  sections
      (server cache)          (load + shared write)
```

There is deliberately no cross-panel event. An earlier version broadcast
`openchamber:project-notes-updated` / `openchamber:project-plan-saved` on the
window and every mounted panel re-read the whole config in response. Writers now
mutate the store and readers re-render from it.

Changes from another client reach the panel through `lib/projectContextSync.ts`. It listens on the existing control stream and requests an authoritative refresh of the one store on every `openchamber:project-context-changed` event, whatever project id the event names (the server sends `knowledge`). Reopening the panel, returning to the foreground or online, and reconnecting the stream also refresh it. Bursts coalesce, with one trailing refresh when a change arrives during a read. Hidden or offline documents admit no new reads. A move to another project reads nothing: the data is the same. A runtime switch resets the store and restarts the observer.

The desktop context panel and the mobile keep-alive drawer pass `visible` through `ProjectContextPanel`. Passing `visible: false` stops observation without unmounting the panel's local note drafts. An open note with unsaved typing still keeps its own body when a fresh server snapshot arrives.

The data layer (`lib/projectContextApi.ts`, `stores/useProjectContextStore.ts`)
talks to `/api/knowledge` and holds one entry: notes, todos and plans with its
own load state, write chain, mutation revisions and rollback. A missing store is
authoritative empty data; a failed read keeps the last good snapshot.

### Why knowledge is one global store and not per project

The maintainer decided that notes, todos and plans have no project. The panel
used to render every registered project's store as one flat list without
headings, each with its own drag context, so todos from two projects read as one
list that could not be reordered across them. One store gives one list, one drag
context and one draft per section, and every project, session and chat sees the
same entries. Agent memory keeps its own store and its project scope (*Memory is
not a fifth kind of note*).

## Where writes live

Notes, todos, and plans each have their own routes, so each section owns its
writes end to end and no section has to persist a neighbour's state alongside
its own. `NotesSection` and `PlansSection` call the store directly. Todos still
route through the container only because the container already holds the list it
sorts for display.

Adding, editing, checking, unchecking and deleting a todo send that one item
(`ProjectTodoChange`), while the panel shows the whole next list at once. Agents
add todos through their own tool, and a whole-list write from a panel that has
not refreshed yet would erase what an agent just added. Reordering and "clear
completed" still send the whole list; a drag that changes nothing sends
nothing.

An earlier version wrote notes and todos together in one request. That forced
the container to own the notes draft, because otherwise a todo toggle would
persist whatever notes were last committed and discard unsaved typing. Splitting
the routes removed the coupling rather than managing it.

## One scroller

The sections are tabs, not one stacked column. Stacking gave each list its own
scroller inside the panel's scroller, and it only got worse as lists grew. With
tabs there is exactly one scroller: the section body. The host
(`RightSidebarTabs`) therefore sets `overflow-hidden`; putting a scroller there
again would nest one inside the other.

The active section, open entry, todo expansion/edit state and reading
positions persist per runtime in the workspace view store under one owner
(`knowledgeViewKey`), on every surface. The command palette and agent plan-open
requests select that same state owner. A panel remount or app restart restores it without
opening every other project or starting background reads.

The lists show every entry in the selected category or memory scope. Old saved
search fields are ignored. Scroll positions saved without a filter still apply.

## Restored input

New-entry fields, todo edits, notes, memory and plan editors keep their unfinished
text locally. A submitted new entry remains a separate pending input until its
request succeeds, alongside any next text. Failed or interrupted additions can be
restored without replacing newer typing, and restoration never posts them again.
A todo removed elsewhere keeps its draft in a read-only recovery field while
other todos remain usable. A recovered buffer does not trigger autosave, blur-save or a
close-time write until the person edits it or explicitly resumes it. A fresh
read matching the saved baseline permits normal editing; a different value
shows the restored draft and pauses saving until the person chooses Save
restored draft or Use latest content. Read failures keep the recovery target.
A confirmed deletion leaves unsaved text readable and unsaveable instead of
recreating the deleted item. Save acknowledgement is tied to the exact text and
owner, preserving newer input after slow responses and rollback.

### Why recovery keeps a confirmed baseline

An optimistic note or todo may temporarily equal its draft before the server
rejects the write. Treating that display value as confirmation drops the input
on rollback. Only a successful owning write acknowledges it; a restored buffer
is compared with an authoritative load before any automatic save is allowed.

## Invariants

- An unmounted add field writes no draft after a newer field takes ownership.
  Failed-add restoration targets only an empty draft of the same section, so it
  cannot overwrite subsequent typing.
- Note editor views are built once per mounted note and read current callbacks.
  External bodies arrive only after local edits save. Leaving the note flushes
  pending keystrokes before the debounce can discard them.
- Formatting hides markers only outside the selected lines. Code and fences keep
  their typed content, ordered lists keep their numbers, and stored text remains
  unchanged Markdown.
- Returning from an entry restores its section's scroll position and focuses the
  card or plan button that opened it. Switching sections forgets that position.
- A created plan opens only while its list is still mounted in the same
  runtime. Show-plan requests run after section resets so those resets cannot
  immediately close the requested plan.
- Pending-delete entries stay hidden until the store drops them, preventing a
  flash between the deadline and refreshed data. Note and plan keys are
  `note:<id>` and `plan:<id>`; global memory deletion keys are shared across
  projects because the underlying memory store is shared.
- Withheld memories stay visible with their warning so the user can inspect the
  entry excluded from agent context. Empty memory edits restore the prior value
  because the server rejects blank writes and deletion is a separate action.
- Imported plans split their title and body with the server's rule to preserve
  the author's heading. Todo send prompts come from the current conversation's
  project, also when the destination is a new worktree.
- **An open note keeps a local, debounced draft.** Writing on every keystroke
  would put a request behind every character, and re-reading the store each
  render would fight the caret.
  The body-save callback stays stable across owner refreshes, so peer updates cannot restart the pending autosave timer.
- **An external note change is adopted only while the open note is untouched** since
  its last save. "Add to notes" from a chat selection must reach an open panel,
  but must never overwrite what the user is typing.
- **A failed save leaves the typed text in the open note.** The store puts the
  old body back, and the editor does not adopt it: it takes no body while a save
  is open, and afterwards counts the draft as unsaved, so the next edit, blur or
  leaving the note sends it again. Saves are told apart by attempt, not body:
  only a failure of the latest send marks the draft unsaved, so a failed earlier
  send of the same text does not. There is no timed retry. If that last send
  fails too, the text goes with the closed note. The store rolls the list back
  to the body the server last confirmed, once no later save of that note is open,
  so an earlier unsaved body never stays on the card.
- **A save echo leaves the open draft's whitespace intact.** The store trims
  note bodies for persistence, so the editor compares the stored body with the
  trimmed last-saved draft before treating it as an external change.
- **List cards never change height.** A note card shows its title and a short
  clamped preview; editing happens in the opened note, never inside the list.
- **A blanked note body is never persisted.** The server rejects it, so the row
  restores its last saved text on blur rather than showing a phantom failure.
  Deleting is an explicit action.
- **A load failure never blanks the panel.** The store keeps the last good
  snapshot; the panel toasts once, and only when nothing had loaded yet.
- **Completed todos sink to the bottom.** The display sorts them there; item
  writes store them last too, and a drag moves a todo only among todos in its
  own state and stores what the user dragged.
- **Plan creation is not optimistic.** The id and file name come from the
  server, and a row that cannot be opened is worse than a brief wait.

## Why list rows share one tooltip

The lists are not virtualized and every row keeps its buttons mounted, so a
tooltip per button would mount several tooltip roots per row. A control in a
list carries its text in `data-row-tooltip`, and `DelegatedTooltip`
(`ui/row-tooltip.tsx`) listens on the panel and anchors one tooltip to it. That also covers the same
controls in an open entry's toolbar. It answers a mouse or the keyboard; a touch
gets no tooltip on these controls.

## Pinned context

The pin toggle on a note or plan attaches it to the current session or draft.
Assembly and delivery live in `packages/web/server/lib/session-knowledge`.

## Related

- Store: `packages/ui/src/stores/useProjectContextStore.ts`
- HTTP client: `packages/ui/src/lib/projectContextApi.ts`
- Plan viewer/editor: `packages/ui/src/components/views/PlanView.tsx`
- User docs: `packages/docs/content/docs/notes-todos-plans.mdx`

## Dictation

The note and todo composers carry `InlineDictationButton`, which shows
only where the chat composer's mic would (dictation enabled, capture supported,
not VS Code). The transcript continues the field's text instead of adding the
entry, so a misheard word can be fixed first. It does not answer the
`toggle_dictation` shortcut: that key belongs to the chat composer, and two
listeners would start two recordings. The transcript is appended to the draft it
was started in: the field's entry in the workspace draft store
(`stores/useWorkspaceDraftStore.ts`), or the field's own text when it has no
workspace owner.
