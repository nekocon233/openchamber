import { beforeEach, describe, expect, test } from "bun:test"
import type { SyncEvent } from "@/lib/opencode/events"
import {
  applyGlobalSessionStatusEvent,
  applyGlobalSessionStatusEvents,
  applyGlobalSessionStatusSnapshot,
  getDirectoryOwnedSessionIds,
  getGlobalSessionStatusRevision,
  getOpenTurnSessionIds,
  resetGlobalSessionStatuses,
  resolveSessionStatusType,
  resolveSessionTurnActivity,
  setGlobalSessionStatus,
  hasActiveSubagent,
  hasRunningBackgroundWork,
  setSessionParentResolver,
  useGlobalSessionStatusStore,
  replaceGlobalSessionStatusById,
} from "./global-session-status"
import { resetSessionOrdering, useSessionOrderingStore } from "./session-ordering"
import { needsHostTurnStarts, resetSessionActivityTiming, useSessionActivityTimingStore } from "./session-activity-timing"
import { applyBackgroundShellEvents, resetBackgroundShells } from "./background-shells"
import { applyBackgroundImageEvents, resetBackgroundImages } from "./background-images"
import { applyPrWatches, resetPrWatchesForRuntimeSwitch } from "./pr-watch"
import { applySessionBackgroundTasksEvent, useSessionBackgroundTasksStore } from "./session-background-tasks"
import { getRuntimeKey } from "@/lib/runtime-switch"

const statusEvent = (sessionID: string, type: "busy" | "retry" | "idle"): SyncEvent => ({
  type: "session.status",
  properties: { sessionID, status: type === "retry" ? { type, attempt: 1, message: "wait", next: 1 } : { type },
    turnStart: type === "idle" ? undefined : { at: Date.now(), source: "live" } },
} satisfies SyncEvent)
import { applyExtensionWaits, resetExtensionWaitsForRuntimeSwitch } from "./extension-waits"

beforeEach(() => {
  resetGlobalSessionStatuses()
  resetBackgroundShells()
  useSessionBackgroundTasksStore.setState({ tasksBySession: new Map(), eventRevisionBySession: new Map(), revision: 0 })
  resetSessionOrdering()
  resetSessionActivityTiming()
  resetPrWatchesForRuntimeSwitch()
  resetExtensionWaitsForRuntimeSwitch()
})

