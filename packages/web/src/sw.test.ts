import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

type NotificationClickHandler = (event: {
  notification: {
    close(): void;
    data?: unknown;
    tag?: string;
  };
  waitUntil(promise: Promise<unknown>): void;
}) => void;

type PushHandler = (event: {
  data?: { json(): unknown };
  waitUntil(promise: Promise<unknown>): void;
}) => void;

type ClientMock = {
  focused: boolean;
  visibilityState: 'hidden' | 'visible';
  frameType?: 'top-level' | 'nested';
  navigate: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  postMessage?: ReturnType<typeof vi.fn>;
};

const originalSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');

const createAcknowledgingPostMessage = (
  installed: boolean | undefined,
  accepted: boolean | undefined = true,
) => vi.fn((_message: unknown, transfer?: Transferable[]) => {
  const port = transfer?.[0] as MessagePort | undefined;
  port?.postMessage({
    type: 'openchamber:notification-click-ack',
    ...(accepted === undefined ? {} : { accepted }),
    ...(installed === undefined ? {} : { installed }),
  });
});

const installServiceWorker = async (
  clients: ClientMock[] = [],
  options: { openWindowResult?: ClientMock | null } = {},
) => {
  const listeners = new Map<string, unknown>();
  const openWindow = vi.fn(async () => options.openWindowResult ?? null);
  const matchAll = vi.fn(async () => clients);
  const showNotification = vi.fn<(_title: string, _options?: NotificationOptions) => Promise<void>>(async () => undefined);

  Object.defineProperty(globalThis, 'self', {
    configurable: true,
    value: {
      __WB_MANIFEST: [],
      location: { origin: 'https://openchamber.example' },
      registration: { showNotification },
      clients: {
        claim: vi.fn(async () => undefined),
        matchAll,
        openWindow,
      },
      skipWaiting: vi.fn(async () => undefined),
      addEventListener: (type: string, listener: unknown) => listeners.set(type, listener),
    },
  });

  vi.resetModules();
  await import('./sw');

  return {
    clickHandler: listeners.get('notificationclick') as NotificationClickHandler,
    matchAll,
    openWindow,
    pushHandler: listeners.get('push') as PushHandler,
    showNotification,
  };
};

const pushNotification = async (handler: PushHandler, payload: unknown) => {
  let pending: Promise<unknown> | undefined;
  handler({
    data: { json: () => payload },
    waitUntil: (promise) => {
      pending = promise;
    },
  });
  await pending;
};

const clickNotification = async (
  handler: NotificationClickHandler,
  notification: { data?: unknown; tag?: string },
) => {
  let pending: Promise<unknown> | undefined;
  const close = vi.fn();
  handler({
    notification: { ...notification, close },
    waitUntil: (promise) => {
      pending = promise;
    },
  });
  await pending;
  return { close };
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  if (originalSelf) {
    Object.defineProperty(globalThis, 'self', originalSelf);
  } else {
    Reflect.deleteProperty(globalThis, 'self');
  }
});

