import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeAPIs } from '@openchamber/ui/lib/api/types';

type MockNotificationConstructor = {
  new (title: string, options?: NotificationOptions): Notification;
  permission: NotificationPermission;
  requestPermission: () => Promise<NotificationPermission>;
};

const originalNotification = globalThis.Notification;
const originalNavigator = globalThis.navigator;
const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

type CapturedNotification = {
  title: string;
  options?: NotificationOptions;
  instance: Notification & { close: () => void };
};

const installNotificationMock = (
  onCreate: (title: string, options?: NotificationOptions) => void,
  captured?: CapturedNotification[],
) => {
  const createdNotifications: Notification[] = [];
  const MockNotification = function Notification(
    this: Notification & { close: () => void },
    title: string,
    options?: NotificationOptions,
  ) {
    Object.assign(this, { close: vi.fn(), onclick: null });
    createdNotifications.push(this);
    onCreate(title, options);
    captured?.push({ title, options, instance: this });
    return this;
  } as unknown as MockNotificationConstructor;
  MockNotification.permission = 'granted';
  MockNotification.requestPermission = vi.fn(async () => 'granted' as NotificationPermission);

  Object.defineProperty(globalThis, 'Notification', {
    configurable: true,
    value: MockNotification,
  });
  return { getLastNotification: () => createdNotifications.at(-1) ?? null };
};

const installWindowMock = (overrides?: {
  pathname?: string;
  search?: string;
  focus?: () => void;
  assign?: (url: string) => void;
}) => {
  const storage = new Map<string, string>();
  const focus = overrides?.focus ?? vi.fn();
  const assign = overrides?.assign ?? vi.fn();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      focus,
      location: {
        href: 'https://openchamber.example/',
        origin: 'https://openchamber.example',
        protocol: 'https:',
        pathname: overrides?.pathname ?? '/',
        search: overrides?.search ?? '',
        assign,
      },
    },
  });
  return { assign, focus };
};

const createPushSubscription = (): PushSubscription => ({
  endpoint: 'https://push.example/subscription',
  expirationTime: null,
  options: { applicationServerKey: null, userVisibleOnly: true },
  getKey: vi.fn(() => null),
  unsubscribe: vi.fn(async () => true),
  toJSON: () => ({
    endpoint: 'https://push.example/subscription',
    keys: { p256dh: 'p256dh', auth: 'auth' },
  }),
} as unknown as PushSubscription);

const installFocusedDocument = () => {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      hasFocus: () => true,
    },
  });
};

const installEmptyNavigator = () => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {},
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  Object.defineProperty(globalThis, 'Notification', { configurable: true, value: originalNotification });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
});

