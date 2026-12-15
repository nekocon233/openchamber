/// <reference lib="webworker" />

import { z } from 'zod';






declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision?: string }>;
};

const __precacheManifest = self.__WB_MANIFEST;

type PushPayload = {
  title?: string;
  body?: string;
  tag?: string;



  clear?: string[];
  data?: {
    url?: string;
    sessionId?: string;
    directory?: string;
    messageId?: string;
    type?: string;

    nid?: string;
  };
  icon?: string;
  badge?: string;
};

type NotificationData = {
  url?: string;
  sessionId?: string;
  directory?: string;
  messageId?: string;
  type?: string;
};

type NotificationClickMessage = {
  type: 'openchamber:notification-click';
  url?: string;
  sessionId?: string;
  directory?: string;
};

type NotificationClickAck = {
  type: 'openchamber:notification-click-ack';
  accepted?: boolean;
  installed?: boolean;
};

const SESSION_TAG_PREFIXES = ['ready-', 'error-', 'question-', 'permission-', 'goal-'] as const;
const NOTIFICATION_CLICK_ACK_TIMEOUT_MS = 300;

const getNotificationSessionId = (data: NotificationData | null, tag: string): string | undefined => {
  const explicitSessionId = data?.sessionId?.trim();
  if (explicitSessionId) return explicitSessionId;

  const prefix = SESSION_TAG_PREFIXES.find((candidate) => tag.startsWith(candidate));
  if (!prefix) return undefined;

  const taggedSessionId = tag.slice(prefix.length).split(':', 1)[0]?.trim();
  return taggedSessionId || undefined;
};

const getNotificationTargetUrl = (data: NotificationData | null, tag: string): string | null => {
  const sessionId = getNotificationSessionId(data, tag);
  const messageId = data?.messageId?.trim() || '';
  const fallbackUrl = (() => {
    if (!sessionId) return '';
    const search = new URLSearchParams({ session: sessionId });
    if (data?.directory?.trim()) search.set('directory', data.directory.trim());
    if (messageId) search.set('message', messageId);
    return `/?${search.toString()}`;
  })();
  const rawUrl = data?.url?.trim() || fallbackUrl;
  if (!rawUrl) return null;

  try {
    const target = new URL(rawUrl, self.location.origin);
    if (target.origin !== self.location.origin) {
      return fallbackUrl ? new URL(fallbackUrl, self.location.origin).href : null;
    }
    if (sessionId) {
      const urlSessionId = target.searchParams.get('session')?.trim() ?? '';
      target.searchParams.set('session', sessionId);
      if (data?.directory?.trim()) {
        target.searchParams.set('directory', data.directory.trim());
      } else if (urlSessionId && urlSessionId !== sessionId) {
        target.searchParams.delete('directory');
      }
      if (messageId) {
        target.searchParams.set('message', messageId);
      } else if (urlSessionId && urlSessionId !== sessionId) {
        target.searchParams.delete('message');
      }
    }
    return target.href;
  } catch {
    return fallbackUrl ? new URL(fallbackUrl, self.location.origin).href : null;
  }
};

const hasAppNavigationTarget = (targetUrl: string | null): boolean => {
  if (!targetUrl) return false;
  try {
    const parsed = new URL(targetUrl, self.location.origin);
    return parsed.pathname !== '/' || parsed.search.length > 0 || parsed.hash.length > 0;
  } catch {
    return false;
  }
};

const postNotificationClickIntent = (
  client: WindowClient,
  message: NotificationClickMessage,
): Promise<NotificationClickAck | null> => new Promise((resolve) => {
  const channel = new MessageChannel();
  let settled = false;
  const finish = (acknowledgement: NotificationClickAck | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    channel.port1.onmessage = null;
    channel.port1.close();
    resolve(acknowledgement);
  };
  const timeout = setTimeout(() => finish(null), NOTIFICATION_CLICK_ACK_TIMEOUT_MS);
  channel.port1.onmessage = (event: MessageEvent<NotificationClickAck>) => {
    finish(event.data?.type === 'openchamber:notification-click-ack' ? event.data : null);
  };
  channel.port1.start();

  try {
    client.postMessage(message, [channel.port2]);
  } catch {
    finish(null);
  }
});

const focusWindowClient = async (client: WindowClient): Promise<boolean> => {
  try {
    return Boolean(await client.focus());
  } catch {
    return false;
  }
};

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    const payload = (event.data?.json() ?? null) as PushPayload | null;
    if (!payload) {
      return;
    }

    await closeHandledNotifications(payload.clear);

    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const hasFocusedTopLevelClient = clients.some((client) => (
      (client.frameType === undefined || client.frameType === 'top-level') && client.focused
    ));
    if (hasFocusedTopLevelClient) {
      return;
    }

    const title = payload.title || 'OpenChamber';
    const body = payload.body ?? '';
    const icon = payload.icon ?? '/apple-touch-icon-180x180.png';
    const badge = payload.badge ?? '/favicon-32.png';

    const options: NotificationOptions & { renotify?: boolean } = {
      body,
      icon,
      badge,
      tag: payload.tag,
      data: payload.data,
    };
    if (payload.tag) {
      options.renotify = true;
    }
    await self.registration.showNotification(title, options);
  })());
});