describe('service worker notification clicks', () => {
  it('focuses an existing window without reloading after the app accepts the intent', async () => {
    const client = {
      focused: true,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(false),
    };
    client.navigate.mockResolvedValue(client);
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, {
      data: {
        url: '/?session=ses_123&directory=%2Fworkspace',
        sessionId: 'ses_123',
        directory: '/workspace',
        type: 'ready',
      },
      tag: 'ready-ses_123',
    });

    expect(client.navigate).not.toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith(
      {
        type: 'openchamber:notification-click',
        url: 'https://openchamber.example/?session=ses_123&directory=%2Fworkspace',
        sessionId: 'ses_123',
        directory: '/workspace',
      },
      [expect.anything()],
    );
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('uses one focus operation after a browser client acknowledges the intent', async () => {
    const calls: string[] = [];
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => {
        calls.push('focus');
        return client;
      }),
      postMessage: vi.fn((_message: unknown, transfer?: Transferable[]) => {
        calls.push('postMessage');
        const port = transfer?.[0] as MessagePort | undefined;
        setTimeout(() => {
          calls.push('ack');
          port?.postMessage({ type: 'openchamber:notification-click-ack', accepted: true, installed: false });
        }, 0);
      }),
    };
    client.navigate.mockResolvedValue(client);
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { data: { sessionId: 'ses_windows' }, tag: 'ready-ses_windows' });

    expect(calls).toEqual(['postMessage', 'ack', 'focus']);
    expect(client.navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('retries another client when the acknowledged client closes before focus', async () => {
    const closingClient = {
      focused: true,
      visibilityState: 'visible' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => {
        throw new Error('client closed');
      }),
      postMessage: createAcknowledgingPostMessage(false),
    };
    const fallbackClient = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => fallbackClient),
      postMessage: createAcknowledgingPostMessage(false),
    };
    const { clickHandler, openWindow } = await installServiceWorker([closingClient, fallbackClient]);

    await clickNotification(clickHandler, {
      data: { sessionId: 'ses_retry', directory: '/workspace/retry' },
      tag: 'ready-ses_retry',
    });

    expect(closingClient.focus).toHaveBeenCalledTimes(1);
    expect(fallbackClient.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'ses_retry',
        directory: '/workspace/retry',
      }),
      [expect.anything()],
    );
    expect(fallbackClient.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens the unchanged target after every acknowledged client disappears', async () => {
    const createClosingClient = () => ({
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => null),
      postMessage: createAcknowledgingPostMessage(false),
    });
    const first = createClosingClient();
    const second = createClosingClient();
    const { clickHandler, openWindow } = await installServiceWorker([first, second]);

    await clickNotification(clickHandler, {
      data: { sessionId: 'ses_open_fallback', directory: '/workspace/original' },
      tag: 'ready-ses_open_fallback',
    });

    expect(first.focus).toHaveBeenCalledTimes(1);
    expect(second.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(
      'https://openchamber.example/?session=ses_open_fallback&directory=%2Fworkspace%2Foriginal',
    );
  });

  it('uses the app launcher after an installed PWA durably accepts the intent', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(true),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client], { openWindowResult: client });

    await clickNotification(clickHandler, {
      data: { sessionId: 'ses_windows_pwa', directory: '/workspace' },
      tag: 'ready-ses_windows_pwa',
    });

    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(
      'https://openchamber.example/?session=ses_windows_pwa&directory=%2Fworkspace',
    );
    expect(client.focus).not.toHaveBeenCalled();
    expect(client.navigate).not.toHaveBeenCalled();
  });

  it('focuses an installed PWA client when the launcher returns no window', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(true),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, {
      data: { sessionId: 'ses_launcher_null', directory: '/workspace' },
      tag: 'ready-ses_launcher_null',
    });

    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(client.navigate).not.toHaveBeenCalled();
  });

  it('uses the launcher-safe path for an old client acknowledgement without acceptance or display mode', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(undefined, undefined),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client], { openWindowResult: client });

    await clickNotification(clickHandler, { data: { sessionId: 'ses_legacy_ack' }, tag: 'ready-ses_legacy_ack' });

    expect(openWindow).toHaveBeenCalledWith('https://openchamber.example/?session=ses_legacy_ack');
    expect(client.focus).not.toHaveBeenCalled();
    expect(client.navigate).not.toHaveBeenCalled();
  });

  it('navigates and focuses an existing app client when it does not acknowledge', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: vi.fn(),
    };
    client.navigate.mockResolvedValue(client);
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { data: { sessionId: 'ses_no_ack' }, tag: 'ready-ses_no_ack' });

    expect(client.navigate).toHaveBeenCalledWith('https://openchamber.example/?session=ses_no_ack');
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('navigates an existing client when it rejects the delivered intent', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(false, false),
    };
    client.navigate.mockResolvedValue(client);
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { data: { sessionId: 'ses_rejected' }, tag: 'ready-ses_rejected' });

    expect(client.navigate).toHaveBeenCalledWith('https://openchamber.example/?session=ses_rejected');
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('focuses an installed PWA in place for a targetless notification', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(true),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { data: { url: '/' }, tag: 'openchamber-test' });

    expect(client.postMessage).not.toHaveBeenCalled();
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
    expect(client.navigate).not.toHaveBeenCalled();
  });

  it('recovers a session deep link from a legacy permission notification tag', async () => {
    const client = {
      focused: false,
      visibilityState: 'visible' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
    };
    client.navigate.mockResolvedValue(client);
    const { clickHandler } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { tag: 'permission-ses_456:req_1' });

    expect(client.navigate).toHaveBeenCalledWith('https://openchamber.example/?session=ses_456');
    expect(client.focus).toHaveBeenCalledTimes(1);
  });

  it('focuses the existing page without navigating when no deep link exists', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { tag: 'test-notification' });

    expect(client.navigate).not.toHaveBeenCalled();
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens one same-origin window when no existing client can be focused', async () => {
    const { clickHandler, openWindow } = await installServiceWorker();

    await clickNotification(clickHandler, { data: { sessionId: 'ses_789' }, tag: 'ready-ses_789' });

    expect(openWindow).toHaveBeenCalledWith('https://openchamber.example/?session=ses_789');
  });

  it('uses explicit session target fields when the payload URL conflicts', async () => {
    const { clickHandler, openWindow } = await installServiceWorker();

    await clickNotification(clickHandler, {
      data: {
        url: '/?session=ses_stale&directory=%2Fstale',
        sessionId: 'ses_current',
        directory: '/current',
      },
      tag: 'ready-ses_current',
    });

    expect(openWindow).toHaveBeenCalledWith(
      'https://openchamber.example/?session=ses_current&directory=%2Fcurrent',
    );
  });

  it('uses a safe session target when the payload URL is cross-origin', async () => {
    const { clickHandler, openWindow } = await installServiceWorker();

    await clickNotification(clickHandler, {
      data: {
        url: 'https://attacker.example/?session=ses_stale',
        sessionId: 'ses_safe',
        directory: '/workspace',
      },
      tag: 'ready-ses_safe',
    });

    expect(openWindow).toHaveBeenCalledWith(
      'https://openchamber.example/?session=ses_safe&directory=%2Fworkspace',
    );
  });

  it('opens the durable target once when intent delivery fails', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(async () => {
        throw new Error('navigation unsupported');
      }),
      focus: vi.fn(async () => client),
      postMessage: vi.fn(() => {
        throw new Error('client not ready');
      }),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, { data: { sessionId: 'ses_ios' }, tag: 'ready-ses_ios' });

    expect(client.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'openchamber:notification-click',
        sessionId: 'ses_ios',
      }),
      [expect.anything()],
    );
    expect(client.focus).not.toHaveBeenCalled();
    expect(client.navigate).toHaveBeenCalledWith('https://openchamber.example/?session=ses_ios');
    expect(openWindow).toHaveBeenCalledWith('https://openchamber.example/?session=ses_ios');
  });

  it('ignores nested frame clients and targets the top-level app window', async () => {
    const nested = {
      focused: true,
      visibilityState: 'visible' as const,
      frameType: 'nested' as const,
      navigate: vi.fn(),
      focus: vi.fn(),
      postMessage: createAcknowledgingPostMessage(false),
    };
    const topLevel = {
      focused: false,
      visibilityState: 'hidden' as const,
      frameType: 'top-level' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => topLevel),
      postMessage: createAcknowledgingPostMessage(false),
    };
    topLevel.navigate.mockResolvedValue(topLevel);
    const { clickHandler } = await installServiceWorker([nested, topLevel]);

    await clickNotification(clickHandler, { data: { sessionId: 'ses_top' }, tag: 'ready-ses_top' });

    expect(nested.postMessage).not.toHaveBeenCalled();
    expect(nested.navigate).not.toHaveBeenCalled();
    expect(topLevel.postMessage).toHaveBeenCalled();
    expect(topLevel.focus).toHaveBeenCalledTimes(1);
  });

  it('opens the durable target when navigation returns no client', async () => {
    const client = {
      focused: false,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(async () => null),
      focus: vi.fn(async () => client),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, {
      data: { sessionId: 'ses_null', directory: '/workspace' },
      tag: 'ready-ses_null',
    });

    expect(client.focus).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledWith('https://openchamber.example/?session=ses_null&directory=%2Fworkspace');
  });

  it('keeps a targetless notification targetless when opening the app', async () => {
    const { clickHandler, openWindow } = await installServiceWorker();

    await clickNotification(clickHandler, { tag: 'openchamber-test' });

    expect(openWindow).toHaveBeenCalledWith('https://openchamber.example/');
  });

  it('preserves the reply messageId query parameter in the session click target', async () => {
    const client = {
      focused: true,
      visibilityState: 'hidden' as const,
      navigate: vi.fn(),
      focus: vi.fn(async () => client),
      postMessage: createAcknowledgingPostMessage(false),
    };
    const { clickHandler, openWindow } = await installServiceWorker([client]);

    await clickNotification(clickHandler, {
      data: {
        url: '/?session=ses_123&message=msg_1',
        sessionId: 'ses_123',
        messageId: 'msg_1',
      },
      tag: 'ready-ses_123',
    });

    expect(client.postMessage).toHaveBeenCalledWith(
      {
        type: 'openchamber:notification-click',
        url: 'https://openchamber.example/?session=ses_123&message=msg_1',
        sessionId: 'ses_123',
      },
      [expect.anything()],
    );
    expect(client.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });
});

