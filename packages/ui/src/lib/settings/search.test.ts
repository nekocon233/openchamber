import { describe, expect, test } from 'bun:test';
import type { I18nKey } from '@/lib/i18n/store';
import { buildSettingsSearchResults } from './search';
import { getSettingsPageMeta } from './metadata';

const t = (key: I18nKey): string => key;

const runtimeCtx = {
  isVSCode: false,
  isWeb: true,
  isDesktop: false,
  isMobile: false,
  isDesktopLocalOrigin: false,
  isMac: false,
  isWindows: false,
  isLinux: false,
  routingAvailable: false,
  enterpriseMode: false,
  jevBlockedByEnterprise: false,
};

describe('settings search', () => {
  test('finds the shared workspace project scope in General on desktop and mobile', () => {
    for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isMobile: true }, { ...runtimeCtx, isVSCode: true }]) {
      const results = buildSettingsSearchResults({ query: 'all projects', runtimeCtx: context, t, getPageTitle: (page) => page });
      expect(results.find((item) => item.id === 'layout.all-workspace-projects')?.page).toBe(context.isVSCode ? undefined : 'general');
    }
  });
  test('the file tree side preference is available only in classic layout', () => {
    for (const workspaceLayout of ['classic', 'editor'] as const) {
      const results = buildSettingsSearchResults({ query: 'file tree side', runtimeCtx: { ...runtimeCtx, workspaceLayout }, t, getPageTitle: (page) => page });
      expect(results.some((item) => item.id === 'appearance.file-tree-side')).toBe(workspaceLayout === 'classic');
    }
  });
  test('workspace layout is searchable on desktop web and Electron only', () => {
    for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isVSCode: true }, { ...runtimeCtx, isMobile: true }]) {
      const results = buildSettingsSearchResults({ query: 'workspace layout', runtimeCtx: context, t, getPageTitle: (page) => page });
      const result = results.find((item) => item.id === 'appearance.workspace-layout');
      expect(Boolean(result)).toBe(!context.isMobile && !context.isVSCode);
      if (result) expect(result.page).toBe('general');
    }
  });

  test('finds double-paste on every shared Settings surface', () => {
    for (const query of ['double paste', 'ctrl v', 'cmd v']) {
      for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isVSCode: true }, { ...runtimeCtx, isMobile: true }]) {
        const results = buildSettingsSearchResults({ query, runtimeCtx: context, t, getPageTitle: (page) => page });
        expect(results.find((result) => result.id === 'chat.large-text-paste')?.page).toBe('chat');
      }
    }
  });
  test('finds Antigravity settings on native-agent runtimes, never in VS Code', () => {
    for (const query of ['antigravity', 'agy']) {
      for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isMobile: true }, { ...runtimeCtx, isVSCode: true }]) {
        const results = buildSettingsSearchResults({
          query, runtimeCtx: context, t, getPageTitle: (page) => page,
        });
        expect(results.some((result) => result.id === 'providers.antigravity')).toBe(!context.isVSCode);
      }
    }
  });

  test('finds the Claude Code integration by name and package, never in VS Code', () => {
    for (const query of ['claude', '@openchamber/opencode-claude']) {
      for (const isVSCode of [false, true]) {
        const results = buildSettingsSearchResults({
          query,
          runtimeCtx: { ...runtimeCtx, isVSCode },
          t,
          getPageTitle: (page) => page,
        });

        expect(results.some((result) => result.id === 'integrations.third-party.opencode-claude')).toBe(!isVSCode);
      }
    }
  });

  test('Enter-to-send is searchable only outside mobile', () => {
    for (const isMobile of [false, true]) {
      const results = buildSettingsSearchResults({
        query: 'shift enter',
        runtimeCtx: { ...runtimeCtx, isMobile },
        t,
        getPageTitle: (page) => page,
      });

      expect(results.some((result) => result.id === 'chat.enter-to-send')).toBe(!isMobile);
    }
  });

  test('finds the scrollbar preference on every surface', () => {
    for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isVSCode: true }, { ...runtimeCtx, isMobile: true }]) {
      const results = buildSettingsSearchResults({
        query: 'scrollbar',
        runtimeCtx: context,
        t,
        getPageTitle: (page) => page,
      });
      // General's Panels section holds it; VS Code has no such section and keeps it on Appearance.
      const expected = context.isVSCode
        ? { id: 'appearance.scrollbars-vscode', page: 'appearance' }
        : { id: 'appearance.scrollbars', page: 'general' };
      expect(results.find((result) => result.id === expected.id)?.page).toBe(expected.page);
    }
  });

  test('finds third-party integrations by OpenChamber npm package names', () => {
    const results = buildSettingsSearchResults({
      query: '@openchamber/opencode-cursor',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'integrations.third-party.opencode-cursor-oauth')).toBe(true);
  });

  test('finds the provider logo wherever it can be uploaded', () => {
    for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isMobile: true }, { ...runtimeCtx, isVSCode: true }]) {
      const results = buildSettingsSearchResults({
        query: 'logo',
        runtimeCtx: context,
        t,
        getPageTitle: (page) => page,
      });
      expect(results.find((result) => result.id === 'providers.logo')?.page).toBe(context.isVSCode ? undefined : 'providers');
    }
  });

  test('finds Linear connect on the integrations page when the server serves Linear', () => {
    const results = buildSettingsSearchResults({
      query: 'linear',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'integrations.linear')).toBe(true);
    expect(results.some((result) => result.id === 'integrations.linear.add-workspace')).toBe(true);
    expect(results.some((result) => result.id === 'integrations.linear.mapping')).toBe(true);
  });

  test('finds the chat input history scope setting', () => {
    const results = buildSettingsSearchResults({
      query: 'input history scope',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'chat.input-history-scope')).toBe(true);
  });

  test('finds the chat input history limit setting by recall keywords', () => {
    const results = buildSettingsSearchResults({
      query: 'remember prompts',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'chat.input-history-limit')).toBe(true);
  });

  test('hides Linear connect in VS Code', () => {
    const results = buildSettingsSearchResults({
      query: 'linear',
      runtimeCtx: { ...runtimeCtx, isVSCode: true },
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'integrations.linear')).toBe(false);
    expect(results.some((result) => result.id === 'integrations.linear.add-workspace')).toBe(false);
    expect(results.some((result) => result.id === 'integrations.linear.mapping')).toBe(false);
  });

  const buildTunnelResults = (query: string) => buildSettingsSearchResults({
    query,
    runtimeCtx,
    visiblePageSlugs: ['tunnel'],
    t,
    getPageTitle: () => 'Tunnel',
  });

  test('finds the stable FRPC anchor by TCP mapping terms', () => {
    expect(buildTunnelResults('frps remote port').some((result) => result.id === 'tunnel.frpc')).toBe(true);
  });

  test('finds the same FRPC anchor by HTTP vhost terms', () => {
    expect(buildTunnelResults('caddy public hostname').some((result) => result.id === 'tunnel.frpc')).toBe(true);
  });

  for (const { name, context } of [
    { name: 'web', context: runtimeCtx },
    { name: 'desktop', context: { ...runtimeCtx, isWeb: false, isDesktop: true } },
    { name: 'hosted mobile', context: { ...runtimeCtx, isMobile: true } },
    { name: 'Capacitor mobile', context: { ...runtimeCtx, isWeb: false, isMobile: true } },
  ]) {
    test(`keeps tunnel navigation and overview available on ${name} with either enterprise mode`, () => {
      for (const enterpriseMode of [false, true]) {
        const currentContext = { ...context, enterpriseMode };
        const page = getSettingsPageMeta('tunnel');
        expect(page).toBeDefined();
        expect(page?.isAvailable?.(currentContext) ?? true).toBe(true);
        const results = buildSettingsSearchResults({
          query: 'tunnel', runtimeCtx: currentContext, visiblePageSlugs: ['tunnel'], t, getPageTitle: () => 'Tunnel',
        });
        expect(results.some((result) => result.id === 'tunnel.overview')).toBe(true);
        expect(results.some((result) => result.id === 'tunnel.start')).toBe(!enterpriseMode);
      }
    });
  }

  test('takes the tunnel page out of Settings in VS Code, which has no tunnel backend', () => {
    const vscodeContext = { ...runtimeCtx, isWeb: false, isVSCode: true };
    const page = getSettingsPageMeta('tunnel');
    expect(page?.isAvailable?.(vscodeContext) ?? true).toBe(false);
    const results = buildSettingsSearchResults({
      query: 'tunnel', runtimeCtx: vscodeContext, visiblePageSlugs: ['tunnel'], t, getPageTitle: () => 'Tunnel',
    });
    expect(results.some((result) => result.id === 'tunnel.overview')).toBe(false);
  });

  test('keeps repository controls out of Settings search and indexes account connection controls', () => {
    const results = buildSettingsSearchResults({
      query: 'source control account',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(results.some((result) => result.id === 'git.source-control-account')).toBe(false);
    expect(results.some((result) => result.id.includes('github.com#'))).toBe(false);

    const connectResults = buildSettingsSearchResults({
      query: 'connect account',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });
    expect(connectResults.some((result) => result.id === 'git.github-connect')).toBe(true);
    expect(connectResults.some((result) => result.id === 'git.gitlab-connect')).toBe(true);
  });

  test('keeps repository transport and provider controls out of VS Code Settings search', () => {
    const vscodeCtx = { ...runtimeCtx, isVSCode: true, isWeb: false };
    const transportResults = buildSettingsSearchResults({
      query: 'transport',
      runtimeCtx: vscodeCtx,
      t,
      getPageTitle: (page) => page,
    });
    const accountResults = buildSettingsSearchResults({
      query: 'account',
      runtimeCtx: vscodeCtx,
      t,
      getPageTitle: (page) => page,
    });

    expect(transportResults.some((result) => result.id === 'git.repository-transport')).toBe(false);
    expect(accountResults.some((result) => result.id === 'git.github-account')).toBe(false);
    expect(accountResults.some((result) => result.id === 'git.gitlab-account')).toBe(false);
  });

  test('finds guest extension panels on the integrations page', () => {
    const results = buildSettingsSearchResults({
      query: 'gitlab',
      runtimeCtx,
      t,
      getPageTitle: (page) => page,
    });
    expect(results.some((result) => result.id === 'integrations.guests')).toBe(true);
  });

  test('hides guest extension panels in VS Code', () => {
    const results = buildSettingsSearchResults({
      query: 'clickup',
      runtimeCtx: { ...runtimeCtx, isVSCode: true },
      t,
      getPageTitle: (page) => page,
    });
    expect(results.some((result) => result.id === 'integrations.guests')).toBe(false);
  });

  test('finds hide file operations under chat on every shared Settings surface', () => {
    for (const context of [runtimeCtx, { ...runtimeCtx, isDesktop: true }, { ...runtimeCtx, isMobile: true }, { ...runtimeCtx, isVSCode: true }]) {
      const results = buildSettingsSearchResults({ query: 'file operations', runtimeCtx: context, t, getPageTitle: (page) => page });
      expect(results.find((result) => result.id === 'chat.transcript-hide-file-operations')?.page).toBe('chat');
    }
  });
});
