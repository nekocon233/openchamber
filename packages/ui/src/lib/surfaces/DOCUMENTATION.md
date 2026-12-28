# Context Surfaces

## Purpose

`packages/ui/src/lib/surfaces` owns the declarative registry of context panel
surfaces — the desktop workspaces switched by the rail of icons
(`components/layout/ContextPanelRail.tsx`, pinned at the start edge in editor
layout, or docked to the right or bottom edge in classic layout) and rendered
in the zones
around the chat by `components/layout/ContextPanel.tsx` (one per zone) and
`components/layout/ContextSurfacePanes.tsx`.

## Model

Full-screen extension pages are separate from this rail registry. `contributes.page` appears in one sidebar-header menu and uses `useUIStore.openGuestPageId`, the same mutually exclusive main-page lifecycle as Archive and Scheduled tasks. It mounts `PluginPane` with `surface="page"`, closes on runtime switch/uninstall/disable, and is not persisted. `openContextSurface` and the guest's `openSurface` cannot open a full-screen page. `openPage` opens only the calling extension's own declared page. Work Status sections (`contributes.statusSection`) are not rail surfaces either: they mount `PluginPane` with `surface="status"` inside the chat's Work Status panel and never open a tab. The entry-point restrictions below describe context-rail surfaces only.

- A surface maps 1:1 to a `ContextPanelMode` tab mode in `useUIStore`.
  Built-in modes stay a closed list. Installed guests add `plugin:${id}`
  surfaces through `extras` on `sortContextSurfaces` /
  `getVisibleContextRailSurfaces`. Do not copy guest types out of
  `@openchamber/sdk`.
- The rail's icons scroll when the window is too short for them (too narrow,
  for a rail at the bottom), without a
  scrollbar, with the scroll fades drawn as bands in the rail's background
  colour (`ScrollShadow` with `surface`), never a mask, which would keep a
  GPU texture the height of the rail. Its configure button stays after the
  scroller, always in reach.
- `availability: 'always'` surfaces are always present on the rail.
  `availability: 'has-content'` surfaces (chat) are hidden from the
  rail until a tab of their mode exists, and stay visible for as long as one
  does — they must not disappear while in use.
- Native task information is shown in Work Status. The retired `tasks` mode
  and its mobile workspace tab have no entry point. Persisted task tabs,
  dimensions and placements are discarded by the known-mode validator.
- In classic layout, `defaultWidth` is the panel width in px, used until the user resizes that
  surface (640 for the wide surfaces, 540 for most, 480 for Git; guest panels
  540). A resize is remembered in px per mode in
  `useUIStore.contextPanelByDirectory[dir].widthByMode` and restored on reload.
  The width does not follow the chat area: a sidebar toggle or a window resize
  leaves it alone, and it only narrows when it would leave the chat less than
  its minimum column. `ContextPanel` keeps the chat area's width as state only
  while it decides something (expanded, or that ceiling binds), and applies a
  change that arrives during a side-column animation once it ends. Older
  builds also stored `widthFractionByMode`; hydration ignores it and keeps the
  pixel width the same resize stored.
  In classic layout the file surface stores its full editor width under `file`. Without an
  editor, the panel uses `contextEditorTreeWidth`, the same pixel width as the
  docked file tree. Resizing the tree-only panel updates that shared tree width
  without changing the zone's width. Old `file-tree` width entries are
  discarded on hydration. Tree-only mode temporarily suspends panel expansion;
  reopening the editor restores its previous expanded state. The tree docks
  to the side `fileTreeSide` names (right by default, Settings › General ›
  Navigation) and stays aligned there at its saved width during the panel's
  collapse transition. The header's two layout icons keep their places and
  toggle whichever column stands on their side.
- Editor layout uses one device-local `editorToolPanelWidth` for all side tools,
  including the directory and guest panels, across projects. It starts at 320 px.
  Switching tools preserves the column width; resizing one saves the shared width
  on release. The directory tree fills that column. Classic per-mode widths and
  the classic tree width keep their values. Bottom panels follow the chat width
  and retain their per-mode heights. The fit controller uses the shared width too,
  so a tool switch alone does not fold other columns or open an overlay.
