import { afterEach, expect, test } from "bun:test"
import type { MessagePage } from "@/lib/opencode/client"
import type { JsonValue, Message, Session } from "@/lib/opencode/model"
import { translateNativeEvent } from "@/lib/native-agents/events"
import { getRuntimeKey } from "@/lib/runtime-switch"
import { ChildStoreManager } from "./child-store"
import { SessionMessageLoader, setImperativeSessionMessageLoader, type SessionMessagePageSource } from "./session-message-loader"
import { getSessionPrefetch, setSessionPrefetch } from "./session-prefetch-cache"
import { createEventRoutingIndex, handleEvent } from "./sync-context"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

const target = { directory: "/revert-loader-test", sessionID: "ses_revert" }
const message: Message = { id: "msg_deleted", sessionID: target.sessionID, role: "user", time: { created: 1 } }
const emptyPage: MessagePage = { items: [], cursor: {} }
const oldPage: MessagePage = { items: [{ info: message, parts: [] }], cursor: {} }

function setup(getSessionMessages: SessionMessagePageSource["getSessionMessages"]) {
  const childStores = new ChildStoreManager()
  const loader = new SessionMessageLoader(childStores, { sdk: { getSessionMessages }, runtimeKey: getRuntimeKey() })
  loader.initializeCreatedSession(target)
  const store = childStores.ensureChild(target.directory, { bootstrap: false })
  setImperativeSessionMessageLoader(loader)
  cleanups.push(() => {
    setImperativeSessionMessageLoader(null)
    loader.dispose()
    childStores.disposeAll()
  })
  const commit = (directory = target.directory) => handleEvent(directory, {
    type: "session.revert.committed", properties: { sessionID: target.sessionID, to: message.id },
  }, childStores, createEventRoutingIndex(), getRuntimeKey())
  return { loader, store, commit }
}

test("a committed revert clears optimistic shadows before the next empty snapshot", async () => {
  const { loader, store, commit } = setup(async () => emptyPage)
  loader.optimisticAdd({ ...target, message, parts: [] })
  commit()
  expect(store.getState().message[target.sessionID]).toEqual([])
  await loader.refreshTail(target, 100)
  expect(store.getState().message[target.sessionID]).toEqual([])
})

test("a response started before commit cannot restore its deleted messages", async () => {
  let resolvePage: (page: MessagePage) => void = () => { throw new Error("Request has not started") }
  const pendingPage = new Promise<MessagePage>((resolve) => { resolvePage = resolve })
  const { loader, store, commit } = setup(() => pendingPage)
  store.setState({ message: { [target.sessionID]: [message] } })
  const pending = loader.refreshTail(target, 100)
  commit()
  resolvePage(oldPage)
  await pending
  expect(store.getState().message[target.sessionID]).toEqual([])
})

test("commit preserves optimistic messages before the boundary and resolves an unindexed directory", async () => {
  const { loader, store, commit } = setup(async () => emptyPage)
  const survivor: Message = { ...message, id: "msg_survivor", time: { created: 0 } }
  loader.optimisticAdd({ ...target, message: survivor, parts: [] })
  loader.optimisticAdd({ ...target, message, parts: [] })
  commit("/unindexed-revert-directory")
  expect(store.getState().message[target.sessionID]).toEqual([survivor])
  // Empty visible state makes the remaining shadow observable independently
  // of the materializer's merge of existing messages.
  store.setState({ message: { [target.sessionID]: [] } })
  await loader.refreshTail(target, 100)
  expect(store.getState().message[target.sessionID]).toEqual([survivor])
})

test("an older-page response crossing commit cannot restore the deleted range", async () => {
  let resolvePage: (page: MessagePage) => void = () => { throw new Error("Request has not started") }
  const pendingPage = new Promise<MessagePage>((resolve) => { resolvePage = resolve })
  let reads = 0
  const { loader, store, commit } = setup(async () => ++reads === 1
    ? { ...oldPage, cursor: { next: "older" } }
    : pendingPage)
  store.setState({ message: { [target.sessionID]: [message] } })
  loader.invalidateSession(target)
  await loader.ensure(target)
  const pending = loader.loadOlder(target)
  commit()
  resolvePage(oldPage)
  await pending
  expect(store.getState().message[target.sessionID]).toEqual([])
})

test("commit clears prefetch coverage even when no loader entry exists", () => {
  const childStores = new ChildStoreManager()
  const loader = new SessionMessageLoader(childStores, {
    sdk: { getSessionMessages: async () => emptyPage }, runtimeKey: getRuntimeKey(),
  })
  setImperativeSessionMessageLoader(loader)
  cleanups.push(() => { setImperativeSessionMessageLoader(null); loader.dispose(); childStores.disposeAll() })
  setSessionPrefetch({ ...target, limit: 100, complete: true })
  handleEvent(target.directory, {
    type: "session.revert.committed", properties: { sessionID: target.sessionID, to: message.id },
  }, childStores, createEventRoutingIndex(), getRuntimeKey())
  expect(getSessionPrefetch(target.directory, target.sessionID)).toBeUndefined()
})

