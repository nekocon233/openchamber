# Knowledge

Server-owned storage for the Knowledge panel: free-form notes, todos and plan
markdown files. There is one store for the whole server. Every project,
worktree, Chat and session reads and writes the same entries.

## Ownership

| Path | Owner | Contents |
|---|---|---|
| `<dataDir>/knowledge/context.json` | **this module, exclusively** | notes, todos, plan manifest, plan sessions |
| `<dataDir>/knowledge/plans/*.md` | **this module, exclusively** | plan bodies |
| `<dataDir>/knowledge/migrated.json` | `migration.ts` | the project sources already moved in |
| `<projectsDir>/<identity>/memory.json` | `packages/web/server/lib/agent-memory` | what the agent chose to remember about a project; memory stays per project |

Nothing outside this module may write `context.json` or the `plans` directory.

### Why knowledge is one global store and not per project

The maintainer decided knowledge has no project: one list of notes, todos and
plans for everything the user works on. The previous design stored entries per
project identity and the panel drew every project's entries as one flat list.
Todos from two projects then looked like one list that could not be reordered
across them, and a todo dragged toward the other project snapped back. Agents
in any repository now see the same entries, so the knowledge tool tells them
that an entry may concern another repository.

## Storage format

```json
{
  "version": 2,
  "notes": [{
    "id": "", "body": "", "createdAt": 0, "updatedAt": 0,
    "source": "manual | selection | agent",
    "origin": { "sessionId": "", "messageId": "" },
    "planId": ""
  }],
  "todos": [{ "id": "", "text": "", "completed": false, "createdAt": 0, "planId": "", "dependsOn": [""] }],
  "plans": [{ "id": "", "file": "1700000000-title.md", "title": "", "createdAt": 0 }],
  "planSessions": { "<planId>": { "sessionId": "", "linkedAt": 0 } }
}
```

Notes are entries, not one blob; a version 1 string converts to a single
`manual` note on read. `source` records where a note came from, and `origin`
links it back to the message it was distilled from. Legacy `pinned` fields may
remain but are ignored; attachment ownership lives in each session's metadata.

Notes and todos are written through separate routes. That split stops a todo
toggle from persisting half-typed notes alongside it, and stops an
agent-authored note from clobbering a concurrent todo change.

Plan links store a **base name**, never a path. The file always lives in
`<dataDir>/knowledge/plans/`, so a caller can never address a file outside it.
`title` is denormalized into the manifest so listing plans costs one read
rather than one read per plan; `readPlan` returns the title parsed from the
file, which wins if the two ever disagree.

## Moving project knowledge into the global store

`migration.ts` runs once per source at startup, after the project identity
registry loads and before it reconciles identities, because a reconcile sets a
moved project's folder aside under `.identity-backup`, which the migration does
not read. It finishes before anything reads or syncs knowledge. Its sources:

- every `<projectsDir>/<stem>/context.json`, the managed Chats owner included;
  folders whose name starts with a dot (`.identity-backup`) are skipped;
- legacy `projectNotes`, `projectTodos` and `projectPlanFiles` keys still in a
  `<projectsDir>/<stem>.json` checkout config whose store folder has no
  `context.json` (the folder itself may exist for plan files or memory);
- the repository notes file of any checkout that had the removed
  `notesTodosInRepository` option on (`projects/project-config.js`
  `resolveNotesTodosFile`); the file stays in the repository;
- plans this user had moved to a team plans folder (`resolveSharedPlansDir`);
  the markdown is copied back and the team file stays. Plans that only ever
  lived in the team folder belong to the team and stay in the repository; a
  note or todo that pointed at such a `shared:<file>` id keeps a link to a
  plan that no longer resolves.

Per source, in a fixed order: read strictly, copy its plan files into
`knowledge/plans/` under a free name (an identical file is reused), merge by id,
write `context.json` atomically, add the source to `migrated.json`, then rename
a project store to `context.migrated.json` and `plans.migrated/` so a stale
plan path fails loudly. A crash between those writes repeats a merge that
changes nothing, because identical entries are skipped.

### Why app-data saves follow symlinks

The user controls app data and can place `context.json` elsewhere. Saves
replace its resolved target and retain its mode. If the target holds agent
memory, a context save is refused to protect that document.
Repository-backed `notes-todos.json` saves replace a symlink at the file
path. A checkout could supply that link and redirect a save outside the
project if the writer followed it.

