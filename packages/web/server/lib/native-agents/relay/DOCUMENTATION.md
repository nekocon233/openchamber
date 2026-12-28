# Native multi-model relay

## Ownership

This module orchestrates automatic, unlimited sequential cross-review relays
between multiple native CLI models (Antigravity, Codex, and Claude Code) inside
a single unified `ncv_<uuid>` conversation. It owns the relay state machine,
prompt/instruction templates, convergence rules, persisted relay records under
`<dataDir>/native-agents/relays.json`, and the `/api/native/sessions/:id/relay/*`
endpoints. `../conversations/` continues to own physical segment switching,
transcript projection, context handoffs, aborts, and native cleanup.

| Runtime | Behavior |
| --- | --- |
| Web | Full relay control through `NativeAgentsAPI` and `session.updated` metadata snapshots. |
| Electron | Shares the web UI and embedded server with identical behavior. |
| VS Code | Explicitly unsupported alongside all native sessions. |
| Hosted mobile | Full relay control over connected server HTTP and event streams. |
| Capacitor | Full relay control over direct or Relay transport; relays continue while the phone locks. |

## Invariants

- First-version relays admit only `antigravity-native`, `codex-native`, and
  `claude-native` participants, with 2 to 6 unique `(providerID, modelID, variant)` entries.
- Every turn during `proposing`, `relaying`, and `synthesizing` runs strictly in
  read-only `plan` mode; code changes start only after the user triggers
  `execute` with an explicit execution model in `build` mode.
- Convergence requires every participant to have spoken at least once and
  `participants.length - 1` consecutive `RELAY_DECISION: agree` outcomes with no
  intervening `continue` or missing decision marker. There is no fixed round cap.
  Review prompts tighten convergence discipline by per-cycle review depth from
  `turnsSpoken` so cycle round 2 restricts `continue` to blocking defects or
  unreviewed architectural revisions and cycle round 3+ forbids scope expansion
  while routing runtime-only unknowns to discovery gates or `needs_user`, and
  continuing after `paused_needs_user` or `ready_to_execute` resets to fresh
  cycle round 1 review.
- While a relay is running, intermediate `*-plan-exit` questions from Claude,
  Codex, or Antigravity are intercepted before reaching clients, their plan text
  is captured as a reply fallback, and the source question is settled with
  `[['plan']]` so the relay advances without flashing premature approval cards.
  Non-plan clarification questions surface normally and pause the relay in
  `paused_needs_user` until answered.
- Automated review and synthesis prompts carry `relayMeta` on the conversation's
  send record so the UI renders compact relay dividers instead of synthetic user
  chat bubbles, while preserving real assistant turns with per-model attribution.
- Cross-CLI relay handoffs compact read-only tool payloads into bounded
  summaries while keeping user prompts, attachments, and visible model
  proposals/critiques verbatim, and enforce Antigravity's 176,000 UTF-8 byte
  history cap so returning to Antigravity after large exploration turns does
  not trigger utility-summary timeouts or single-prompt truncation.
- Persisted records write atomically (`0600`), validate through Zod, quarantine
  corrupt files instead of overwriting them, and recover in-flight runs as
  `stopped` on server restart so a crash never spends tokens automatically.
- `start` refuses to restart a relay that is already in `proposing`,
  `relaying`, or `synthesizing` (`409 NATIVE_RELAY_BUSY`) without canceling or
  aborting its active turn. `session.idle` settlement binds to the observed
  `(runId, awaitingMessageId, generation)` so an aborted or earlier turn's idle
  event can never settle a newer run or step.
- Enterprise mode refuses relay mutations at the server boundary (`403 enterprise_mode`).

## Decisions

### Why the relay runs inside one unified `ncv_*` conversation and not a separate chatroom store

Unified native conversations already own cross-CLI history projection,
per-message model attribution, context-budget summarization, live streaming,
mobile PWA parity, and abort handling. Driving the relay on top of `ncv_*`
avoids duplicating transcripts and keeps upstream OpenCode chat paths untouched.

### Why intermediate turns suppress `*-plan-exit` and converge on one execution bar

Claude (`ExitPlanMode`), Codex (`codex-plan-exit`), and Antigravity
(`antigravity-plan-exit`) each emit backend-specific plan approval cards in
`plan` mode. Settling them with `[['plan']]` during relay turns prevents
premature popups on round 1 and avoids showing two competing execute controls
after synthesis completes.

### Why restarts recover running relays as `stopped` instead of auto-resuming

An unlimited relay can invoke expensive native CLI turns repeatedly. Recovering
as `stopped` with one-click Resume or Synthesize preserves full history without
unexpectedly restarting model turns after a server restart.

### Why review rounds tighten convergence rules and not a hard round cap

A fixed round cap cuts off genuine multi-round fixes when a late revision
introduces a real defect, while keeping Round 1's broad critique instructions on
every later turn causes models to keep expanding edge-case scope indefinitely.
Tightening review prompts by per-cycle review depth in cycle round 2 to blocking
defects or unreviewed architectural revisions, and in cycle round 3+ to stop
scope expansion and route runtime unknowns to discovery checklists or
`needs_user`, converges normal discussions while still allowing extra rounds
when a verified blocker remains and preserving a fresh first critique after a
user follow-up.