- Rail order is user-reorderable and persisted globally in
  `useUIStore.contextRailOrder`; `sortContextSurfaces` applies it on top of the
  registry's default order and appends any missing surfaces.
  `ContextRailSurfacesDialog` edits this same order with drag handles beside
  the visibility checkboxes (`SettingsSortableVisibilityList`, which the phone's
  workspace tab settings also use; those tabs keep their own per-device order
  and hidden set, `lib/mobileWorkspaceTabs.ts`, and an extension that opted
  its panel into the phone is one of them under the same `plugin:<id>` id),
  including hidden panels. Mouse, touch and keyboard
  drops update the rail immediately; visibility changes and "Show all" preserve
  the order. Dialog reorders retain saved ids of unavailable extensions at the
  end of the preference. Escape cancels a drag before closing the dialog.
- `getVisibleContextRailSurfaces` is the single visibility filter shared by the
  rail and the global surface-switch shortcut (`switch_context_surface` in
  `lib/shortcuts`): it drops surfaces the user hid
  (`useUIStore.contextRailHiddenSurfaces`, edited from the rail's trailing
  configure button — `ContextRailSurfacesDialog`),
  drops the walkthrough on VS Code and below `WALKTHROUGH_MIN_WIDTH`, hides the Tracker
  unless a source-control account is connected (signed in from Settings →
  Integrations) or an item is open in it. CI and Issues require a connected
  GitHub account and stay hidden on VS Code. With current-project scope,
  GitLab hides CI and another known host hides Issues. With all-projects
  scope, GitHub projects keep both surfaces reachable from another host's
  workspace. Issues stays reachable during discovery so it can resolve a
  nested checkout. The filter also hides `has-content` surfaces
  until a tab of their mode exists. Both consumers use it so the digit shown
  on a rail badge always maps to the same surface the shortcut opens.

## Zones

Surfaces open in one of three zones around the chat (`lib/workspace/zones.ts`):
`right` (the context panel), `left` (before the chat)
or `bottom` (under the chat column only; the side zones
keep the full height). The chat is always the centre and cannot move.

Settings > General > Navigation offers `workspaceLayout`, a profile preference
for desktop web, PWA and Electron. The default `editor` layout
puts the session list at the line's start, followed by the rail, left tool zone,
resident file editor, framed chat and right tool zone. The
global titlebar holds session entry points, project identity and native
window controls. Conversation title, tabs and actions occupy the chat frame's
header. RTL mirrors this order.
VS Code, hosted mobile and Capacitor keep their own layouts.

In classic layout, the rail docks to the right edge or the bottom edge (Settings › General ›
Panel rail position, `setContextRailDock`), and its edge is the zone a surface
opens in until the user moves that surface: right for a rail on the right, bottom
for a rail along the bottom (`*` entry in `contextSurfaceZones`). A bottom rail
is a row under the workspace, from the session sidebar to the window's edge, with
its tooltips above it. Moving the rail takes the surface on screen along, in every
project, and collapses an expanded zone. In editor layout, the rail stays pinned
at the start edge and defaults surfaces to `left` regardless of the classic rail
dock setting.

Every surface without a manual placement follows the layout default: left in
`editor`, or `railDockOf(placement)` (`right` or `bottom`) in `classic`. This includes every built-in and guest panel,
including guests installed after the layout was selected. Tool entry points use this rule, including the rail and shortcuts. In editor
layout document links select the resident editor without switching tools. Explicit
zone commands and the Work Status card retain their own zone.

Manual placements survive layout changes, repeated settings applies and hydration.
The `file` placement controls the directory panel in editor layout. The file
editor is a fixed host, outside the draggable zones. It remains visible with
an empty state when no file is open. `FileEditorPane` moves one `FilesView`
instance between that host and the classic file panel through `MovablePane`.
The file tree side and editor visibility preferences apply only to classic
layout; entering editor layout leaves their saved values alone.

