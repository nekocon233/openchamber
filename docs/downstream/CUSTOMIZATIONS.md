# Downstream customizations

This repository is the `nekocon233/openchamber` downstream distribution. Keep downstream behavior in focused commits and preserve it through reviewed upstream merge pull requests.

## Web notification navigation

Notification clicks reuse an existing Web/PWA window, navigate it to the related session, and open a new window only as a fallback.

Owned files:

- `packages/web/src/sw.ts`
- `packages/web/src/api/notifications.ts`
- `packages/ui/src/hooks/useWebNotificationStream.ts`

Regression tests:

- `packages/web/src/sw.test.ts`
- `packages/web/src/api/notifications.test.ts`
- `packages/ui/src/hooks/useWebNotificationStream.test.ts`

Upstream tracking:

- https://github.com/openchamber/openchamber/issues/1459
- https://github.com/openchamber/openchamber/issues/1956
- https://github.com/openchamber/openchamber/pull/1957

Remove the downstream implementation only after upstream covers both existing-window focus and session deep-link data for push and foreground service-worker notifications. Keep the regression tests when removing duplicate implementation.

## Distribution update policy

The Web package must not run the official npm self-updater because that would replace this distribution with `@openchamber/web@latest` and remove downstream changes.

`packages/web/server/lib/distribution-policy.js` marks Web updates as externally managed. Updates arrive through reviewed merges from `openchamber/openchamber` and locally built packages.

Do not mirror upstream release tags or enable canonical publishing workflows in the fork.

Desktop packages use the repository identity embedded at build time. Packages built from `nekocon233/openchamber` update only from that fork. The fork release workflow publishes Desktop artifacts and updater manifests, but skips npm, mobile, Discord, and website publication.

Regression tests:

- `packages/web/bin/lib/commands-update.test.js`
- `packages/web/server/lib/opencode/openchamber-routes.test.js`
- `packages/electron/updater-feed.test.mjs`
- `packages/electron/scripts/finalize-latest-yml.test.mjs`

## Host-owned follow-up queue

Busy-session prompts configured for `queue` use OpenChamber's revisioned host queue. The queue captures text, attachments, structured context, agent mentions, and model selection at admission time. Claims prevent two clients from sending the same item. Failed sends release the claim, and session deletion creates a terminal tombstone so stale clients cannot revive the queue.

Web and Desktop use the host authority. VS Code reports the capability as unsupported and keeps its runtime-scoped local fallback. Direct OpenCode V2 queue delivery stays disabled so there is one queue owner.

Regression tests:

- `packages/web/server/lib/follow-up-queue/core.test.js`
- `packages/web/server/lib/follow-up-queue/routes.test.js`
- `packages/ui/src/stores/messageQueueStore.test.ts`
- `packages/ui/src/components/chat/ChatInput.queue.test.ts`

## Shared sidebar structure

Web, Desktop, hosted mobile, and Capacitor mobile share projects, project order, pins, worktree order, and session folders through the revisioned `sidebarState` API. Active selection, recency, collapse state, and other presentation choices remain device-local. VS Code keeps workspace-local structure.

Fetch failure is not an empty snapshot. Optimistic mutations roll back to the last authoritative revision, and the first complete startup snapshot establishes a baseline without deleting persisted session metadata.

## Chats in work

Managed Chats enter In work like project sessions: a sent message opens work on the server, the desktop and mobile sidebars list the chat in In work, and chat rows, the header menu and the work shortcut offer Track and Done. A chat's pin stays in Chats and, like any pin, keeps the chat out of In work unless pinned sessions may be in work. Upstream keeps Chats out of work, so a merge that touches `sidebarWorks.ts`, `useSessionRowWork.ts`, `MobileSessionRow.tsx`, `paletteCommands.ts`, `useTraySync.ts` or `session-work/membership.ts` keeps the chat path.

Regression tests:

- `packages/ui/src/components/session/sidebar/works/sidebarWorks.test.ts`
- `packages/web/server/lib/session-work/runtime.test.js`

## Native sessions in upstream's OpenCode paths

Upstream has no native CLI sessions, so code it adds can assume every session is an OpenCode one. Two places carry a native exception that merges must keep:

- `readVisitBaseline` (`packages/ui/src/sync/session-unread.ts`) gives a native session without `time.viewed` no unread watermark. Native conversations record no views; counted as never viewed, every visit landed on the first loaded reply instead of the remembered reading position.
- `fitPageToCachedWindow` (`packages/ui/src/sync/transcript-cache.ts`) leaves a native session's first page whole. Its history cursor is a server token (`ncvpage_`), and the OpenCode cursor the cut writes made loading earlier messages fail with 400.

## Native multi-model relay

Selecting 2 or more native models (Antigravity, Codex, Claude) in the model picker starts an automatic sequential design relay inside a unified `ncv_*` conversation. All relay turns run in read-only `plan` mode without a fixed round cap until every participant converges, a participant pauses for a user decision, or the user requests early synthesis or stops the loop. The server persists relay state in `<dataDir>/native-agents/relays.json`, suppresses intermediate `*-plan-exit` prompts and completion notifications, projects status into `metadata.openchamber.native.relay`, and executes the synthesized plan in `build` mode on the user-selected execution model.