- Each source moves on its own. An unreadable source, or one whose plan file
  fails to read (an I/O or permission error), is left in place with a warning
  and retried on the next start; the other sources still move.
- A plan whose markdown is missing or over the plan size limit is left out with
  a warning naming its file, which stays in the renamed old folder: the panel
  could not open it before either. A plan in a team folder that can no longer
  be found is left out the same way.
- An entry whose id already exists with different content gets a deterministic
  `~<8 hex>` suffix derived from its source, and that source's own `planId`,
  `dependsOn` and `planSessions` links follow it.
- Notes end newest first; todos keep each source's order, open ones before
  completed ones; plans sort by creation time on read.
- A source that would push the merged notes, todos or plans past their limits
  is not moved, with a warning, because a read truncates at those limits and
  the excess would vanish. It stays readable in its old file.

## Plan progress

A plan's progress is its `## Steps` checklist: the knowledge tool tells agents
to open every plan with one and to tick a step when it is done, and
`plan-progress.ts` counts ticked and total items in that section only (later
checklists are detail). There is no separate status field to drift from the
file. Listed plans carry `progress: { done, total }`; a plan without the
section, or whose file cannot be read, carries none, and one unreadable plan
never fails the list. `knowledge.save` answers a plan saved without the
section with a `warning`, so the agent adds it in the same turn.

Agents tick steps with their own file tools, which announce nothing, so the
Plans tab re-reads the list while it is on screen. Listing therefore opens and
checks each plan file once: it is read and parsed again only when its identity,
modification time or size changed. Clients receive the counts, never the text.

`planSessions` records the session a plan was last sent to with Implement or
Improve (`PUT .../plans/:planId/session`), so its card leads there. Deleting a plan drops its entry. A `null` session id clears the entry; an
omitted one is a validation error.

## Plan links and dependencies

A note or todo may carry `planId`, and a todo may carry `dependsOn`, a list of
todo ids. Both are optional and absent when empty, so existing records need no
migration. On every create, patch and whole-list write an omitted field keeps
its stored value, `planId: null` removes the link and `dependsOn: []` removes
every dependency. The whole-list write reads omission per todo id, so a client
that does not know these fields reorders without erasing them.

Every todo write validates the full candidate list under the write lock:

- A dependency joins two todos with the same non-empty `planId`. Standalone
  todos have no dependencies, and moving or unlinking a todo that would leave
  an edge across plans is refused (`400`).
- Self-dependencies and cycles are refused (`400`). Two concurrent requests
  that each add one half of a cycle serialize on the lock, so the second sees
  the first edge and fails.
- A new `planId` must name an existing plan, and a new dependency an
  existing todo (`400`). A stored reference whose plan or todo vanished
  outside the API stays as it is; nothing repairs it. A todo that
  keeps a dependency on a vanished todo also keeps its plan until that
  dependency is removed.
- Deleting a todo, by the item route or the whole-list write, drops its id
  from the todos that depended on it in the same write. Only ids the write
  removes are dropped; a stored reference to a todo that vanished outside the
  API stays.

Deleting a plan unlinks its notes and todos in the same write, and its todos
lose their dependencies, which could only name todos of that plan. Refused
writes change no file and announce nothing.

### Why deleting unlinks and not refuses

The panel has no control for links: a refusal left a user who deleted a plan
or a todo with a generic error and no way to clear what blocked it, and Clear
completed failed for every finished plan whose steps depended on each other.
A deleted dependency counts as met, the same as a completed one.

## Routes

Every route exists under `/api/knowledge` and, for clients built before the
store became global, under `/api/project-context/:projectId`. The alias
validates `projectId` against `/^[a-zA-Z0-9._:-]+$/` (otherwise `400`) and
ignores it, so every id reaches the same store.