Changes has one document tab in the resident editor. Its file list stays in
the tool zone and its comparison toolbar and details occupy that document.
Opening Changes from the rail opens both; picking a listed file selects and
navigates the document. The list and document close independently. Selecting
an existing document does not switch the tool zone. Moving the Changes tool
moves only the list. Classic keeps its combined Changes view.

Remote Desktop (`plugin:openchamber-builtin-desktop`) also lives as a single
tab inside the resident editor in editor layout, with its `setStatusControls`
connection button portalled into the editor header while active. Clicking its
rail icon toggles or activates that middle tab. Classic layout hosts it in a
zone panel. Chat links routed to Remote Desktop open it in window fullscreen
without resizing the workspace split.

Open sessions and New session stay at the titlebar's start. Open sessions shows
the complete session browser in a dropdown below its button. Selecting or
reselecting a session closes it, as do Escape, clicking outside, and the trigger.
This picker owns local open state and does not toggle or persist sidebar width
or visibility. The existing sidebar shortcut keeps its own behavior. The session list
has no titlebar strip or window-edge peek in editor layout and resizes from
its inner edge. The rail's top button (`layout/SessionsRailToggle`) shows and
hides it: pressed while the column is open, and the one control left at the
line's start once its width is zero. Classic keeps the rail at the end and gets
no such button; the hover peek there stays as it was. The main chat frame cannot
close or move into a tool zone.
In editor layout the session column is a framed card like the editor and chat:
the same hairline edge, 10 px radius and background, flush with the top and
inset by 4 px on both inline sides and the bottom. Its saved width is the whole
column, gutter included, and the fit controller keeps counting that width. A
narrow window floats the same card over the chat and keeps its scrim and
dismissal. Classic keeps its full-height divider.
Adjacent editor-layout cards leave a 0.25 rem gap. The bottom tool aligns
with the chat frame; classic layout keeps its existing gutters.

Editor and chat start with equal shares. `editorChatSplitRatio` is device-local;
`EditorWorkspaceColumns` clamps the editor to 320 px and chat to 400 px, including
their gutters, and saves only when a drag ends or a keyboard adjustment completes.
`EditorWorkspaceFit` folds sessions first and then side tools when those minimums
would not fit. It restores only panels it folded automatically. Manually reopening
a panel in that space makes it an overlay; at most one overlay is open. Its
trigger, an outside click or Escape closes it. Editors, terminals and open menus
retain their own Escape handling. Enough room docks an open overlay again.
On the first measurable fit, a saved open PR, Issues or CI tool can float as it
does when opened by the user. The most recently used repository tool takes the
overlay when multiple saved zones compete for space.

Panel width limits reserve both fixed columns and exclude floating panels.
The fit controller measures the frame including navigation and reserves the
rail width once. Tool sizing and drag targets measure the inner row, which
excludes navigation and the rail.
The bottom zone and its drop target measure only the chat column. Side drop
targets exclude sessions and the resident editor's interior. Work Status measures
chat plus the right slot, excluding the editor. The left zone expands over the
tool row, leaving navigation and the rail accessible.

- Placement is per surface and per device: `useUIStore.contextSurfaceZones`
  records explicit `left`, `right` or `bottom` choices, plus an optional `*`
  entry (`bottom`) for the classic bottom rail dock. Missing modes follow
  `getDefaultContextZone(workspaceLayout)` in editor layout (`left`) or
  `railDockOf(placement)` (`right` or `bottom`) in classic layout. Zone
  resolvers require that default explicitly, so rendering, opening and
  visibility agree.
- A layout change or hydration rehomes visible tabs atomically with the layout.
  When visible tabs meet in one zone, the most recently touched wins; ties keep
  the destination's existing tab. All tabs and dimensions survive. Closed
  surfaces stay closed and a relocated visible tab opens without expansion.
- Store version 25 preserves explicit right placements. Older saved left and
  bottom choices remain explicit; an omitted choice follows the layout. Earlier
  versions did not distinguish a manual right placement from the old default.
  Hydration reconciles already-open panels, including an existing editor layout.