Owned files:

- `packages/web/server/lib/native-agents/relay/`
- `packages/ui/src/lib/native-agents/relay.ts`
- `packages/ui/src/components/chat/useNativeRelayPicker.ts`
- `packages/ui/src/components/chat/NativeRelayStrip.tsx`
- `packages/ui/src/lib/i18n/messages/native-relay.i18n.ts`

Regression tests:

- `packages/web/server/lib/native-agents/relay/runtime.test.js`
- `packages/ui/src/lib/native-agents/relay.test.ts`
- `packages/ui/src/components/chat/NativeRelayStrip.test.tsx`

Regression tests:

- `packages/ui/src/sync/session-unread.test.ts`
- `packages/ui/src/sync/transcript-cache-sync.test.ts`

## Editor layout top titlebar

In editor layout, the top window bar omits the project and branch readout and
keeps isolated-space actions in the chat header. Ordinary web tabs and non-WCO
desktop PWAs collapse the 40px top bar completely (`--oc-header-height: 0px`)
with a 4px top margin on the workspace frame matching the cards' outer gutters.
Electron windows, PWAs with active Window Controls Overlay, and tablet
standalone PWAs keep the bar for native window chrome while still omitting the
project and branch readout.

Owned files:

- `packages/ui/src/hooks/usePublishedHeaderHeight.ts`
- `packages/ui/src/hooks/useWindowControlsOverlayLayout.ts`
- `packages/ui/src/lib/device.ts`
- `packages/ui/src/components/layout/workspaceLayout.ts`
- `packages/ui/src/components/layout/Header.tsx`
- `packages/ui/src/components/layout/MainLayout.tsx`
- `packages/ui/src/components/session/spaces/SpaceApplyButton.tsx`
- `packages/ui/src/components/views/files/view/renderFileImageFullscreen.tsx`

Regression tests:

- `packages/ui/src/components/layout/Header.editorTopBar.test.tsx`

## Project PR list without inline Changes button

Project PR rows render a full-width title button without an adjacent inline
Changes icon button across desktop and mobile surfaces. Desktop editor layout
opens the docked PR review directly on row activation, hosted mobile web opens
the three-tab review view, and classic, narrow editor, native mobile, and
non-GitHub views keep the Changes link inside the PR detail view.

Owned files:

- `packages/ui/src/components/views/git/ProjectPullRequestList.tsx`
- `packages/ui/src/components/views/git/ProjectReferenceList.tsx`
- `packages/ui/src/components/references/ReferenceBrowser.tsx`
- `packages/ui/src/components/references/ReferencePickerRow.tsx`

Regression tests:

- `packages/ui/src/components/views/git/ProjectPullRequestList.test.tsx`
- `packages/ui/src/components/layout/PullRequestLinks.vitest.tsx`

## PR panel header without current branch tab label

The desktop `pr` context panel renders a plain panel title (`Pull Request` /
`Merge Request` with the `git-pull-request` icon, matching CI and Issues) when
only the project PR list tab is open, omitting the current checkout branch name
and single-tab underline. When extra tracker item tabs are opened alongside the
list, the header switches to the multi-tab strip and labels the non-closable
base tab with the same Pull Request title and icon.

Owned files:

- `packages/ui/src/components/layout/ContextPanel.tsx`
- `packages/ui/src/components/layout/ContextPanelTabIcons.tsx`
- `packages/ui/src/components/layout/useContextPanelTracker.ts`
- `packages/ui/src/lib/source-control/changeRequestCopy.ts`

Regression tests:

- `packages/ui/src/components/layout/ContextPanel.prHeader.test.tsx`

## Managed FRPC tunnels

The fork includes a managed FRPC provider for TCP mappings and HTTP virtual hosts. Tunnel management is available only to direct local requests. Tokens, private endpoint paths, and temporary trust material never appear in public status responses or logs. FRPS certificates use the host trust store; there is no per-tunnel CA setting.

Regression tests live under `packages/web/server/lib/tunnels/` and `packages/web/bin/lib/cli-tunnel-*.test.js`.

## Session recovery and send safety

Session state keeps the downstream runtime, directory, session, and generation guards around asynchronous loads and mutations. Initial history expands to a complete turn boundary, legacy and V2 history cursors advance independently, and a failed source stays retryable without erasing records from the other source.

A prompt whose transport result is ambiguous is confirmed as `confirmed`, `not-found`, or `unknown`. An unreachable confirmation is not proof that the prompt failed. The optimistic message remains until a later authoritative check or the bounded timeout resolves it, and retries reuse the same message ID.

Before an ordinary existing-session send, an unavailable status probe blocks the send without consuming composer text or attachments.

## Session activity presentation