| Method | Route (after the prefix) | Notes |
|---|---|---|
| GET | (none) | full context; a missing file is `200` empty |
| PUT | `/todos` | replaces the whole list (reorder, clear completed); returns committed context |
| POST | `/todos` | `201`; takes `{text, id?}`, adds one open todo before the completed ones; the panel sends the id its row already shows, and a taken or missing id gets a fresh one; returns committed context |
| PATCH | `/todos/:todoId` | takes `text` and/or `completed`; completing moves it last, reopening puts it before the completed ones; returns committed context; `404` when unknown |
| DELETE | `/todos/:todoId` | returns committed context; `404` when unknown |
| POST | `/notes` | `201`; takes `{body, source?, origin?}` |
| PATCH | `/notes/:noteId` | patches `body`; legacy `pinned` input is ignored by session knowledge; `404` when unknown |
| DELETE | `/notes/:noteId` | `404` when unknown |
| PATCH | `/plans/:planId` | legacy pin state only; session attachment uses session knowledge; `404` when unknown |
| GET | `/plans/:planId` | `404` when the link or its markdown is gone; the answer carries `path`, the markdown's absolute path, so comments on the plan name the file to the agent |
| POST | `/plans` | `201`; takes `{title, body}`, never a path |
| PUT | `/plans/:planId` | takes the whole `{raw}` document; `404` when the link or its markdown is gone |
| DELETE | `/plans/:planId` | `404` when unknown |
| PUT | `/plans/:planId/session` | takes `{sessionId}`, the session the plan was just sent to; replaces the previous one; `404` when unknown |

**Body parsing is attached per route.** This server has no global JSON parser:
`core-routes` parses only an allowlist of `/api` path prefixes so the generic
OpenCode proxy keeps an unread request stream, and every other `/api` request
passes through untouched. A write route that forgets `express.json()` therefore
sees `req.body` as `undefined` and rejects every request as a malformed body.
`routes.http.test.js` mounts the routes on a bare express app so that failure
mode fails the suite instead of the user.

Validation failures are `400`; malformed stored data and I/O failures are `500`.

## Change notifications

### Personal account imports

Account sync keeps knowledge under one scope, `knowledge`, with keys
`knowledge/<id>` (`account-sync/adapters`). A key under an older device's
project identity scope is deferred, so the engine holds it without applying or
deleting it.

`importPersonalEntry` checks the current item under the write lock and
preserves its ID and timestamps. It defers while a todo needs a plan or
predecessor that has not arrived. Imports use the personal document writer,
with the same todo graph checks as local edits.

`importPersonalPlan` checks the raw markdown and manifest entry under the
write lock. It replaces the markdown atomically, commits the manifest,
and restores the previous body if the manifest write fails and the file
still contains the import. Importing past an occupied filename is refused.
An ordinary text save advances the manifest edit time even when its text
stays the same, so the conflict picker can choose the local version.
Pinning and session linking do not advance that time.

The store subscription receives a user hint for panel mutations. Imports and
agent changes announce their commit with no hint.

After `writeContext` atomically commits `context.json`, the runtime calls its optional `onChanged()` dependency. The server broadcasts `openchamber:project-context-changed` with `{ projectId: 'knowledge' }` on the existing OpenChamber control stream, and clients refresh their one store on any such event. The server announces the same change once more under every registered project's path id and the Chats owner's id, because a client built before the store became global refreshes only on its own project's id; without it, such a client's whole-list todo write could replace todos added elsewhere. It carries no note content. Failed writes and missing-entry no-ops announce nothing.

Clients re-read the authoritative store. This is a commit notification, not a filesystem watcher; an agent editing a plan file with its own tools announces nothing, which is why the Plans tab re-reads the list while it is on screen.

## Invariants

- **Plan files are opened, never followed.** Every read and write of a plan
  file (`plan-file.ts`) opens it without following a symbolic link and without
  blocking on a FIFO, then checks the open handle is a regular file; a link or
  any other kind of file reads as missing, so a planted link cannot read or overwrite a file
  outside the plans folder. Writes go through that handle
  (truncate and write) instead of reopening the path. Platforms without
  `O_NOFOLLOW` compare the handle's identity with an `lstat` taken before.
- **Plan reads are bounded before buffering.** A plan file is read up to
  `PLAN_FILE_MAX_BYTES` (four bytes per character of the body limit). Opening a
  larger plan fails with HTTP 413 and `code: 'plan_file_too_large'`
  (`PLAN_FILE_TOO_LARGE`), so clients can tell it from other read failures; the
  list shows its title from that prefix and no progress.
- **The summary cache leaves read failures to its caller.** A missing file
  clears its cached summary and returns no summary; other errors propagate so
  callers retain control of whether the plan list fails.