- Each zone works like the right panel always has: the rail switches what it
  shows, multi-instance surfaces list their instances in its strip, and it
  closes, expands (one zone at a time) and resizes on its own. Per directory,
  the right zone keeps the panel's original top-level fields and the other two
  live in `zones`; read them through `getZoneView` / `resolveZoneActiveTab`,
  which never return a tab whose surface is placed elsewhere.
- A surface moves by dragging a rail icon out of the rail, a tab out of its
  strip (the zone's own, or a surface's own such as the terminal's, through
  `zoneSurfaceDragContext`), or a zone header anywhere no control takes the
  pointer (`components/layout/zoneDrag.ts`; a native listener, since surface
  toolbars are portalled into the header), or from "Move panel to …" on a
  tab's or rail icon's context menu. Targets are
  measured once at drag start; the layout changes once, on drop
  (`moveContextSurfaceToZone`). A surface that was on screen stays on screen
  in its new zone, in every project; one that was not is opened by the drop.
- By default each folder remembers its own open surfaces. With Settings ›
  General › "Remember open side panels for each folder" off, the same ones are
  open in every chat: `useUIStore.sharedContextPanels` lists them (null while
  the setting is on). The rail applies the list when a directory comes on
  screen (`useSharedContextPanels`), through `openContextSurface`, so a surface
  tied to a folder shows the folder on screen, also when it was already open
  there on another folder or chat (a tracker item keeps its project). One that is not available there
  leaves its zone closed and opens once it is; in the folder already on screen
  nothing else reopens, so a surface closed for room stays closed. A user's open or close changes
  the list; a close the app makes for itself (no room, an extension or
  Workflows gone, safe start) passes `onlyHere` and does not. A pinned chat or
  a comparison belongs to one chat, so it never joins the list and stays where
  it was opened. Safe start leaves the list alone and does not apply it.
- Keep-alive surfaces mount once in `ContextSurfacePanes` and are portalled
  into the body of their zone (`MovablePane`), so a move keeps the editor's
  unsaved text and undo, the terminal session and the walkthrough's place. An
  Electron webview reloads whenever its element moves, so a browser tab
  reloads when its surface moves to another zone; nothing else moves it.
- In classic layout the chat keeps 400 px: a side zone that opens without
  room folds the session sidebar, then closes the other side zone, and both
  come back when it closes (`ZoneFitArbiter`, `lib/workspace/zoneFit.ts`). The
  side the sidebar folded for is stored with the device's layout
  (`sidebarFoldedForSide`), so it also comes back after a reload.
- Expanding a zone never covers the chat. The zone stays in the layout and
  leaves the chat a column: the one the user resized it to while expanded
  (`useUIStore.contextZoneExpandedChatSizes`, px per zone), else as wide as
  the session sidebar; at least 320 px either way (200 px of height beside
  the bottom zone; a row under 640 px wide leaves less, since a zone keeps
  320 px). The expanded zone keeps its resize handle; a drag there sets what
  the chat keeps and leaves the docked size alone, so the docked and the
  expanded zone each keep the size the user gave them. The chat's size is
  stored, not the zone's, so a wider window goes to the zone. `Mod+Shift+F`
  (`toggle_context_panel_expanded`, also the desktop View menu; a no-op in
  VS Code, which renders no context panel) expands the
  zone holding focus, else the first one on screen, else opens the right one
  expanded, and collapses an expanded one (`lib/workspace/toggleExpandedZone.ts`).
  The session sidebar folds while a zone is expanded, so the chat column
  takes the sidebar's place. Collapsing gives the sidebar back unless the user toggled it
  in between (`ZoneFitArbiter`). The zone takes the row as it will be once
  the sidebar has folded, so it grows in one move with it.
- Another window's placement snapshot is adopted through the `storage` event
  (`zoneSync.ts`); each window keeps its own tabs and visible state. An empty
  map restores the layout default, while an absent field or unreadable event
  leaves the current placement alone. Adopting a snapshot records only explicit
  choices, including choices that currently equal the layout default.