describe("global session status index", () => {
  test("a child video holds the idle parent open until cancellation", () => {
    setSessionParentResolver(id => id === "child" ? "parent" : undefined)
    const job = { kind: "video" as const, id: "video_1", sessionID: "child", path: "out.mp4", startedAt: Date.now() }
    const owner = { id: job.id, sessionID: job.sessionID }
    try {
      applyBackgroundImageEvents("/repo", [{ type: "media.job.updated", properties: { ...owner, job } }])
      expect(hasRunningBackgroundWork("parent", new Set())).toBe(true)
      expect(hasRunningBackgroundWork("other", new Set())).toBe(false)
      applyBackgroundImageEvents("/repo", [{ type: "media.job.updated", properties: { ...owner, job: null } }])
      expect(hasRunningBackgroundWork("parent", new Set())).toBe(false)
    } finally {
      resetBackgroundImages()
      setSessionParentResolver(() => undefined)
    }
  })

  const activeSessionIds = (): ReadonlySet<string> => useGlobalSessionStatusStore.getState().activeSessionIds

  test("a parent directory snapshot cannot settle a worktree session merely contained in its list", () => {
    const sessions = ["/repo", "/tree"].map((directory) => ({
      id: directory, directory, projectID: "project", title: "Session", cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: 1, updated: 1 },
    }))
    applyGlobalSessionStatusSnapshot("/tree", { "/tree": { type: "busy" } })
    const ownedIds = getDirectoryOwnedSessionIds("/repo", sessions)
    expect(ownedIds).toEqual(["/repo"])
    applyGlobalSessionStatusSnapshot("/repo", {}, ownedIds)
    expect(activeSessionIds().has("/tree")).toBe(true)
  })

  test("preserves full retry status details from live events", () => {
    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: {
        sessionID: "session-a",
        status: { type: "retry", attempt: 2, message: "waiting" },
      },
    } as SyncEvent)

    expect(useGlobalSessionStatusStore.getState().statusById.get("session-a")?.status).toEqual({
      type: "retry",
      attempt: 2,
      message: "waiting",
    })
  })

  test("seeds running state from events and clears it with an authoritative empty snapshot", () => {
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-1", "busy"))
    expect(useGlobalSessionStatusStore.getState().statusById.get("ses-1")?.status.type).toBe("busy")
    expect(useGlobalSessionStatusStore.getState().resolvedStatusById.get("ses-1")).toBe("busy")

    applyGlobalSessionStatusSnapshot("/project", {}, ["ses-1"])
    expect(useGlobalSessionStatusStore.getState().statusById.has("ses-1")).toBe(false)
    expect(useGlobalSessionStatusStore.getState().resolvedStatusById.get("ses-1")).toBe("idle")
  })

  test("marks authoritative status snapshots without treating monotonic polls as idle proof", () => {
    applyGlobalSessionStatusSnapshot("/project", {}, ["ses-1"])
    expect(useGlobalSessionStatusStore.getState().statusSnapshotAtByDirectory.has("/project")).toBe(true)

    const timestamp = useGlobalSessionStatusStore.getState().statusSnapshotAtByDirectory.get("/project")
    applyGlobalSessionStatusSnapshot("/project", {}, ["ses-1"], Number.POSITIVE_INFINITY, "monotonic")
    expect(useGlobalSessionStatusStore.getState().statusSnapshotAtByDirectory.get("/project")).toBe(timestamp)
  })

  test("resolves global status before child status and falls back deterministically", () => {
    expect(resolveSessionStatusType("busy", undefined)).toBe("busy")
    expect(resolveSessionStatusType("retry", "idle")).toBe("retry")
    expect(resolveSessionStatusType("idle", "busy")).toBe("idle")
    expect(resolveSessionStatusType(undefined, "busy")).toBe("busy")
    expect(resolveSessionStatusType(undefined, undefined)).toBe("idle")
  })

  test("keeps active membership stable across active status detail and directory updates", () => {
    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "busy" } },
    } as SyncEvent)
    const before = activeSessionIds()

    applyGlobalSessionStatusEvent("/other-repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "retry", attempt: 2, message: "waiting" } },
    } as SyncEvent)

    expect(activeSessionIds()).toBe(before)
  })

  test("replaces active membership only when a session becomes idle or active", () => {
    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "busy" } },
    } as SyncEvent)
    const active = activeSessionIds()

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.idle",
      properties: { sessionID: "session-a" },
    } as SyncEvent)
    const idle = activeSessionIds()
    expect(idle).not.toBe(active)
    expect(idle?.has("session-a")).toBe(false)

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "busy" } },
    } as SyncEvent)
    expect(activeSessionIds()).not.toBe(idle)
    expect(activeSessionIds()?.has("session-a")).toBe(true)
  })

  test("removes deleted sessions from active membership", () => {
    // SAFETY: This fixture matches the SDK event shape consumed by the status event reducer.
    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "busy" } },
    } as SyncEvent)
    const active = activeSessionIds()

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.deleted",
      properties: { sessionID: "session-a" },
    } as SyncEvent)

    expect(activeSessionIds()).not.toBe(active)
    expect(activeSessionIds().has("session-a")).toBe(false)
    expect(useGlobalSessionStatusStore.getState().statusById.has("session-a")).toBe(false)
  })

  test("promotes on active, settled, and error lifecycle events", () => {
    applyGlobalSessionStatusEvent("/repo", statusEvent("session-a", "busy"))
    const busyRank = useSessionOrderingStore.getState().rankById.get("session-a")

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "retry", attempt: 1, message: "wait", next: 1 } },
    } as SyncEvent)
    expect(useSessionOrderingStore.getState().rankById.get("session-a")).toBe(busyRank)

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.idle",
      properties: { sessionID: "session-a" },
    } as SyncEvent)
    const idleRank = useSessionOrderingStore.getState().rankById.get("session-a")
    expect(idleRank).toBeGreaterThan(busyRank ?? 0)

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.idle",
      properties: { sessionID: "session-a" },
    })
    expect(useSessionOrderingStore.getState().rankById.get("session-a")).toBe(idleRank)

    applyGlobalSessionStatusEvent("/repo", {
      type: "session.error",
      properties: { sessionID: "session-a" },
    } as SyncEvent)
    expect(useSessionOrderingStore.getState().rankById.get("session-a")).toBeGreaterThan(idleRank ?? 0)
  })

  test("clears status and ordering when a session is archived", () => {
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-1", "retry"))
    applyGlobalSessionStatusEvent("/project", {
      type: "session.patched",
      properties: {
        sessionID: "ses-1",
        patch: { time: { archived: 3 } },
      },
    } satisfies SyncEvent)

    expect(useGlobalSessionStatusStore.getState().statusById.has("ses-1")).toBe(false)
    expect(useGlobalSessionStatusStore.getState().resolvedStatusById.has("ses-1")).toBe(false)
    expect(useSessionOrderingStore.getState().rankById.has("ses-1")).toBe(false)
  })

  test("does not let a delayed empty snapshot erase a newer busy event", () => {
    const baselineRevision = getGlobalSessionStatusRevision()
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-1", "busy"))

    applyGlobalSessionStatusSnapshot("/project", {}, ["ses-1"], baselineRevision)

    expect(useGlobalSessionStatusStore.getState().statusById.get("ses-1")?.status.type).toBe("busy")
  })

  test("does not let a delayed busy snapshot resurrect a newer idle event", () => {
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-1", "busy"))
    const baselineRevision = getGlobalSessionStatusRevision()
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-1", "idle"))

    applyGlobalSessionStatusSnapshot("/project", { "ses-1": { type: "busy" } }, ["ses-1"], baselineRevision)

    expect(useGlobalSessionStatusStore.getState().statusById.has("ses-1")).toBe(false)
    expect(useGlobalSessionStatusStore.getState().resolvedStatusById.get("ses-1")).toBe("idle")
  })

  test("does not let a snapshot from a previous runtime repopulate reset state", () => {
    setGlobalSessionStatus("ses-retained-active", "/old-project", "busy")
    setGlobalSessionStatus("ses-retained-idle", "/old-project", "idle")
    const baselineRevision = getGlobalSessionStatusRevision()
    resetGlobalSessionStatuses()

    const resetState = useGlobalSessionStatusStore.getState()
    expect(resetState.statusById.size).toBe(0)
    expect(resetState.resolvedStatusById.size).toBe(0)
    expect(resetState.statusSnapshotAtByDirectory.size).toBe(0)
    expect(resetState.revisionById.size).toBe(0)

    applyGlobalSessionStatusSnapshot(
      "/project",
      { "ses-old-runtime": { type: "busy" } },
      ["ses-old-runtime"],
      baselineRevision,
    )

    expect(useGlobalSessionStatusStore.getState().statusById.has("ses-old-runtime")).toBe(false)
  })

  test("applies monotonic active snapshots without clearing known or explicit idle sessions", () => {
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-existing", "busy"))
    applyGlobalSessionStatusEvent("/project", statusEvent("ses-idle", "busy"))

    applyGlobalSessionStatusSnapshot(
      "/project",
      {
        "ses-new": { type: "retry", attempt: 1, message: "wait", next: 1 },
        "ses-idle": { type: "idle" },
      },
      ["ses-existing", "ses-idle", "ses-new"],
      getGlobalSessionStatusRevision(),
      "monotonic",
    )

    const state = useGlobalSessionStatusStore.getState()
    expect(state.statusById.get("ses-existing")?.status.type).toBe("busy")
    expect(state.statusById.get("ses-idle")?.status.type).toBe("busy")
    expect(state.statusById.get("ses-new")?.status.type).toBe("retry")
    expect(state.resolvedStatusById.get("ses-new")).toBe("retry")
  })

  test("keeps active membership stable for snapshots with the same active IDs", () => {
    applyGlobalSessionStatusSnapshot("/repo", { "session-a": { type: "busy" } }, ["session-a"])
    const before = activeSessionIds()

    applyGlobalSessionStatusSnapshot("/repo", {
      "session-a": { type: "retry", attempt: 1, message: "wait", next: 1 },
    }, ["session-a"])

    expect(activeSessionIds()).toBe(before)
  })

  test("updates active membership when a snapshot adds and removes IDs", () => {
    applyGlobalSessionStatusSnapshot("/repo", { "session-a": { type: "busy" } }, ["session-a"])
    const before = activeSessionIds()

    applyGlobalSessionStatusSnapshot("/repo", {
      "session-a": { type: "busy" },
      "session-b": { type: "busy" },
    }, ["session-a", "session-b"])
    const added = activeSessionIds()
    expect(added).not.toBe(before)
    expect(added?.has("session-a")).toBe(true)
    expect(added?.has("session-b")).toBe(true)

    applyGlobalSessionStatusSnapshot("/repo", { "session-b": { type: "busy" } }, ["session-a", "session-b"])
    const removed = activeSessionIds()
    expect(removed).not.toBe(added)
    expect(removed?.has("session-a")).toBe(false)
    expect(removed?.has("session-b")).toBe(true)
  })

  test("clears active membership when a runtime reset replaces status state", () => {
    applyGlobalSessionStatusEvent("/repo", {
      type: "session.status",
      properties: { sessionID: "session-a", status: { type: "busy" } },
    } as SyncEvent)

    replaceGlobalSessionStatusById(new Map())

    expect(activeSessionIds()?.size).toBe(0)
  })

  test("clears an explicitly idle known session when directory aliases differ", () => {
    applyGlobalSessionStatusSnapshot("/canonical/repo", { "session-a": { type: "busy" } }, ["session-a"])
    applyGlobalSessionStatusSnapshot("/alias/repo", { "session-a": { type: "idle" } }, ["session-a"])

    expect(useGlobalSessionStatusStore.getState().statusById.has("session-a")).toBe(false)
  })

  test("protects optimistic busy state from an overtaking idle snapshot for a bounded grace period", () => {
    const originalNow = Date.now
    try {
      Date.now = () => 1_000
      setGlobalSessionStatus("ses-optimistic", "/project", "busy", { optimistic: true })
      const baselineRevision = getGlobalSessionStatusRevision()

      applyGlobalSessionStatusSnapshot("/project", {}, ["ses-optimistic"], baselineRevision)
      expect(useGlobalSessionStatusStore.getState().statusById.get("ses-optimistic")?.status.type).toBe("busy")

      Date.now = () => 11_001
      applyGlobalSessionStatusSnapshot("/project", {}, ["ses-optimistic"], baselineRevision)
      expect(useGlobalSessionStatusStore.getState().statusById.has("ses-optimistic")).toBe(false)
      expect(useGlobalSessionStatusStore.getState().resolvedStatusById.get("ses-optimistic")).toBe("idle")
    } finally {
      Date.now = originalNow
    }
  })

  test("bounds terminal history without evicting live activity", () => {
    const activeIds = Array.from({ length: 25 }, (_, index) => `ses-active-${index}`)
    for (const sessionId of activeIds) {
      setGlobalSessionStatus(sessionId, "/project", "busy")
    }
    for (let index = 0; index < 2_100; index += 1) {
      setGlobalSessionStatus(`ses-inactive-${index}`, "/project", "idle")
    }

    const compacted = useGlobalSessionStatusStore.getState()
    expect(compacted.resolvedStatusById.size <= 2_000 + compacted.statusById.size).toBe(true)
    expect(compacted.revisionById.size <= 2_000 + compacted.statusById.size).toBe(true)
    expect(compacted.revisionFloor).toBeGreaterThan(0)
    expect(compacted.resolvedStatusById.has("ses-inactive-0")).toBe(false)
    for (const sessionId of activeIds) {
      expect(compacted.statusById.get(sessionId)?.status.type).toBe("busy")
      expect(compacted.resolvedStatusById.get(sessionId)).toBe("busy")
      expect(compacted.revisionById.has(sessionId)).toBe(true)
    }

    setGlobalSessionStatus(activeIds[0], "/project", "idle")
    const state = useGlobalSessionStatusStore.getState()
    expect(state.statusById.has(activeIds[0])).toBe(false)
    expect(state.resolvedStatusById.get(activeIds[0])).toBe("idle")
    expect(resolveSessionStatusType(state.resolvedStatusById.get(activeIds[0]), "busy")).toBe("idle")
  })

  test("publishes status, ordering, and timing once for a large event batch", () => {
    let statusPublications = 0
    let orderingPublications = 0
    let timingPublications = 0
    const unsubscribeStatus = useGlobalSessionStatusStore.subscribe(() => { statusPublications += 1 })
    const unsubscribeOrdering = useSessionOrderingStore.subscribe(() => { orderingPublications += 1 })
    const unsubscribeTiming = useSessionActivityTimingStore.subscribe(() => { timingPublications += 1 })
    const events = Array.from({ length: 1_000 }, (_, index) => ({
      type: "session.status",
      properties: { sessionID: `session-${index}`, status: { type: "busy" }, turnStart: { at: Date.now(), source: "live" } },
    } as SyncEvent))

    applyGlobalSessionStatusEvents("/repo", events)

    unsubscribeStatus()
    unsubscribeOrdering()
    unsubscribeTiming()
    expect(useGlobalSessionStatusStore.getState().activeSessionIds.size).toBe(1_000)
    expect(statusPublications).toBe(1)
    expect(orderingPublications).toBe(1)
    expect(timingPublications).toBe(1)
  })

  test("keeps lifecycle event order inside a batch", () => {
    applyGlobalSessionStatusEvents("/repo", [
      {
        type: "session.status",
        properties: { sessionID: "session-a", status: { type: "busy" } },
      } as SyncEvent,
      {
        type: "session.deleted",
        properties: { sessionID: "session-a" },
      } as SyncEvent,
    ])

    expect(useGlobalSessionStatusStore.getState().statusById.has("session-a")).toBe(false)
    expect(useSessionOrderingStore.getState().rankById.has("session-a")).toBe(false)
    expect(useSessionActivityTimingStore.getState().startedAt.has("session-a")).toBe(false)
  })
})

