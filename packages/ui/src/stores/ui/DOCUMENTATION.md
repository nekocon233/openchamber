# UI store composition

## Ownership

`../useUIStore.ts` creates the single Zustand store, attaches devtools and
persistence, and preserves the public imports used by every UI runtime.
This folder owns its state contract, initial values, persistence, context-tab
transitions, and action groups.

Action factories receive the same store's `set`, `get`, and API. Calls between
groups go through `get()` so they use the current state and actions.
`contextTabs.ts` normalizes tab identities and targets. `contextPanelState.ts`
owns directory-panel transformations and saved-panel sanitization.
Neighbouring stores still own terminal state and the files view's open paths.

## Invariants

- There is one `useUIStore` instance for all action groups.
- Initial arrays, maps, templates, and keyboard preferences are created when
  the store initializer runs.
- The `ui-store` snapshot uses version 31. All projects and pull requests share
  one device-local review layout with two fold states and a saved split.
  Hydration adopts each valid field and keeps the current value for missing
  or malformed fields.
- Context-tab actions retain their terminal and files-view side effects.
- An all-project repository tab carried to another directory stores its reading
  origin in `targetDirectory`. Tab actions still use the destination's zone,
  and single-project views read their own directory.
- Editor Stats has its own transient visibility. Chat page actions close only
  Classic Stats, which shares the chat area with other pages.
- A mobile Remote Desktop URL queues an item after the workspace opener
  accepts its tab. A refused open leaves any pending item in place.
- Browser tab IDs share one module-level sequence across user and agent tabs.
- Consumers continue to import the store, public types, constants, and helpers
  from `../useUIStore.ts`.

## Decisions

### Why action groups share the store

Each group needs current values from other groups, and callers subscribe to
the existing combined state. Separate Zustand stores would change subscription
and persistence behavior, so these modules only compose the original store.