- A surface moves between zones whole; its tabs never split across zones.
  Showing a reference page beside a form by dragging one `pages` tab to
  another zone was weighed and rejected as not worth building.

### Why the rail's edge is an entry of the placement and not a setting of its own

Every reader of a surface's zone already takes the placement (`zoneOfMode`
and the helpers built on it, some thirty call sites, the panel window's
storage and the sync between windows). A separate setting would have to
travel beside the placement through all of them, and a reader that forgot it
would put surfaces on the right under a bottom rail. As the `*` entry the
default is saved, hydrated, synced to other windows and kept out of the panel
window (whose placement names every surface) by the code that already does
that for the placement.

### Why an expanded zone stays in the layout and not over the chat

It used to float over the chat with a spacer holding its docked size, so the
chat kept its width underneath and was hidden. People expand a zone to read
a diff or a page next to the agent's work and still want to write to it.
The float existed because collapsing straight back into the layout squeezed
the chat to nothing and the transcript measured its rows at that width; with
the chat column never below its minimum that cannot happen.

### Why the drag is not deferred

The zone used to apply its size at most every 100 ms and let its 240 ms size
transition carry each step, so a reflow of the chat and the surface would not
run on every pointer move. The edge trailed the pointer by 60 to 90 px, and
the transition re-laid out the chat and the surface on every frame anyway.
Following the pointer each frame costs about a fifth of the main thread with
a 120-turn session and an open editor, once the work that reacts to widths
waits for the release.

## Adding a surface

1. Built-in: add a `ContextPanelMode` value in `packages/ui/src/lib/surfaces/modes.ts`
   (the sanitizer uses `isContextPanelMode`). Register a descriptor here.
   Render the mode in `ContextPanel.tsx`. Add label/hint i18n keys.
2. Guest panel: ship a package with `openchamber.contributes.panel`. The host
  lists it from `GET /api/guests` and renders `PluginPane`. Settings →
  Extensions installs a folder path on that OpenChamber instance. A runtime
  switch clears the catalog so a previous instance cannot leave a rail slot
  from the last host. The rail paints `panel.icon` as a Remixicon glyph.
  `contributes.attach: true` or `"panel"` puts a row on
   the desktop/web chat + menu that opens `plugin:${id}`. `"dialog"` opens a
   host window around the same iframe so the guest can pick an item and call
   `attach`. New Worktree also opens that window for dialog guests. The guest
   still owns the list and HTTP. VS Code and mobile omit the row. Do not add
   a built-in mode for that guest.

## Tracker

The `pr` surface is the Tracker. Its strip lists instances like files and
chats do. The first tab is always the workspace's repository view
(`views/PullRequestView.tsx`): project PRs on GitHub, or the branch
workflow on GitLab. It sorts
first, has no close button, and `closeContextPanelTabs` and the per-surface
tab budget never remove it. Every other tab is one issue, pull or merge
request or tracker item (`views/TrackerItemView.tsx`), opened by
`useUIStore.openTrackerItem` with the item's link as `targetPath`, a dedupe key
naming the item whatever page of it the link opens (`${provider}:${IDENTIFIER}`
for a tracker item, `linear:ENG-12` as before), and the project it is read
through as `targetDirectory` (none when that is the panel's own project).
`components/sourceBoard/openTrackerItem.ts` decides that project from the
session the link belongs to, so opening an item never moves the app to
another project. A tracker item link is one a served tracker's descriptor
claims (`lib/trackers/matchTrackerUrl.ts`); a tracker the connected server
does not serve opens its links in the browser.
A project that is a folder of repositories, with no repository at its root,
reads the item through the repository under it whose remote is the link's,
origin first, then any other remote such as a fork's upstream.
`useLinkRepository` also checks other registered projects for an explicit
link. The matching checkout supplies the binding and the Changes target
while the current workspace hosts the tab.

The item tab reads and acts on the item the way the board's preview does,
with no new-session or worktree actions; attaching it to the session on screen
stays. For a PR item opened from a conversation, dispatching a merge, approval,
or request for changes closes the tab and hides its pane if the tab is active.
A link its project cannot read, the host not knowing it or no account reading
it, opens in the browser and its tab closes, but only for the click
that just opened the tab and before it ever showed the item
(`wasTrackerItemRequested`). The panel closes with the tab when that click
opened it and the tab is still the one on screen
(`closeUnavailableTrackerItem`). A tab restored on launch, or one that showed its
item before, says it cannot read it with a button to the browser, and a
failed read shows Retry. A tracker answers a missing item and a failed read
the same way, so a tracker item's tab, for every tracker, falls back only on
that first read.

An item tab's icon is its item's state glyph, the one the preview's state pill
draws (`repositoryStateLook`, `trackerStateGlyph`), and a tab in the background
colours it, so a PR merged or an issue closed meanwhile reads from the strip.
The active tab keeps the strip's text colour beside the coloured pill. Each
item tab follows its link's item while the panel is open (`useTrackedItems`,
`lib/trackedItems`); until the server first answers, the tab shows its kind
icon.