describe("background subagent keeps its parent's turn open", () => {
  const busy = (sessionID: string): SyncEvent => ({ type: "session.status", properties: { sessionID, status: { type: "busy" }, turnStart: { at: Date.now(), source: "live" } } } as SyncEvent)
  const idle = (sessionID: string): SyncEvent => ({ type: "session.idle", properties: { sessionID } } as SyncEvent)
  const timing = () => useSessionActivityTimingStore.getState()

  beforeEach(() => {
    setSessionParentResolver((sessionId) => (sessionId === "child" ? "parent" : undefined))
  })

  test("the parent's timer runs through the pause and settles when the subagent ends", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("parent"), busy("child")])
    applyGlobalSessionStatusEvents("/repo", [idle("parent")])

    const active = useGlobalSessionStatusStore.getState().activeSessionIds
    expect(active.has("parent")).toBe(false)
    expect(hasActiveSubagent("parent", active)).toBe(true)
    expect(timing().startedAt.has("parent")).toBe(true)
    expect(timing().settledMs.has("parent")).toBe(false)

    applyGlobalSessionStatusEvents("/repo", [idle("child")])
    expect(timing().startedAt.has("parent")).toBe(false)
    expect(timing().settledMs.has("parent")).toBe(true)
  })

  test("a caller can resolve nested lineage without changing the display resolver", () => {
    const parents = new Map([["grandchild", "nested-child"], ["nested-child", "nested-parent"]])
    const active = new Set(["grandchild"])
    expect(hasActiveSubagent("nested-parent", active, (id) => parents.get(id))).toBe(true)
    expect(hasActiveSubagent("nested-parent", active)).toBe(false)
    expect(hasActiveSubagent("parent", new Set(["child"]))).toBe(true)
  })

  test("a subagent ending while the parent runs again leaves the parent's timer alone", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("parent"), busy("child")])
    applyGlobalSessionStatusEvents("/repo", [idle("parent")])
    applyGlobalSessionStatusEvents("/repo", [idle("child"), busy("parent")])

    expect(timing().startedAt.has("parent")).toBe(true)
    applyGlobalSessionStatusEvents("/repo", [idle("parent")])
    expect(timing().settledMs.has("parent")).toBe(true)
  })

  test("a status snapshot does not settle a parent whose subagent is running", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("parent"), busy("child")])
    applyGlobalSessionStatusSnapshot("/repo", { child: { type: "busy" } }, ["parent", "child"])
    expect(timing().startedAt.has("parent")).toBe(true)
  })
})