describe('web notifications API', () => {
  it('switches from another session without reloading when the app router is mounted', async () => {
    const assign = vi.fn();
    const focus = vi.fn();
    installWindowMock({ search: '?session=ses_other', focus, assign });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);
    const { listenForNotificationNavigation } = await import('@openchamber/ui/lib/router/notificationNavigation');
    const accept = vi.fn(() => true);
    const cleanup = listenForNotificationNavigation(accept);
    try {
      const { createWebNotificationsAPI } = await import('./notifications');
      await createWebNotificationsAPI().notifyAgentCompletion({ title: 'Ready', sessionId: 'ses_target' });
      const instance = captured[0].instance;
      instance.onclick?.call(instance, new Event('click'));
      expect(assign).not.toHaveBeenCalled();
      expect(accept).toHaveBeenCalledWith(new URL('https://openchamber.example/?session=ses_target'));
      expect(focus).toHaveBeenCalledOnce();
      expect(instance.close).toHaveBeenCalledOnce();
    } finally {
      cleanup();
    }
  });

  it('opens the pull request a notification names in the running app', async () => {
    const assign = vi.fn();
    installWindowMock({ search: '?session=ses_other', focus: vi.fn(), assign });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);
    const { listenForNotificationNavigation } = await import('@openchamber/ui/lib/router/notificationNavigation');
    const accept = vi.fn((_url: URL) => true);
    const cleanup = listenForNotificationNavigation(accept);
    try {
      const { createWebNotificationsAPI } = await import('./notifications');
      await createWebNotificationsAPI().notifyAgentCompletion({
        title: 'Merged', kind: 'pull-request', itemUrl: 'https://github.com/acme/app/pull/7', directory: '/work/app',
      });
      const instance = captured[0].instance;
      instance.onclick?.call(instance, new Event('click'));
      expect(assign).not.toHaveBeenCalled();
      const target = accept.mock.calls[0]?.[0];
      if (!target) throw new Error('the click did not navigate');
      expect(target.searchParams.get('item')).toBe('https://github.com/acme/app/pull/7');
      expect(target.searchParams.get('itemDir')).toBe('/work/app');
    } finally {
      cleanup();
    }
  });

  it('opens the Workflows panel on a run without a session when its question notification is clicked', async () => {
    installWindowMock({ search: '', focus: vi.fn(), assign: vi.fn() });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);
    const { listenForNotificationNavigation } = await import('@openchamber/ui/lib/router/notificationNavigation');
    const accept = vi.fn((_url: URL) => true);
    const cleanup = listenForNotificationNavigation(accept);
    try {
      const { createWebNotificationsAPI } = await import('./notifications');
      await createWebNotificationsAPI().notifyAgentCompletion({ title: 'Input needed', kind: 'question', workflowRunId: 'wf_run1', directory: '/work/app' });
      const instance = captured[0].instance;
      instance.onclick?.call(instance, new Event('click'));
      const target = accept.mock.calls[0]?.[0];
      if (!target) throw new Error('the click did not navigate');
      expect(target.searchParams.get('workflowRun')).toBe('wf_run1');
      expect(target.searchParams.get('workflowDir')).toBe('/work/app');
    } finally {
      cleanup();
    }
  });

  it('opens the extension route when a valid extension notification is clicked and ignores invalid ids', async () => {
    const assign = vi.fn();
    installWindowMock({ search: '', focus: vi.fn(), assign });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);
    const { listenForNotificationNavigation } = await import('@openchamber/ui/lib/router/notificationNavigation');
    const accept = vi.fn((_url: URL) => true);
    const cleanup = listenForNotificationNavigation(accept);
    try {
      const { createWebNotificationsAPI } = await import('./notifications');
      const api = createWebNotificationsAPI();
      await api.notifyAgentCompletion({ title: 'Codex Forecast: Reset soon', kind: 'plugin', guestId: 'codex-forecast' });
      const valid = captured[0].instance;
      valid.onclick?.call(valid, new Event('click'));
      expect(assign).not.toHaveBeenCalled();
      expect(accept).toHaveBeenCalledWith(new URL('https://openchamber.example/?extension=codex-forecast'));

      await api.notifyAgentCompletion({ title: 'Bad id', kind: 'plugin', guestId: 'NotKebab', tag: 'bad-id-tag' });
      const invalid = captured[1].instance;
      invalid.onclick?.call(invalid, new Event('click'));
      expect(accept).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it('deduplicates repeated foreground notifications by tag', async () => {
    installWindowMock();
    const created: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => created.push({ title, options }));

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-session',
      kind: 'ready',
      sessionId: 'session',
      directory: '/workspace',
    })).resolves.toBe(true);
    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-session',
      kind: 'ready',
      sessionId: 'session',
      directory: '/workspace',
    })).resolves.toBe(true);

    expect(created).toHaveLength(1);
    expect(created[0]?.title).toBe('Ready');
  });

  it('shows one alert across windows that have not seen shared storage writes yet', async () => {
    installWindowMock();
    installFocusedDocument();
    installNotificationMock(() => undefined);
    Object.defineProperty(window, 'localStorage', { value: { getItem: () => null, setItem: vi.fn() } });
    const held = new Set<string>();
    const locks = {
      async request<T>(name: string, options: LockOptions, run: LockGrantedCallback<T>) {
        if (held.has(name) && options.ifAvailable) return run(null);
        held.add(name);
        try {
          return await run({ name, mode: 'exclusive' });
        } finally {
          held.delete(name);
        }
      },
    };
    const shown: string[] = [];
    const registration = {
      active: {},
      showNotification: async (title: string) => { shown.push(title); },
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { locks, serviceWorker: { getRegistration: async () => registration } },
    });
    const windows = [];
    for (let index = 0; index < 3; index += 1) {
      vi.resetModules();
      windows.push((await import('./notifications')).createWebNotificationsAPI());
    }

    await Promise.all([
      ...windows.map((api) => api.notifyAgentCompletion({ title: 'First', tag: 'ready-one' })),
      windows[0].notifyAgentCompletion({ title: 'Second', tag: 'ready-two' }),
    ]);
    expect(shown.sort()).toEqual(['First', 'Second']);
  });

  it('focuses and navigates when the main-thread notification fallback is clicked', async () => {
    const { assign, focus } = installWindowMock();
    const { getLastNotification } = installNotificationMock(() => undefined);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

    const { createWebNotificationsAPI } = await import('./notifications');
    await expect(createWebNotificationsAPI().notifyAgentCompletion({
      title: 'Ready',
      tag: 'ready-actionable-fallback',
      kind: 'ready',
      sessionId: 'session-actionable',
      directory: '/workspace',
    })).resolves.toBe(true);

    const notification = getLastNotification();
    expect(notification?.onclick).toBeTypeOf('function');
    notification?.onclick?.call(notification, new Event('click'));

    expect(notification?.close).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/?session=session-actionable&directory=%2Fworkspace');
  });

  it.each(['service-worker', 'constructor'])('re-alerts for later turns without duplicating delivery through the %s', async (delivery) => {
    installWindowMock();
    installFocusedDocument();
    installEmptyNavigator();
    const shown: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => shown.push({ title, options }));
    if (delivery === 'service-worker') {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          serviceWorker: {
            getRegistration: async () => ({
              active: {},
              showNotification: async (title: string, options?: NotificationOptions) => {
                shown.push({ title, options });
              },
            }),
          },
        },
      });
    }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();
    const payload = { title: 'Ready', body: 'First turn', tag: 'ready-session', sessionId: 'session' };

    await expect(api.notifyAgentCompletion(payload)).resolves.toBe(true);
    await expect(api.notifyAgentCompletion(payload)).resolves.toBe(true);
    expect(shown).toHaveLength(1);

    clock.mockReturnValue(16_000);
    await expect(api.notifyAgentCompletion({ ...payload, body: 'Second turn' })).resolves.toBe(true);

    expect(shown).toHaveLength(2);
    for (const notification of shown) {
      expect(notification.options).toMatchObject({
        tag: 'ready-session',
        renotify: true,
        data: { url: '/?session=session', sessionId: 'session' },
      });
    }
    expect(shown[1]?.options?.body).toBe('Second turn');
  });

  it('keeps local delivery eligible when a hidden page has only an unconfirmed local subscription', async () => {
    installWindowMock();
    const created: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => created.push({ title, options }));
    const showNotification = vi.fn(async () => undefined);
    const visibilityState: DocumentVisibilityState = 'hidden';
    const focused = false;

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get visibilityState() {
          return visibilityState;
        },
        hasFocus: () => focused,
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
            pushManager: {
              getSubscription: vi.fn(async () => ({ endpoint: 'https://push.example/subscription' })),
            },
          })),
        },
      },
    });

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-session',
      kind: 'ready',
      sessionId: 'session',
      directory: '/workspace',
    })).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith('Ready', expect.objectContaining({
      body: 'Done',
      tag: 'ready-session',
      data: {
        url: '/?session=session&directory=%2Fworkspace',
        sessionId: 'session',
        directory: '/workspace',
        type: 'ready',
      },
    }));
    expect(created).toHaveLength(0);
  });

  it('defers hidden-page local delivery only after the active runtime confirms registration', async () => {
    installWindowMock();
    const created: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => created.push({ title, options }));
    const showNotification = vi.fn(async () => undefined);
    const subscription = createPushSubscription();

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        visibilityState: 'hidden',
        hasFocus: () => false,
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
            pushManager: { getSubscription: vi.fn(async () => subscription) },
          })),
        },
      },
    });

    const { registerRuntimeAPIs } = await import('@openchamber/ui/contexts/runtimeAPIRegistry');
    registerRuntimeAPIs({
      runtime: { platform: 'web', isDesktop: false, isVSCode: false },
      push: { subscribe: vi.fn(async () => ({ ok: true })) },
    } as unknown as RuntimeAPIs);
    const { registerBrowserPushSubscriptionWithActiveRuntime } = await import('@openchamber/ui/lib/browserPushRegistration');
    await expect(registerBrowserPushSubscriptionWithActiveRuntime(subscription)).resolves.toBe(true);

    const { createWebNotificationsAPI } = await import('./notifications');
    await expect(createWebNotificationsAPI().notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-confirmed-session',
      sessionId: 'session',
    })).resolves.toBe(true);

    expect(showNotification).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('falls back to local delivery when active-runtime registration fails', async () => {
    installWindowMock();
    installNotificationMock(() => undefined);
    const showNotification = vi.fn(async () => undefined);
    const subscription = createPushSubscription();

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { visibilityState: 'hidden', hasFocus: () => false },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
            pushManager: { getSubscription: vi.fn(async () => subscription) },
          })),
        },
      },
    });

    const { registerRuntimeAPIs } = await import('@openchamber/ui/contexts/runtimeAPIRegistry');
    registerRuntimeAPIs({
      runtime: { platform: 'web', isDesktop: false, isVSCode: false },
      push: { subscribe: vi.fn(async () => null) },
    } as unknown as RuntimeAPIs);
    const { registerBrowserPushSubscriptionWithActiveRuntime } = await import('@openchamber/ui/lib/browserPushRegistration');
    await expect(registerBrowserPushSubscriptionWithActiveRuntime(subscription)).resolves.toBe(false);

    const { createWebNotificationsAPI } = await import('./notifications');
    await expect(createWebNotificationsAPI().notifyAgentCompletion({
      title: 'Failed registration fallback',
      tag: 'ready-failed-registration',
    })).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('preserves hidden-only policy for a focused client with stale hidden visibility', async () => {
    installWindowMock();
    installNotificationMock(() => undefined);
    const showNotification = vi.fn(async () => undefined);
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { visibilityState: 'hidden', hasFocus: () => true },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({ active: {}, showNotification })),
        },
      },
    });

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();
    await expect(api.notifyAgentCompletion({
      title: 'Hidden only',
      tag: 'hidden-only-focused',
      requireHidden: true,
    })).resolves.toBe(true);
    expect(showNotification).not.toHaveBeenCalled();

    await expect(api.notifyAgentCompletion({
      title: 'Always',
      tag: 'always-focused',
      requireHidden: false,
    })).resolves.toBe(true);
    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('leaves Electron notification runtime identity to the main process', async () => {
    installWindowMock();
    const invokeCalls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      invokeCalls.push({ command, args });
      return null;
    });
    Object.assign(globalThis.window, {
      __OPENCHAMBER_API_BASE_URL__: 'http://127.0.0.1:3000',
      __OPENCHAMBER_LOCAL_ORIGIN__: 'http://127.0.0.1:3000',
      __OPENCHAMBER_DESKTOP__: { invoke },
    });

    const { createWebNotificationsAPI } = await import('./notifications');
    await expect(createWebNotificationsAPI().notifyAgentCompletion({
      title: 'Ready',
      sessionId: 'session-local',
      directory: '/local/repo',
    })).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith('desktop_notify', {
      payload: expect.objectContaining({
        sessionId: 'session-local',
        directory: '/local/repo',
      }),
    });
    const sentPayload = invokeCalls[0]?.args?.payload as Record<string, unknown> | undefined;
    expect(sentPayload).not.toHaveProperty('runtimeKey');
  });

  it('includes the session target in service-worker notification data', async () => {
    installWindowMock();
    installFocusedDocument();
    const showNotification = vi.fn(async () => undefined);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
          })),
        },
      },
    });
    const created: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => created.push({ title, options }));

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-ses_123',
      sessionId: 'ses_123',
    })).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith('Ready', expect.objectContaining({
      body: 'Done',
      tag: 'ready-ses_123',
      data: { url: '/?session=ses_123', sessionId: 'ses_123' },
    }));
    expect(created).toHaveLength(0);
  });

  it('opens the reply a notification is about, not just its session', async () => {
    installWindowMock();
    installFocusedDocument();
    const showNotification = vi.fn(async () => undefined);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
          })),
        },
      },
    });
    installNotificationMock(() => undefined);

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-ses_123',
      sessionId: 'ses_123',
      messageId: 'msg_1',
    })).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledWith('Ready', expect.objectContaining({
      data: { url: '/?session=ses_123&message=msg_1', sessionId: 'ses_123' },
    }));
  });

  it('routes a foreground notification click to the notified session', async () => {
    const assign = vi.fn();
    const focus = vi.fn();
    installWindowMock({ pathname: '/', search: '', focus, assign });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-ses_123',
      sessionId: 'ses_123',
    })).resolves.toBe(true);

    expect(captured).toHaveLength(1);
    expect(captured[0]?.options).toMatchObject({
      data: { url: '/?session=ses_123', sessionId: 'ses_123' },
    });

    const instance = captured[0]?.instance;
    expect(typeof instance?.onclick).toBe('function');
    instance?.onclick?.call(instance, new Event('click'));

    expect(focus).toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith('/?session=ses_123');
    expect(instance?.close).toHaveBeenCalled();
  });

  it('only focuses when the notified session is already open', async () => {
    const assign = vi.fn();
    const focus = vi.fn();
    installWindowMock({ pathname: '/', search: '?session=ses_123', focus, assign });
    installFocusedDocument();
    installEmptyNavigator();
    const captured: CapturedNotification[] = [];
    installNotificationMock(() => undefined, captured);

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-ses_123',
      sessionId: 'ses_123',
    })).resolves.toBe(true);

    const instance = captured[0]?.instance;
    instance?.onclick?.call(instance, new Event('click'));

    expect(focus).toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('omits notification data when there is no session', async () => {
    installWindowMock();
    installFocusedDocument();
    const shown: Array<{ title: string; options?: NotificationOptions }> = [];
    const showNotification = vi.fn(async (title: string, options?: NotificationOptions) => {
      shown.push({ title, options });
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        serviceWorker: {
          getRegistration: vi.fn(async () => ({
            active: {},
            showNotification,
          })),
        },
      },
    });
    const created: Array<{ title: string; options?: NotificationOptions }> = [];
    installNotificationMock((title, options) => created.push({ title, options }));

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({ title: 'Note', body: 'Hello' })).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.options).not.toHaveProperty('renotify', true);
    // SAFETY: NotificationOptions.data carries our own { url, sessionId } target;
    // read the key only to assert it is omitted when there is no session.
    expect((shown[0]?.options as { data?: unknown } | undefined)?.data).toBeUndefined();
  });

  it('forwards the owning runtime key through the desktop bridge', async () => {
    installWindowMock();
    installFocusedDocument();
    installEmptyNavigator();
    const invoke = vi.fn(async () => null);
    // SAFETY: `installWindowMock` installed `globalThis.window` for this test,
    // so the asserted shape describes this own mock; the bridge reads only its
    // `invoke`.
    (globalThis.window as { __OPENCHAMBER_DESKTOP__?: unknown }).__OPENCHAMBER_DESKTOP__ = { invoke };

    const { createWebNotificationsAPI } = await import('./notifications');
    const api = createWebNotificationsAPI();

    await expect(api.notifyAgentCompletion({
      title: 'Ready',
      body: 'Done',
      tag: 'ready-ses_123',
      sessionId: 'ses_123',
      messageId: 'msg_1',
      runtimeKey: 'host:abc123',
    })).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('desktop_notify', {
      payload: expect.objectContaining({ sessionId: 'ses_123', messageId: 'msg_1', runtimeKey: 'host:abc123' }),
    });
  });
});