### Why each tab follows its item and not the open view handing its state over

Only the active tab's view is mounted, so a state it handed over would freeze
the moment another tab opened, and a PR merged in the background would keep
reading open. The server's followed items are pushed as they change, read on a
cadence per state (a merged PR is never read again), shared with the sidebar's
link badges and kept across launches, so a tab costs one followed item and not
a read of its own.

Changes and the walkthrough opened from another project's PR keep that
project's folder as their tab's `targetDirectory`, so they read the PR through
that project's binding beside the chat on screen. Changes then shows that PR
only: no scope switch, no last-turn or review actions, no opening files in the
editor, since none of those belong to the session on screen. Opening either
surface from the rail, or Changes from anywhere that names no folder, returns
it to the panel's own project. Such a tab is saved as the panel's own: the PR
it was asked to show is held in memory only (`usePullRequestSelectionStore`),
so after a restart it would show whatever that project has checked out.

The rail icon is the project's host: its provider's sprite icon, else the mark
the descriptor serves as an icon URL (`providerIconSrc`), or `ticket-2` for a
project with no host. While the host is still unknown the rail shows the first
registered provider, as it did before hosts were read. An open Tracker closes
after all configured instances confirm disconnection. Pending and failed
auth reads preserve the workspace's open state.

## CI runs

The `ci` surface (`views/CiRunsView.tsx`, icon `play-circle`, grouped right after
`pr` in `changes`) hosts GitHub Actions workflow runs independently of the Tracker.
`getVisibleContextRailSurfaces` shows `ci` on the desktop rail only when a GitHub
account is connected. In current-project mode, a discovered GitLab checkout
closes an open CI zone. In all-projects mode, other registered GitHub projects
keep the surface available. The zone also closes when every configured GitHub
instance confirms disconnection. Pending binding or auth reads and temporary
failures preserve the workspace's open state. An explicit run link keeps its
preview available so the viewer can see the result or open the original URL.
Clicking a linked `#PR` inside `CiRunDetail` requests that PR and opens the
Tracker (`mode: 'pr'`).

## Workflows

The `workflows` surface shows the workflow runs of the project, every
session's (`components/chat/workflows/WorkflowsPanel.tsx`), one run at a time.
Workflows belong to the project as project actions do (`lib/workflows/project.ts`):
its runs are those of sessions in the project's folder and in its worktrees, and
its saved workflows are the project folder's, also when the session is in a
worktree. The run picker, the views (agents, log, result, script) and the run's
one action share the panel header, which gives up labels as it narrows
(`useToolbarFit`).
The picker lists the session on screen's runs first, then the other sessions'
with their session named, then the project's saved workflows. A run of another
session keeps all of this and adds Open session. Running a saved workflow asks
first, then starts it in the session on screen, or in a new session when none
is open (a draft), which opens; the run is that session's as if its agent had
started it, and its report comes back there. With no runs the panel lists the
saved workflows to run. The agents view lists each phase's agents with model,
time, tokens and cost above a summary line, and a row opens to the agent's
answer; a JSON answer or result is laid out as fields, with a list of records
as one block each (`WorkflowAnswerBlock`), and the JSON itself one toggle away.
Which run it shows is per session (per directory with no session open) and
memory only (`lib/workflows/panel.ts`): the session's newest, else the
project's. The picker deletes a finished run after a confirmation; the removal
reaches every client as an event, and a read on its way never brings it back.

