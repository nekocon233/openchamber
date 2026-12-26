
import { create } from "zustand"
import { clearDesktopSessionNotifications } from "@/lib/macDesktop"
import { clearNativeSessionNotifications, nativeSessionBannersAvailable } from "@/lib/nativeNotifications"
import { runtimeFetch } from "@/lib/runtime-fetch"
import { spaceIdOfLocation } from "@/lib/locations/location"
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { getKnownSessionIds, getSessionFamilyIds, getUnreadSessionIds, markSessionsUnreadSeen, markSessionUnreadSeen, useSessionUnread } from "./session-unread"

export type ErrorNotification = {
  type?: string
  viewed?: boolean
  directory?: string
  session?: string
  time: number
  error?: { name: string | null; message: string | null; responseBody?: string | null }
}

const MAX_NOTIFICATIONS = 500
const NOTIFICATION_TTL_MS = 1000 * 60 * 60 * 24 * 30

function pruneNotifications(list: ErrorNotification[]): ErrorNotification[] {
  const cutoff = Date.now() - NOTIFICATION_TTL_MS
  const pruned = list.filter((n) => n.time >= cutoff)
  if (pruned.length <= MAX_NOTIFICATIONS) return pruned
  return pruned.slice(pruned.length - MAX_NOTIFICATIONS)
}

interface NotificationStore {
  index: {
    sessionUnseenById?: Record<string, number>
    session: { unseenCount: Record<string, number>; unseenHasError?: Record<string, boolean> }
    project?: { unseenCount: Record<string, number>; unseenHasError?: Record<string, boolean> }
  }
  list: ErrorNotification[]
  append: (notification: ErrorNotification) => void
}

export const useNotificationStore = create<NotificationStore>((set, get) => ({
  index: { sessionUnseenById: {}, session: { unseenCount: {}, unseenHasError: {} }, project: { unseenCount: {}, unseenHasError: {} } },
  list: [],
  append: (notification) => {
    set({ list: pruneNotifications([...get().list, notification]) })
  },
}))

export function appendErrorNotification(notification: ErrorNotification) {
  useNotificationStore.getState().append(notification)
}

export function appendNotification(notification: ErrorNotification & { type?: string; viewed?: boolean }) {
  if (notification.error) {
    useNotificationStore.getState().append(notification)
  }
}

export function useSessionUnseenCount(sessionId?: string | null): number {
  const unread = useSessionUnread(sessionId ?? "")
  return unread ? 1 : 0
}

function closeWebPushSessionNotifications(sessionId: string, spaceId: string | null) {
  void navigator.serviceWorker?.getRegistration()
    .then((registration) => registration?.getNotifications())
    .then((shown) => {
      for (const notification of shown ?? []) {
        const owner = notification.data?.spaceId ?? spaceIdOfLocation(notification.data?.directory)
        if (notification.data?.sessionId === sessionId && owner === spaceId) notification.close()
      }
    })
    .catch(() => { /* a browser without push notifications has nothing to close */ })
}

export function sessionNotificationUrl(sessionId: string, action: 'view' | 'message-sent', directory?: string | null): string {
  const spaceId = spaceIdOfLocation(directory)
  return `/api/sessions/${encodeURIComponent(sessionId)}/${action}${spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : ''}`
}

function clearSessionNotifications(
  sessionId: string,
  { directory, clearNativeBanners = true }: { directory?: string | null; clearNativeBanners?: boolean } = {},
) {
  const session = directory === undefined ? useGlobalSessionsStore.getState().entityById.get(sessionId) : null
  const owner = directory ?? (session ? resolveGlobalSessionDirectory(session) : null)
  clearDesktopSessionNotifications(sessionId)
  closeWebPushSessionNotifications(sessionId, spaceIdOfLocation(owner))
  if (clearNativeBanners && nativeSessionBannersAvailable()) void clearNativeSessionNotifications(getSessionFamilyIds(sessionId))
  runtimeFetch(sessionNotificationUrl(sessionId, 'view', owner), { method: "POST" })
    .catch(() => { /* the phones drop them with the next push */ })
}

export function markSessionViewed(sessionId: string, directory?: string | null) {
  markSessionUnreadSeen(sessionId)
  clearSessionNotifications(sessionId, { directory })
}

export function markSessionRead(sessionId: string) {
  markSessionUnreadSeen(sessionId, { explicit: true })
  clearSessionNotifications(sessionId)
}

export function markAllSessionsViewed() {
  if (nativeSessionBannersAvailable()) void clearNativeSessionNotifications(getKnownSessionIds())
  for (const sessionId of markSessionsUnreadSeen(getUnreadSessionIds(), { explicit: true })) {
    clearSessionNotifications(sessionId, { clearNativeBanners: false })
  }
}

export function useLatestSessionError(sessionId: string): ErrorNotification | null {
  return useNotificationStore((s) => {
    if (!sessionId) return null
    for (let index = s.list.length - 1; index >= 0; index -= 1) {
      const notification = s.list[index]
      if (notification.session === sessionId) return notification
    }
    return null
  })
}
