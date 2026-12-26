import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { parseDeepLink, parseServiceWorkerNotificationClick } from './deepLinks';
import { applyDeepLinkIntent } from './deepLinkNavigation';
import { parseRoute } from '@/lib/router';
import { useSessionUIStore } from '@/sync/session-ui-store';

const navigationSource = readFileSync(new URL('./deepLinkNavigation.ts', import.meta.url), 'utf8');
const sessionNavigationSource = readFileSync(new URL('../sync/session-navigation.ts', import.meta.url), 'utf8');

describe('Usage provider deep-links for Android home widgets', () => {
  test('opens a built-in quota provider', () => {
    expect(parseDeepLink('openchamber://settings/usage?provider=cursor')).toEqual({
      type: 'settings', section: 'usage', providerId: 'cursor',
    });
  });

  test('opens extension-supplied quota providers without the SDK guest', () => {
    expect(parseDeepLink('openchamber://settings/usage?provider=ext-antigravity-usage')).toEqual({
      type: 'settings', section: 'usage', providerId: 'ext-antigravity-usage',
    });
  });

  test('keeps the ordinary Usage destination without a provider', () => {
    expect(parseDeepLink('openchamber://settings/usage')).toEqual({
      type: 'settings', section: 'usage',
    });
  });

  test('ignores provider selection outside Usage and malformed provider ids', () => {
    expect(parseDeepLink('openchamber://settings/appearance?provider=cursor')).toEqual({
      type: 'settings', section: 'appearance',
    });
    expect(parseDeepLink('openchamber://settings/usage?provider=..%2Fsecrets')).toEqual({
      type: 'settings', section: 'usage',
    });
  });
});

describe('service worker notification deep links', () => {
  test('reports intent acceptance and installed display mode in the click acknowledgement', () => {
    expect(navigationSource).toContain("const accepted = intent?.type === 'session'");
    expect(navigationSource).toContain("installed: getPWADisplayMode() !== 'browser'");
    const persistIndex = navigationSource.indexOf('persistSessionNavigation(intent.sessionId, intent.directory);');
    const applyIndex = navigationSource.indexOf('applyDeepLinkIntent(intent);', persistIndex);
    const acknowledgementIndex = navigationSource.indexOf("type: 'openchamber:notification-click-ack'");
    expect(persistIndex).toBeGreaterThan(-1);
    expect(persistIndex).toBeLessThan(applyIndex);
    expect(applyIndex).toBeLessThan(acknowledgementIndex);
  });

  test('writes launcher navigation synchronously so an immediate reload can restore it', () => {
    expect(sessionNavigationSource).toContain('getSafeStorage().setItem(storageKey(runtimeKey), JSON.stringify(value))');
    expect(sessionNavigationSource).not.toContain('getDeferredSafeStorage');
  });

  test('prefers the explicit session ID', () => {
    expect(parseServiceWorkerNotificationClick({
      type: 'openchamber:notification-click',
      sessionId: 'ses_direct',
      directory: '/workspace',
      url: 'https://openchamber.example/?session=ses_url',
    }, 'https://openchamber.example/')).toEqual({
      type: 'session',
      sessionId: 'ses_direct',
      directory: '/workspace',
    });
  });

  test('accepts a same-origin session URL fallback', () => {
    expect(parseServiceWorkerNotificationClick({
      type: 'openchamber:notification-click',
      url: '/?session=ses_url&directory=%2Frepo',
    }, 'https://openchamber.example/settings')).toEqual({
      type: 'session',
      sessionId: 'ses_url',
      directory: '/repo',
    });
  });

  test('does not combine an explicit session with another URL session directory', () => {
    expect(parseServiceWorkerNotificationClick({
      type: 'openchamber:notification-click',
      sessionId: 'ses_direct',
      url: '/?session=ses_url&directory=%2Furl-workspace',
    }, 'https://openchamber.example/')).toEqual({
      type: 'session',
      sessionId: 'ses_direct',
      directory: undefined,
    });
  });

  test('rejects foreign and malformed notification messages', () => {
    expect(parseServiceWorkerNotificationClick({
      type: 'openchamber:notification-click',
      url: 'https://attacker.example/?session=ses_bad',
    }, 'https://openchamber.example/')).toBeNull();
    expect(parseServiceWorkerNotificationClick({ type: 'other', sessionId: 'ses_bad' }, 'https://openchamber.example/')).toBeNull();
  });
});