async function closeHandledNotifications(entries: string[] | undefined): Promise<void> {
  if (!entries?.length) return;
  const covered = new Map<string, number | null>();
  for (const entry of entries) {
    const [tag, id] = entry.split('@');
    if (tag) covered.set(tag, id ? Number(id) : null);
  }
  const shown = await self.registration.getNotifications();
  for (const notification of shown) {
    if (!notification.tag || !covered.has(notification.tag)) continue;
    const upTo = covered.get(notification.tag) ?? null;

    const shownId = Number(notification.data?.nid);
    if (upTo === null || Number.isNaN(upTo) || Number.isNaN(shownId) || shownId <= upTo) notification.close();
  }
}

type NavigationReply = boolean | { openWindow: string };

const openWindowReplySchema = z.object({ type: z.literal('open-window'), url: z.url({ protocol: /^https?$/ }) });

const navigationWaitMs = (url: string): number => (new URL(url).searchParams.has('item') ? 3000 : 1500);

function requestAppNavigation(client: WindowClient, url: string): Promise<NavigationReply> {
  const waitMs = navigationWaitMs(url);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (reply: NavigationReply) => {
      clearTimeout(timeout);
      channel.port1.close();
      channel.port2.close();
      resolve(reply);
    };
    const timeout = setTimeout(() => finish(false), waitMs);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const openWindow = openWindowReplySchema.safeParse(event.data);
      finish(openWindow.success ? { openWindow: new URL(openWindow.data.url).href } : event.data === true);
    };
    channel.port1.onmessageerror = () => finish(false);
    try {
      client.postMessage({
        type: 'openchamber:notification-navigation',
        url,
        expiresAt: Date.now() + waitMs,
        canOpenWindow: true,
      }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

const focusHandled = (client: WindowClient): Promise<void> => client.focus().then(() => undefined, () => undefined);

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = (event.notification.data ?? null) as NotificationData | null;
  const sessionId = getNotificationSessionId(data, event.notification.tag ?? '');
  const directory = data?.directory?.trim() || undefined;
  const targetUrl = getNotificationTargetUrl(data, event.notification.tag ?? '');

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const clients = allClients.filter((client) => client.frameType === undefined || client.frameType === 'top-level');
    const orderedClients = [
      ...clients.filter((client) => client.focused),
      ...clients.filter((client) => !client.focused && client.visibilityState === 'visible'),
      ...clients.filter((client) => !client.focused && client.visibilityState !== 'visible'),
    ];

    const fallbackUrl = targetUrl ?? new URL('/', self.location.origin).href;
    let openWindowAttempted = false;
    const openTargetWindow = async (): Promise<boolean> => {
      if (openWindowAttempted || !self.clients.openWindow) return false;
      openWindowAttempted = true;
      try {
        const opened = new URL(fallbackUrl);
        if (opened.searchParams.has('item')) opened.searchParams.set('itemTab', '1');
        return Boolean(await self.clients.openWindow(opened.href));
      } catch {
        return false;
      }
    };
    if (orderedClients.length === 0) {
      await openTargetWindow();
      return;
    }

    if (!sessionId) {
      // Non-session app deep links (e.g. pull request ?item=... or workflow
      // ?workflowRun=...) route through the app router so the page can either
      // navigate in place or hand an external PR URL back to openWindow.
      if (targetUrl && hasAppNavigationTarget(targetUrl)) {
        const asksFirst = new URL(targetUrl).searchParams.has('item');
        for (const candidate of orderedClients) {
          try {
            if (!asksFirst) await candidate.focus();
            const reply = await requestAppNavigation(candidate, targetUrl);
            if (typeof reply === 'object') {
              await self.clients.openWindow(reply.openWindow).catch(() => null);
              return;
            }
            if (reply) {
              if (asksFirst) await focusHandled(candidate);
              return;
            }
            const navigated = await candidate.navigate(targetUrl);
            if (navigated) {
              if (asksFirst) await focusHandled(navigated);
              return;
            }
          } catch {
            // A window can close between enumeration and focus/navigation.
          }
        }
        await openTargetWindow();
        return;
      }

      // A targetless notification is informational. Reuse the existing app as-is;
      // posting an empty navigation intent or opening `/` can clear its selected
      // session when an installed PWA routes the launch into that same window.
      for (const candidate of orderedClients) {
        if (await focusWindowClient(candidate)) return;
      }
      await openTargetWindow();
      return;
    }

    const message: NotificationClickMessage = {
      type: 'openchamber:notification-click',
      ...(targetUrl ? { url: targetUrl } : {}),
      sessionId,
      ...(directory ? { directory } : {}),
    };

    for (const candidate of orderedClients) {
      if (typeof candidate.postMessage === 'function') {
        const acknowledgement = await postNotificationClickIntent(candidate, message);

        // The page persists an accepted target before acknowledging. Installed
        // PWAs can therefore use the launcher to become visible without losing
        // the target across its navigate-existing reload. Browser tabs focus in
        // place; older acknowledgements remain launcher-safe during upgrades.
        if (acknowledgement && acknowledgement.accepted !== false) {
          if (acknowledgement.installed !== false && await openTargetWindow()) return;
          if (await focusWindowClient(candidate)) return;
          continue;
        }
      }

      if (targetUrl) {
        let navigatedClient: WindowClient | null = null;
        try {
          navigatedClient = await candidate.navigate(targetUrl);
        } catch {
          // Uncontrolled legacy clients may reject navigation.
        }
        if (navigatedClient && await focusWindowClient(navigatedClient)) return;
        continue;
      }

      if (await focusWindowClient(candidate)) return;
    }

    await openTargetWindow();
  })());
});