describe("background tasks keep a session's turn open", () => {
  const idle = (sessionID: string): SyncEvent => ({ type: "session.idle", properties: { sessionID } } satisfies SyncEvent)
  const timing = () => useSessionActivityTimingStore.getState()
  const setTasks = (sessionID: string, count: number) => applySessionBackgroundTasksEvent(
    sessionID,
    Array.from({ length: count }, (_, index) => ({ id: `task-${index}`, type: "local_bash", description: "Wait for the job" })),
    getRuntimeKey(),
  )

  beforeEach(() => {
    setSessionParentResolver(() => undefined)
    useSessionBackgroundTasksStore.setState({ tasksBySession: new Map(), eventRevisionBySession: new Map(), revision: 0 })
  })

  test("the timer runs through the wait and settles when the last task ends", () => {
    applyGlobalSessionStatusEvents("/repo", [statusEvent("session", "busy")])
    setTasks("session", 1)
    applyGlobalSessionStatusEvents("/repo", [idle("session")])

    expect(useGlobalSessionStatusStore.getState().activeSessionIds.has("session")).toBe(false)
    expect(timing().startedAt.has("session")).toBe(true)
    expect(timing().settledMs.has("session")).toBe(false)

    setTasks("session", 0)
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.has("session")).toBe(true)
  })

  test("tasks ending while the session runs again leave its timer alone", () => {
    applyGlobalSessionStatusEvents("/repo", [statusEvent("session", "busy")])
    setTasks("session", 1)
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    applyGlobalSessionStatusEvents("/repo", [statusEvent("session", "busy")])
    setTasks("session", 0)

    expect(timing().startedAt.has("session")).toBe(true)
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().settledMs.has("session")).toBe(true)
  })

  test("a status snapshot does not settle a session waiting on background tasks", () => {
    applyGlobalSessionStatusEvents("/repo", [statusEvent("session", "busy")])
    setTasks("session", 1)
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    applyGlobalSessionStatusSnapshot("/repo", {}, ["session"])
    expect(timing().startedAt.has("session")).toBe(true)
  })
})