describe('service worker registration', () => {
  it('uses the Vite build mode instead of an inherited NODE_ENV', () => {
    const source = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8');

    expect(source).toContain("import.meta.env.MODE === 'production'");
    expect(source).not.toContain('import.meta.env.PROD');
  });
});

describe('service worker push delivery', () => {
  it('a later push re-alerts while retaining the same notification tag', async () => {
    const { pushHandler, showNotification } = await installServiceWorker();

    await pushNotification(pushHandler, { title: 'Ready', body: 'First turn', tag: 'ready-session' });
    await pushNotification(pushHandler, { title: 'Ready', body: 'Second turn', tag: 'ready-session' });

    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(showNotification).toHaveBeenLastCalledWith('Ready', expect.objectContaining({
      body: 'Second turn',
      tag: 'ready-session',
      renotify: true,
    }));
  });

  it.each([undefined, ''])('a push without a nonempty tag (%s) does not request renotify', async (tag) => {
    const { pushHandler, showNotification } = await installServiceWorker();

    await pushNotification(pushHandler, { title: 'Ready', tag });

    expect(showNotification).toHaveBeenCalledOnce();
    expect(showNotification.mock.calls[0]?.[1]).not.toHaveProperty('renotify', true);
  });

  it('shows push when a top-level window is visible but unfocused', async () => {
    const client = {
      focused: false,
      visibilityState: 'visible' as const,
      frameType: 'top-level' as const,
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    const { pushHandler, showNotification } = await installServiceWorker([client]);

    await pushNotification(pushHandler, { title: 'Ready', body: 'Done', tag: 'ready-ses_1' });

    expect(showNotification).toHaveBeenCalledWith('Ready', expect.objectContaining({
      body: 'Done',
      tag: 'ready-ses_1',
    }));
  });

  it('suppresses push for a focused top-level window even if visibility reports hidden', async () => {
    const client = {
      focused: true,
      visibilityState: 'hidden' as const,
      frameType: 'top-level' as const,
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    const { pushHandler, showNotification } = await installServiceWorker([client]);

    await pushNotification(pushHandler, { title: 'Ready' });

    expect(showNotification).not.toHaveBeenCalled();
  });

  it('does not let a focused nested frame suppress push', async () => {
    const nested = {
      focused: true,
      visibilityState: 'visible' as const,
      frameType: 'nested' as const,
      navigate: vi.fn(),
      focus: vi.fn(),
    };
    const { pushHandler, showNotification } = await installServiceWorker([nested]);

    await pushNotification(pushHandler, { title: 'Ready' });

    expect(showNotification).toHaveBeenCalledTimes(1);
  });
});

type PullRequestTestClient = {
  url?: string;
  focus: () => Promise<void>;
  navigate?: (url: string) => Promise<WindowClient | null>;
  postMessage?: (message: { type: string; url: string; expiresAt: number }, ports: MessagePort[]) => void;
};

async function setupPullRequestClick(clients: PullRequestTestClient[]) {
  let click: NotificationClickHandler = () => {};
  const openWindow = vi.fn();
  Object.defineProperty(globalThis, 'self', {
    configurable: true,
    value: {
      __WB_MANIFEST: [],
      location: { origin: 'https://app.example' },
      clients: { matchAll: async () => clients, openWindow },
      addEventListener: (name: string, handler: NotificationClickHandler) => {
        if (name === 'notificationclick') click = handler;
      },
    },
  });
  vi.resetModules();
  await import('./sw');
  return {
    openWindow,
    click: (data: { sessionId?: string; url?: string }) => {
      let completion: Promise<unknown> = Promise.resolve();
      click({
        notification: { close() {}, data },
        waitUntil: (work) => { completion = work; },
      });
      return completion;
    },
  };
}

const pull = { url: '/?item=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F1&itemDir=%2Fwork%2Fapp' };
const pullTarget = `https://app.example${pull.url}`;

describe('service worker pull request notification clicks', () => {
  it('a pull request click asks the page before it brings the window forward', async () => {
    const order: string[] = [];
    const app = await setupPullRequestClick([{
      focus: async () => { order.push('focus'); },
      navigate: vi.fn(),
      postMessage: (_message, ports) => { order.push('ask'); ports[0].postMessage(true); ports[0].close(); },
    }]);
    await app.click(pull);
    expect(order).toEqual(['ask', 'focus']);
    expect(app.openWindow).not.toHaveBeenCalled();
  });

  it('a pull request click is handled by the navigate even when the browser refuses the focus', async () => {
    vi.useFakeTimers();
    const navigate = vi.fn().mockResolvedValue({ focus: async () => { throw new Error('refused'); } });
    const app = await setupPullRequestClick([{ focus: async () => {}, navigate, postMessage() {} }]);
    const click = app.click(pull);
    await vi.advanceTimersByTimeAsync(3000);
    await click;
    expect(navigate).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(pullTarget);
    expect(app.openWindow).not.toHaveBeenCalled();
  });

  it('a refused browser window for a pull request the page handed back asks no other tab', async () => {
    const handBack = (_message: { type: string; url: string; expiresAt: number }, ports: MessagePort[]) => {
      ports[0].postMessage({ type: 'open-window', url: 'https://github.com/o/r/pull/1' });
      ports[0].close();
    };
    const secondAsk = vi.fn();
    const app = await setupPullRequestClick([
      { focus: async () => {}, navigate: vi.fn(), postMessage: handBack },
      { focus: async () => {}, navigate: vi.fn(), postMessage: secondAsk },
    ]);
    app.openWindow.mockRejectedValue(new Error('no user activation'));
    await app.click(pull);
    expect(app.openWindow).toHaveBeenCalledOnce();
    expect(app.openWindow).toHaveBeenCalledWith('https://github.com/o/r/pull/1');
    expect(secondAsk).not.toHaveBeenCalled();
  });

  it('a pull request click the page took stays handled when the browser refuses the focus', async () => {
    const navigate = vi.fn();
    const app = await setupPullRequestClick([{
      focus: async () => { throw new Error('refused'); },
      navigate,
      postMessage: (_message, ports) => { ports[0].postMessage(true); ports[0].close(); },
    }]);
    await app.click(pull);
    expect(navigate).not.toHaveBeenCalled();
    expect(app.openWindow).not.toHaveBeenCalled();
  });
});