Its rail icon shows while the project (worktrees included) has a run or a saved workflow or a
Workflows tab is open (`useWorkflowsSurfaceShown`, and `isWorkflowsSurfaceShown`
for the shortcut). While workflows are not shown (`selectWorkflowsShown`: VS
Code, or the workflow tool off) it is absent from the rail and from the rail's
surfaces dialog, and turning the tool off closes open Workflows tabs, as
memory's tab goes with its tool.

## Shared pages

The `pages` surface is one inbox for the pages the agents shared
(`components/chat/sharePages/sentPagesStore.ts`, every retained group of this
server) and the pages other people shared with the user by link or account
(`received/receivedPagesStore.ts`). It is on the rail and in the phone's
workspace drawer wherever a server can hold pages, empty or not, so its +
stays reachable: everywhere but VS Code, and gone only when the policy turns
both feeds off (`sharePages/sharedPagesShown.ts`).

The list tab (no `targetPath`, `sharePages/inbox/`) has one toolbar row: All,
Received and Sent, a search toggle that opens a field in place of those three
(title, person, and for a sent page the chat it came from), the archive toggle
and +. Below it is one flat list in three captioned groups, each newest first
(`inbox/inboxModel.ts`): Needs you (a page waiting for the user's answer or
PIN, a message draft not sent, a recipient whose delivery needs the user's
choice, a failed send, an answer that never reached its chat), Waiting for
others (a sent page with a recipient still able to answer), and Recent. The
archive shows archived pages only, as one list. Each row is two lines: the
title with a muted direction mark and a muted status glyph (red only for a
failed send or a lost answer), then the status in words for Needs you rows,
the person (the sender, a non-default link host, or the recipients) and the
date. A changed sender key shows in warning colour ahead of that line. The
filter, query and archive view live in memory outside the list, so Back from a
page finds the list as it was.

+ opens a dialog that takes a share link (with its PIN pasted alongside, or
asked next) and opens the page without a chat or an agent. The server keeps
one record per share, so the same link again reuses the page, and an archived
one comes back out of the archive.

A page tab keeps its route in `targetPath` (`sharePages/pageRoute.ts`): a
received page its bare `receivedId`, so tabs persisted before sent pages
existed still open, a sent page `sent:<sessionId>:<callId>` escaped. Its title
is the label (a tab opened before the PIN or before the group loads takes the
title once known, `hooks/useSharedPageTabTitle.ts`). Each page tab is a
keep-alive pane in `ContextSurfacePanes`, mounted the first time it shows, so a
form's unsent choices survive switching away; the list tab is rendered by the
zone and remounts with its scroll remembered. Below 24rem of width the header
shows one title with a back arrow to the list in place of the tabs. Each viewer
keeps its own actions together, including Archive or Restore and Open chat for sent pages.
Pages belong to the server, not a project, so every project lists them all.
The rail and phone workspace tab show a count of account pages still waiting
for this person's answer, archived ones excluded.

On the phone the list is a tab of the workspace drawer (`pages` in
`lib/mobileWorkspaceTabs.ts`), defaulting right after Status (first when Status
is absent) so the strip, which scrolls past five tabs, keeps it in view, while
remaining hideable and reorderable per device in Workspace panel tabs while
sharing is available. A hidden tab still opens on demand (such as from
`openchamber://pages`) and leaves the strip again once closed or switched away.
A row opens the page full screen (`inbox/SharedPageView.tsx`) with Back to the
drawer and the same viewer actions, as a card's Open does from the chat. Open
chat and Ask agent close the page and the drawer.

## Panel header