describe("a background command keeps its session's turn open", () => {
  const busy = (sessionID: string): SyncEvent => ({ type: "session.status", properties: { sessionID, status: { type: "busy" }, turnStart: { at: Date.now(), source: "live" } } } as SyncEvent)
  const idle = (sessionID: string): SyncEvent => ({ type: "session.idle", properties: { sessionID } } as SyncEvent)
  const started: SyncEvent = {
    type: "shell.started",
    properties: { shell: { id: "sh_1", sessionID: "session", command: "sleep 300", file: "/tmp/sh_1.out", startedAt: 1 } },
  }
  const ended: SyncEvent = { type: "shell.ended", properties: { shellID: "sh_1", end: { kind: "exited", status: "exited", exit: 0 }, endedAt: 2 } }
  const timing = () => useSessionActivityTimingStore.getState()

  beforeEach(() => {
    resetBackgroundShells()
    // Tasks left behind by the describe above keep a turn open on their own, so
    // this one starts from a session with no background work but its command.
    useSessionBackgroundTasksStore.setState({ tasksBySession: new Map(), eventRevisionBySession: new Map(), revision: 0 })
  })

  test("the timer runs through the pause and settles when the command ends", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyBackgroundShellEvents("/repo", [started])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])

    expect(useGlobalSessionStatusStore.getState().activeSessionIds.has("session")).toBe(false)
    expect(timing().startedAt.has("session")).toBe(true)

    applyBackgroundShellEvents("/repo", [ended])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.has("session")).toBe(true)
  })

  test("a command ending while the session runs again leaves the timer alone", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyBackgroundShellEvents("/repo", [started])
    applyGlobalSessionStatusEvents("/repo", [idle("session"), busy("session")])
    applyBackgroundShellEvents("/repo", [ended])
    expect(timing().startedAt.has("session")).toBe(true)
  })

  test("a status snapshot does not settle a session waiting on its command", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyBackgroundShellEvents("/repo", [started])
    applyGlobalSessionStatusSnapshot("/repo", {}, ["session"])
    expect(timing().startedAt.has("session")).toBe(true)
  })
})