Individual running session rows use the shared rotating indicator and elapsed-time counter. Unread markers and collapsed project, folder, and group summaries remain static dots. Live activity comes from live events and authoritative status snapshots, never persisted message history.

## Trusted-device lifetime

Standard UI sessions expire after 12 hours. Sessions issued with `trustDevice: true` and their client tokens expire after a fixed, non-sliding 180 days. Cookie and client-token expiry must stay aligned.

Regression tests: `packages/web/server/lib/ui-auth/ui-auth.test.js`.

## Local Git integration

`docker-compose.yml` mounts `./data/gitconfig` at `/home/openchamber/.gitconfig` read-only. Do not commit the host file or broaden the mount to writable credentials.

Conflict continuation keeps the unsafe editor exception narrow. Rebase continuation uses only the fixed `GIT_EDITOR=true` no-op editor; merge continuation uses `git commit --no-edit` without an editor environment override.

Regression tests: `packages/web/server/lib/git/service.test.js`.

## OpenCode runtime requirement

OpenCode is an external runtime for the Web package. It is not vendored or patched by this fork.

- Minimum version for native GPT-5.6 reasoning variants: `1.17.19`
- Locally verified version: `1.18.3`
- Keep the OpenAI response-header timeout at 30 seconds while title generation has no reliable retry fallback.
- Do not restore an `agent.title` model override solely for this workaround.

The non-secret configuration requirement is:

```json
{
  "provider": {
    "openai": {
      "options": {
        "headerTimeout": 30000
      }
    }
  }
}
```

Never commit the complete user configuration, API keys, provider credentials, or tokens.

## Markdown inline audio player

Markdown image syntax pointing to an audio file (`mp3`, `m4a`, `aac`, `wav`, `flac`, `ogg`, `oga`, `opus`, `weba`) and sanitized `<audio>` tags in document previews render a titled native `<audio controls>` player inside an `oc-tile` container, using the existing message media grant and `/api/fs/raw` byte-range streaming path. Starting playback pauses other playing `<audio>` elements in the same document. Ordinary audio links remain links.

Owned files:

- `packages/web/server/lib/markdown-image-grants/inspect-image.ts`
- `packages/ui/src/components/chat/markdown/markdownVideo.ts`
- `packages/ui/src/components/chat/markdown/MarkdownMedia.tsx`
- `packages/ui/src/components/chat/markdown/MarkdownBodyComponents.tsx`
- `packages/ui/src/components/chat/markdown/markdownComponents.ts`
- `packages/ui/src/components/chat/markdown/markdown-media-context.ts`
- `packages/ui/src/components/chat/markdown/streamdownPlugins.ts`
- `packages/ui/src/components/chat/markdown/rehypeMarkdownPolicy.ts`
- `packages/ui/src/components/chat/markdown/selectionMarkdown.ts`
- `packages/ui/src/components/chat/engine/native/markdown/nativeMarkdown.ts`
- `packages/ui/src/components/views/files/previews/MediaArtifact.tsx`

Regression tests:

- `packages/web/server/lib/markdown-image-grants/inspect-image.test.js`
- `packages/web/server/lib/markdown-image-grants/routes.test.js`
- `packages/ui/src/components/chat/markdown/MarkdownMedia.test.tsx`
- `packages/ui/src/components/chat/markdown/streamdownPlugins.test.tsx`
- `packages/ui/src/components/chat/markdown/selectionMarkdown.test.ts`
- `packages/ui/src/components/views/files/previews/MediaArtifact.test.tsx`

## Knowledge panel hides the Plans tab

The Knowledge panel category strip shows Notes, Todo, and conditional Memory, omitting the Plans tab across desktop, web, and mobile surfaces. A previously stored `plans` tab (or a guest `openSurface('notes', { tab: 'plans' })` call, kept valid in `@openchamber/sdk` for upstream compatibility) falls back to Notes, while direct plan links (such as a todo's linked plan, `knowledge.show` in tool output, or `projectKnowledgePlanRequest`) still open `PlanView` under the Back to list header and return to the visible category strip.

Owned files:

- `packages/ui/src/components/session/project-context/ProjectNotesTodoPanel.tsx`
- `packages/ui/src/components/session/project-context/PlansSection.tsx`
- `packages/ui/src/components/session/project-context/knowledgeRowStyle.ts`
- `packages/ui/src/lib/projectContextApi.ts`
- `packages/ui/src/components/chat/message/parts/OpenChamberToolOutput.tsx`
- `packages/ui/src/components/chat/message/parts/openChamberToolEnvelope.ts`

Regression tests:

- `packages/ui/src/components/session/project-context/ProjectNotesTodoPanel.test.tsx`

## Local development

Use `bun run dev` for normal Web HMR. The HMR flow intentionally unregisters service workers, so use `bun run dev:web:full` and refresh manually when validating PWA or notification-click behavior.

Run focused regression tests before deployment:

```bash
bun run --cwd packages/web test
bun test packages/ui/src/hooks/useWebNotificationStream.test.ts
```