- **Plan pin writes patch only pin state.** A pin change cannot roll back a
  concurrent edit to the plan.
- **Todo creation accepts the panel's displayed id.** A check sent before the
  creation response arrives addresses the same todo; a missing or taken id
  receives a fresh one.
- **Missing is not malformed.** A missing `context.json` is authoritative empty data. Unparseable JSON is a failure that propagates as `500`, so the client
  preserves what it already has instead of rendering an empty panel over intact
  data on disk.
- **Writes are serialized** through one in-process queue, and land via
  write-to-temp + rename so a crash cannot leave a half-written file.
- **`readContext` never takes the lock.** Every mutator calls it while already
  holding the lock, so locking there would deadlock.
- **Plan create writes markdown before the manifest entry**; delete removes the
  manifest entry before the file. Either partial failure leaves an unreferenced
  markdown file, which is inert. The reverse order would leave a manifest entry
  that renders as a plan and fails to open.
- **Plan update takes the raw document, not title + body.** The editor owns
  the file verbatim; reassembling it from parsed parts would rewrite the
  heading and reformat what the user typed. The manifest title is re-derived
  from the saved content, and the file name never changes with the title — it
  is the stable identity behind the link. Renaming it before the manifest write
  succeeds could strand the markdown if that write fails.
- **Plan update refuses to recreate a deleted file.** If the markdown vanished
  underneath an open editor the link is already dead; writing would resurrect
  content the user believes was discarded, so it returns `404` instead.
- **A note patch touches only the fields it names.** Pinning sends `pinned`
  alone, so it cannot roll back an edit that landed between the two requests,
  and editing does not reset a pin. Editing bumps `updatedAt`; pinning does not,
  because a pin is not a change to what the note says.
- **A note body can be clamped but never blanked.** An empty body is rejected
  rather than stored, since a note with nothing in it is indistinguishable from
  a delete the user did not ask for.
- **Panel item writes touch one todo.** The panel sends a text edit, check, uncheck,
  add or delete as one item route, applied to the list as it is on disk, so a
  todo an agent added since the panel's last read survives it. Only a reorder
  or "clear completed" sends the whole list.
- **Agents write conditionally; the panel does not.** `updateNote` and
  `updatePlan` take an optional `expectedBody` / `expectedRaw` and answer `409`
  without writing or announcing when the stored text differs. Only the agent
  tool passes them (`../openchamber-control/project-knowledge.js`): what the
  user types in the panel is saved over an agent's change, and an agent that
  read before the user's save is refused and reads again.
- **Notes are capped at 200, todos and plans at 500.** Past that, creation fails
  loudly instead of silently evicting the oldest entry.
- **Per-entry sanitization never fails the whole read.** A malformed todo or
  plan link is dropped; the rest of the context still loads.

## TypeScript boundaries

`contracts.ts` owns the stored and public context shapes, mutation inputs and
injected filesystem dependencies. File and mutation inputs keep unvalidated
fields until their existing sanitizers or validators run. Optional stored links
stay absent when cleared; a mutation's explicit `null` still removes a plan link.

### Why sanitizers are boundary parsers

Stored JSON can contain malformed entries and legacy note strings. Zod transforms
retain the existing sanitization and timestamp defaults while producing the
typed lists used by mutations. Record guards establish only that fields can be
read; each field remains untrusted until its existing validation runs.

### Route conversion contracts

`registerProjectContextRoutes` imports application and response types
from `../shared/http-contracts.js`. The shared Express declaration supplies the
existing JSON middleware factory. Route parameters name the fields Express
matches; request bodies remain unknown until their existing checks pass.

## Cross-module contract

`project-identity/project-storage.ts` keeps a no-op adopter where the knowledge
adopter used to run. The identity registry stores how many adopters an
unfinished move has completed (`pendingStep`); removing the slot would shift
that count onto the wrong store.

`packages/web/server/lib/settings/settings-runtime.js` still merges project
storage folders when a project id changes, `context.json` included. It matters
only until the migration has moved a project's store.

## Tests

- `runtime.test.js`: storage, sanitization, locking, plan lifecycle, plan links.
- `routes.http.test.js`: status-code mapping, payload validation, the alias routes, failure surfacing.
- `migration.test.js`: moving project stores, repository files and team plans into the global store.