describe("getOpenTurnSessionIds", () => {
  beforeEach(() => {
    setSessionParentResolver((sessionId) => (sessionId === "child" ? "parent" : undefined))
    resetBackgroundShells()
    useSessionBackgroundTasksStore.setState({ tasksBySession: new Map(), eventRevisionBySession: new Map(), revision: 0 })
  })

  test("collects active sessions, ancestors, shell waiters and task waiters", () => {
    applyGlobalSessionStatusEvents("/repo", [statusEvent("active", "busy"), statusEvent("child", "busy")])
    applyBackgroundShellEvents("/repo", [{
      type: "shell.started",
      properties: { shell: { id: "sh_open", sessionID: "shell-waiting", command: "sleep 300", file: "/tmp/sh_open.out", startedAt: 1 } },
    } satisfies SyncEvent])
    applySessionBackgroundTasksEvent("task-waiting", [{ id: "task-open", type: "local_bash", description: "Wait" }], getRuntimeKey())

    const open = getOpenTurnSessionIds()
    expect(open.has("active")).toBe(true)
    expect(open.has("parent")).toBe(true)
    expect(open.has("shell-waiting")).toBe(true)
    expect(open.has("task-waiting")).toBe(true)
    expect(open.has("idle")).toBe(false)
  })
})