The panel has one header row. A single-instance surface with its own toolbar
(terminal, walkthrough, git's branch and sync controls, the notes
search, the context surface's session title) renders that toolbar through
`ContextPanelHeaderToolbar` (`components/layout/contextPanelHeaderSlot.tsx`)
instead of stacking a second row under the header: the toolbar replaces the
mode label and sits beside the fullscreen and close buttons. ContextPanel
provides the header element only to the surface on screen, so inactive tabs
and hosts outside the panel (the mobile workspace drawer) get no slot and
render the toolbar inline as before. A surface nested inside another one that
owns the header (the plan opened from the notes panel) is given a null slot. The label comes
back whenever no toolbar is mounted, so empty and loading states stay named.
Git moves only its first row: identity, pull request and upstream state stay
in the body below.

The directory in editor layout uses that same slot for its Files title, compact
search field and existing file actions. The search grows between the label and
actions without adding a row above the tree. The classic
multi-instance file strip keeps its own header and inline directory toolbar.

Changes uses `ContextPanelHeaderToolbar` with `preserveTitle` for its compact
return and file type actions. This variant retains the mode label and hugs its
controls instead of replacing the title with a full-width toolbar. Comparison
controls stay above the diff content. In editor layout the file list receives
its zone's header slot explicitly. Hidden or inactive lists release
their titlebar actions, and a host without a slot keeps its inline toolbar.
The Remote Desktop panel uses the same `preserveTitle` slot for its controls
published through `setStatusControls`. Extension pages portal their controls
beside the page title in `Header`. Remote Desktop can use window fullscreen
from either surface through
`GuestFullscreenOverlay` (`useUIStore.guestFullscreen`), moving the live
`MovablePane` host node without reloading the iframe.

No new header buttons: the rail, `openContextSurface`, the composer +
menu (`contributes.attach`), and New Worktree's guest icons are the entry
points for opening surfaces or the attach window directly; deep links from
chat/palette go through the `openContext*` actions in `useUIStore`.

## Invariants

- Opening a surface must never require a control outside the rail, the
  command palette, an in-content link, a composer + menu row from
  `contributes.attach`, or New Worktree's guest icons for dialog attach.
- Multi-instance and session-holding surfaces (file/editor, diff, browser,
  terminal, pull requests, CI runs) are keep-alive panes in `ContextSurfacePanes.tsx`. Switching these
  surfaces must not reset their state (open tabs, xterm session, scroll
  positions). Chat tab records stay open, but only the active chat tab's
  pinned chat column is mounted while the panel is open. A selected chat
  restores its state from the session stores. A closed panel mounts no chat.
  The PR and CI panes use React Activity to retain their lists, details and drafts while
  disconnecting effects and subscriptions when hidden. Their zones can close and
  reopen or move without remounting them. Visited PR and CI tabs in other projects stay
  mounted with their own explicit directories; an unvisited tab stays asleep.
  Closing a tab removes its view, and a runtime switch clears the retained set.
  GitHub PR links reveal that same surface without toggling it closed. Its
  linked preview retains the normal list and branch views, and may read from
  a source directory different from the workspace hosting the pane. Opening
  another project's PR leaves the current conversation and project selected.
  Singleton surfaces (git, notes, context) remount on switch. These
  surfaces must restore their state from stores or snapshots.
- Escape never closes a zone. It belongs to what has focus inside (a menu, a
  field, the editor, the terminal), and a stray press while dismissing one of
  those used to take the whole panel with it.
- Runtime scope: desktop/web `MainLayout` only. VS Code and the dedicated
  mobile shell have their own layouts and do not consume this registry.
  Trackers have no rail surface: their items list on the issues and PRs board
  (`components/sourceBoard`). A Linear tab persisted by an older version is
  dropped on load, like any unknown mode.

- Tool rail buttons share one spacing and sort order. The rail and its settings use saved surface IDs in order, with missing known surfaces appended in default order. Unavailable entries stay in the settings cache.
- Walkthrough visibility requires room for a stop list beside code and OpenChamber's Git routes. VS Code exposes no browser surface because its host lacks Chromium annotation, agent control and remote-preview capabilities.