test('web route preserves a cold-start session directory hint', () => {
  expect(parseRoute(new URLSearchParams('session=ses_cold&directory=%2Fworkspace'))).toEqual({
    sessionId: 'ses_cold',
    sessionDirectory: '/workspace',
    extensionId: null,
    messageId: null,
    tab: null,
    settingsPath: null,
    diffFile: null,
    trackerItem: null,
    workflowRunId: null,
    workflowRunDirectory: null,
  });
});

test('applies a session with an explicit directory before global readiness', () => {
  const originalSetCurrentSession = useSessionUIStore.getState().setCurrentSession;
  const selected: Array<{ sessionId: string | null; directory: string | null | undefined }> = [];
  useSessionUIStore.setState({
    setCurrentSession: (sessionId, directory) => {
      selected.push({ sessionId, directory });
    },
  });

  try {
    applyDeepLinkIntent({
      type: 'session',
      sessionId: 'ses_cold',
      directory: '/workspace',
    }, { prepareSession: false });

    expect(selected).toEqual([{ sessionId: 'ses_cold', directory: '/workspace' }]);
  } finally {
    useSessionUIStore.setState({ setCurrentSession: originalSetCurrentSession });
  }
});

describe('New session deep-links', () => {
  test('a link cannot ask the new draft to record', () => {
    // Any app or web page can open a link; the app icon's Dictate action uses the native shortcut channel.
    expect(parseDeepLink('openchamber://new-session?dictate=1')).toEqual({
      type: 'new-session', directory: undefined, projectId: undefined, agent: undefined, model: undefined,
    });
  });
});

describe('Tracker item deep-links from pull request notifications', () => {
  test('reads the pull request and the project folder the sealed push carries', () => {
    expect(parseDeepLink('openchamber://tracker-item?url=https%3A%2F%2Fgithub.com%2Facme%2Fapp%2Fpull%2F7&dir=%2Fwork%2Fapp')).toEqual({
      type: 'tracker-item', url: 'https://github.com/acme/app/pull/7', directory: '/work/app',
    });
    expect(parseDeepLink('openchamber://tracker-item?url=https%3A%2F%2Fgithub.com%2Facme%2Fapp%2Fpull%2F7')).toEqual({
      type: 'tracker-item', url: 'https://github.com/acme/app/pull/7',
    });
  });

  test('needs an address', () => {
    expect(parseDeepLink('openchamber://tracker-item?dir=%2Fwork%2Fapp')).toBeNull();
  });
});

describe('Pages deep-link from a page push', () => {
  test('opens the pages tab', () => {
    expect(parseDeepLink('openchamber://pages')).toEqual({ type: 'pages' });
  });
});

describe('Account API deep-links', () => {
  test('takes an optional relay with the account API and ignores it when turning accounts off', () => {
    const apiUrl = 'https://api.example.openchamber.dev';
    const relayUrl = 'https://relay.example.openchamber.dev';
    const relayQuery = `relay=${encodeURIComponent(relayUrl)}`;
    expect(parseDeepLink(`openchamber://account-api?url=${encodeURIComponent(apiUrl)}&${relayQuery}`))
      .toEqual({ type: 'account-api', apiUrl, relayUrl });
    expect(parseDeepLink(`openchamber://account-api?url=${encodeURIComponent(apiUrl)}`))
      .toEqual({ type: 'account-api', apiUrl, relayUrl: null });
    expect(parseDeepLink(`openchamber://account-api?off&${relayQuery}`))
      .toEqual({ type: 'account-api', apiUrl: null, relayUrl: null });
    expect(parseDeepLink(`openchamber://account-api?${relayQuery}`)).toBeNull();
  });
});