describe("what a session row says keeps its turn open", () => {
  test("its own run first, then a running workflow over its agents' subagent state, then a command", () => {
    expect(resolveSessionTurnActivity("running", true, true)).toBe("running")
    expect(resolveSessionTurnActivity("subagent", true, false)).toBe("workflow")
    expect(resolveSessionTurnActivity(null, true, false)).toBe("workflow")
    expect(resolveSessionTurnActivity("subagent", false, true)).toBe("subagent")
    expect(resolveSessionTurnActivity(null, false, true)).toBe("shell")
    expect(resolveSessionTurnActivity(null, false, false)).toBeNull()
    expect(resolveSessionTurnActivity(null, false, false, true)).toBe("pullRequest")
    expect(resolveSessionTurnActivity(null, false, true, true)).toBe("shell")
    expect(resolveSessionTurnActivity("running", false, false, true)).toBe("running")
    expect(resolveSessionTurnActivity(null, false, false, true, true)).toBe("image")
    expect(resolveSessionTurnActivity(null, false, true, false, true)).toBe("shell")
    expect(resolveSessionTurnActivity(null, false, false, false, false, true)).toBe("extensionWait")
    expect(resolveSessionTurnActivity(null, false, false, true, false, true)).toBe("pullRequest")
    expect(resolveSessionTurnActivity("subagent", false, false, false, false, true)).toBe("subagent")
  })
})

describe("a pull request watch marks a waiting session without holding its turn timer", () => {
  const busy = (sessionID: string, at = Date.now(), source: "live" | "host" = "live"): SyncEvent => ({
    type: "session.status",
    properties: { sessionID, status: { type: "busy" }, turnStart: { at, source } },
  })
  const idle = (sessionID: string): SyncEvent => ({ type: "session.idle", properties: { sessionID } })
  const shellStarted: SyncEvent = {
    type: "shell.started",
    properties: { shell: { id: "sh_1", sessionID: "session", command: "sleep 300", file: "/tmp/sh_1.out", startedAt: 1 } },
  }
  const shellEnded: SyncEvent = { type: "shell.ended", properties: { shellID: "sh_1", end: { kind: "exited", status: "exited", exit: 0 }, endedAt: 2 } }
  const watch = {
    sessionID: "session", directory: "/repo", url: "https://example.test/pr/1", number: 1, title: "PR", status: "pending" as const, startedAt: 1,
  }
  const timing = () => useSessionActivityTimingStore.getState()

  beforeEach(() => {
    resetBackgroundShells()
  })

  test("the timer settles when the session goes idle on the watch", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyPrWatches(1, "session", [watch])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.has("session")).toBe(true)

    const settled = timing().settledMs.get("session")
    applyPrWatches(2, "session", [])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.get("session")).toBe(settled)
  })

  test("a wake starts a new turn with its own start", () => {
    const firstStart = Date.now() - 60_000
    applyGlobalSessionStatusEvents("/repo", [busy("session", firstStart)])
    applyPrWatches(1, "session", [watch])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(false)

    const wakeStart = Date.now()
    applyGlobalSessionStatusEvents("/repo", [busy("session", wakeStart, "host")])
    applyPrWatches(2, "session", [])
    expect(timing().startedAt.get("session")).toBe(wakeStart)

    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().settledMs.get("session")).toBeLessThan(60_000)
  })

  test("a watch ending leaves a session its command still holds", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyPrWatches(1, "session", [watch])
    applyBackgroundShellEvents("/repo", [shellStarted])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(true)

    applyPrWatches(2, "session", [])
    expect(timing().startedAt.has("session")).toBe(true)
  })

  test("a command ending settles the timer while the watch remains", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyPrWatches(1, "session", [watch])
    applyBackgroundShellEvents("/repo", [shellStarted])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(true)

    applyBackgroundShellEvents("/repo", [shellEnded])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.has("session")).toBe(true)
  })

  test("a status snapshot leaves a settled wait settled", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyPrWatches(1, "session", [watch])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    const settled = timing().settledMs.get("session")

    applyGlobalSessionStatusSnapshot("/repo", {}, ["session"])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.get("session")).toBe(settled)
  })

  test("a status snapshot does not start a turn for an idle session waiting on its pull request", () => {
    resetSessionActivityTiming()
    applyPrWatches(1, "session", [watch])
    applyGlobalSessionStatusSnapshot("/repo", {}, ["session"])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(needsHostTurnStarts()).toBe(false)
  })
})