test("a no-op commit still clears shadows and cached coverage while preserving another session", async () => {
  const { loader, store, commit } = setup(async () => emptyPage)
  const otherTarget = { ...target, sessionID: "ses_other" }
  loader.initializeCreatedSession(otherTarget)
  const otherMessage: Message = { ...message, id: "msg_other", sessionID: otherTarget.sessionID }
  loader.optimisticAdd({ ...otherTarget, message: otherMessage, parts: [] })
  loader.optimisticAdd({ ...target, message, parts: [] })
  store.setState({ message: { ...store.getState().message, [target.sessionID]: [] } })
  expect(getSessionPrefetch(target.directory, target.sessionID)).toBeDefined()

  commit()

  expect(getSessionPrefetch(target.directory, target.sessionID)).toBeUndefined()
  expect(getSessionPrefetch(otherTarget.directory, otherTarget.sessionID)).toBeDefined()
  await loader.refreshTail(target, 100)
  await loader.refreshTail(otherTarget, 100)
  expect(store.getState().message[target.sessionID]).toEqual([])
  expect(store.getState().message[otherTarget.sessionID]).toEqual([otherMessage])
})

test("a commit that keeps older records keeps the way to older history", async () => {
  const kept: Message = { ...message, id: "msg_kept", time: { created: 0 } }
  const older: Message = { ...message, id: "msg_older", time: { created: -1 } }
  const cursors: Array<string | undefined> = []
  const { loader, store, commit } = setup(async (_id, options) => {
    cursors.push(options?.cursor)
    return options?.cursor
      ? { items: [{ info: older, parts: [] }], cursor: {} }
      : { items: [{ info: kept, parts: [] }, { info: message, parts: [] }], cursor: { next: "before-kept" } }
  })
  // A session already holding its tail reads one page, not several turns.
  store.setState({ message: { [target.sessionID]: [kept, message] } })
  await loader.ensure(target, { force: true })
  expect(loader.getSnapshot(target)).toMatchObject({ cursor: "before-kept", complete: false })

  commit()

  expect(store.getState().message[target.sessionID]).toEqual([kept])
  expect(loader.getSnapshot(target)).toMatchObject({ status: "ready", cursor: "before-kept", complete: false })
  await loader.loadOlder(target)
  expect(cursors).toEqual([undefined, "before-kept"])
  expect(store.getState().message[target.sessionID]).toEqual([older, kept])
})

test("a commit that cuts every loaded record starts coverage over", async () => {
  const { loader, store, commit } = setup(async () => ({ items: [{ info: message, parts: [] }], cursor: { next: "older" } }))
  await loader.ensure(target, { force: true })
  expect(loader.getSnapshot(target)).toMatchObject({ resolved: true, cursor: "older" })
  commit()
  expect(store.getState().message[target.sessionID]).toEqual([])
  expect(loader.getSnapshot(target)).toMatchObject({ resolved: false, cursor: undefined, complete: false })
})

test("a replay of events from before a native revert cannot restore the discarded messages", () => {
  const childStores = new ChildStoreManager()
  cleanups.push(() => childStores.disposeAll())
  const sessionID = "ncv_00000000-0000-4000-8000-000000000001"
  const session: Session = {
    id: sessionID, projectID: "project", title: "Session", directory: target.directory, cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 },
    metadata: { openchamber: { native: { kind: "unified", backend: "claude", historyRevision: 2 } } },
  }
  const kept: Message = { id: "ncv_u_kept", sessionID, role: "user", time: { created: 1 } }
  const store = childStores.ensureChild(target.directory, { bootstrap: false })
  store.setState({ session: [session], message: { [sessionID]: [kept] }, part: {} })
  const replay = (type: string, properties: Record<string, JsonValue>) => {
    const event = translateNativeEvent({ id: "event", type, properties })
    if (!event) throw new Error(`The native event schema refused ${type}`)
    handleEvent(target.directory, event, childStores, createEventRoutingIndex(), getRuntimeKey())
  }
  const prompt = (id: string, created: number) => ({ id, sessionID, role: "user", time: { created }, agent: "build", model: { providerID: "claude-native", modelID: "opus" } })
  const text = (messageID: string) => ({ id: `${messageID}_p0`, sessionID, messageID, type: "text", text: "text" })

  replay("message.updated", { info: prompt("ncv_u_discarded", 2), nativeHistoryRevision: 1 })
  replay("message.part.updated", { part: text("ncv_u_discarded"), nativeHistoryRevision: 1 })
  expect(store.getState().message[sessionID]).toEqual([kept])
  expect(store.getState().part.ncv_u_discarded).toBeUndefined()

  replay("message.updated", { info: prompt("ncv_u_resent", 3), nativeHistoryRevision: 2 })
  replay("message.updated", { info: prompt("ncv_u_unstamped", 4) })
  expect(store.getState().message[sessionID].map((record) => record.id)).toEqual(["ncv_u_kept", "ncv_u_resent", "ncv_u_unstamped"])
})