describe("an extension wait marks a waiting session without holding its turn timer", () => {
  const busy = (sessionID: string, at = Date.now(), source: "live" | "host" = "live"): SyncEvent => ({
    type: "session.status",
    properties: { sessionID, status: { type: "busy" }, turnStart: { at, source } },
  })
  const idle = (sessionID: string): SyncEvent => ({ type: "session.idle", properties: { sessionID } })
  const wait = {
    waitId: "timer-1", sessionID: "session", directory: "/repo", source: "timer", extension: "OpenChamber",
    title: "Timer", label: null, args: { minutes: 30 }, startedAt: 1, status: "waiting" as const,
  }
  const timing = () => useSessionActivityTimingStore.getState()

  test("the timer settles when the session goes idle on the wait", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("session")])
    applyExtensionWaits(1, "session", [wait])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.has("session")).toBe(true)

    const settled = timing().settledMs.get("session")
    applyExtensionWaits(2, "session", [])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(timing().settledMs.get("session")).toBe(settled)
  })

  test("a wake starts a new turn with its own start", () => {
    const firstStart = Date.now() - 60_000
    applyGlobalSessionStatusEvents("/repo", [busy("session", firstStart)])
    applyExtensionWaits(1, "session", [wait])
    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().startedAt.has("session")).toBe(false)

    const wakeStart = Date.now()
    applyGlobalSessionStatusEvents("/repo", [busy("session", wakeStart, "host")])
    applyExtensionWaits(2, "session", [])
    expect(timing().startedAt.get("session")).toBe(wakeStart)

    applyGlobalSessionStatusEvents("/repo", [idle("session")])
    expect(timing().settledMs.get("session")).toBeLessThan(60_000)
  })

  test("a status snapshot does not start a turn for an idle session waiting on an extension", () => {
    resetSessionActivityTiming()
    applyExtensionWaits(1, "session", [wait])
    applyGlobalSessionStatusSnapshot("/repo", {}, ["session"])
    expect(timing().startedAt.has("session")).toBe(false)
    expect(needsHostTurnStarts()).toBe(false)
  })
})

describe("a child session's background work keeps its ancestor's turn open", () => {
  const busy = (sessionID: string): SyncEvent => ({
    type: "session.status",
    properties: { sessionID, status: { type: "busy" }, turnStart: { at: Date.now(), source: "live" } },
  })
  const idle = (sessionID: string): SyncEvent => ({
    type: "session.status",
    properties: { sessionID, status: { type: "idle" } },
  })
  const childShellStarted: SyncEvent = {
    type: "shell.started",
    properties: { shell: { id: "sh_child", sessionID: "child", command: "sleep 300", file: "/tmp/sh_child.out", startedAt: 1 } },
  }
  const childShellEnded: SyncEvent = {
    type: "shell.ended",
    properties: { shellID: "sh_child", end: { kind: "exited", status: "exited", exit: 0 }, endedAt: 2 },
  }
  const timing = () => useSessionActivityTimingStore.getState()

  beforeEach(() => {
    resetBackgroundShells()
    setSessionParentResolver((sessionId) => (sessionId === "child" ? "parent" : undefined))
  })

  test("the parent's timer holds through an idle child's background command and settles when the command ends", () => {
    applyGlobalSessionStatusEvents("/repo", [busy("parent"), busy("child")])
    applyBackgroundShellEvents("/repo", [childShellStarted])
    applyGlobalSessionStatusEvents("/repo", [idle("child"), idle("parent")])

    expect(useGlobalSessionStatusStore.getState().activeSessionIds.size).toBe(0)
    expect(timing().startedAt.has("child")).toBe(true)
    expect(timing().startedAt.has("parent")).toBe(true)

    applyGlobalSessionStatusSnapshot("/repo", {}, ["parent", "child"])
    expect(timing().startedAt.has("parent")).toBe(true)

    applyBackgroundShellEvents("/repo", [childShellEnded])
    expect(timing().startedAt.has("child")).toBe(false)
    expect(timing().settledMs.has("child")).toBe(true)
    expect(timing().startedAt.has("parent")).toBe(false)
    expect(timing().settledMs.has("parent")).toBe(true)
  })
})
