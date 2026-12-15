import { describe, expect, test } from 'bun:test';
import { areSourceControlAccountsDisconnected, getSourceControlAuthKey } from '@/stores/useSourceControlAuthStore';

import {
  CONTEXT_SURFACES,
  getVisibleContextRailSurfaces,
  WALKTHROUGH_MIN_WIDTH,
} from './registry';

const baseOptions = {
  railOrder: [],
  isVSCode: false,
  screenWidth: 1200,
  tabs: [],
  sourceControlConnected: true,
  githubConnected: true,
  repositoryProvider: 'github',
  workflowsShown: false,
} as const;

describe('getVisibleContextRailSurfaces', () => {
  test('hides the walkthrough on VS Code and below the min width', () => {
    expect(getVisibleContextRailSurfaces({ ...baseOptions, isVSCode: true }).some((s) => s.id === 'walkthrough')).toBe(false);
    expect(
      getVisibleContextRailSurfaces({ ...baseOptions, screenWidth: WALKTHROUGH_MIN_WIDTH - 1 }).some((s) => s.id === 'walkthrough'),
    ).toBe(false);
    expect(
      getVisibleContextRailSurfaces({ ...baseOptions, screenWidth: WALKTHROUGH_MIN_WIDTH }).some((s) => s.id === 'walkthrough'),
    ).toBe(true);
  });

  test('offers no browser surface inside VS Code', () => {
    expect(getVisibleContextRailSurfaces(baseOptions).some((s) => s.id === 'browser')).toBe(true);
    // Nothing that makes the panel worth having works there, so offering it
    // would promise the panel people see on the desktop.
    expect(getVisibleContextRailSurfaces({ ...baseOptions, isVSCode: true }).some((s) => s.id === 'browser')).toBe(false);
  });

  test('hides content-driven surfaces until a matching tab exists', () => {
    const chat = CONTEXT_SURFACES.find((surface) => surface.id === 'chat');
    if (!chat) {
      throw new Error('chat surface missing from registry');
    }
    expect(chat.availability).toBe('has-content');
    expect(getVisibleContextRailSurfaces(baseOptions).some((s) => s.id === 'chat')).toBe(false);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, tabs: [{ mode: chat.mode }] }).some((s) => s.id === 'chat')).toBe(true);
  });

  test('shows the shared pages surface while the server holds received pages, with or without a tab', () => {
    const shown = (options: Partial<Parameters<typeof getVisibleContextRailSurfaces>[0]>) => getVisibleContextRailSurfaces({ ...baseOptions, ...options }).some((s) => s.id === 'pages');
    expect(shown({})).toBe(false);
    expect(shown({ receivedPagesShown: true })).toBe(true);
    expect(shown({ tabs: [{ mode: 'pages', targetPath: 'rp_1' }] })).toBe(true);
    // A user who hid it keeps it hidden.
    expect(shown({ receivedPagesShown: true, hiddenSurfaces: ['pages'] })).toBe(false);
  });

  test('shows the subagents surface while the session has subagents or a tab is open, never on VS Code', () => {
    const shown = (options: Partial<Parameters<typeof getVisibleContextRailSurfaces>[0]>) => getVisibleContextRailSurfaces({ ...baseOptions, ...options }).some((s) => s.id === 'subagents');
    expect(shown({})).toBe(false);
    expect(shown({ subagentsShown: true })).toBe(true);
    expect(shown({ subagentsShown: true, isVSCode: true })).toBe(false);
    expect(shown({ tabs: [{ mode: 'subagents' }] })).toBe(true);
    expect(shown({ subagentsShown: true, hiddenSurfaces: ['subagents'] })).toBe(false);
  });

  test('the browser surface can be opened from the rail with no tab yet', () => {
    const browser = CONTEXT_SURFACES.find((surface) => surface.id === 'browser');
    expect(browser?.availability).toBe('always');
    expect(getVisibleContextRailSurfaces(baseOptions).some((s) => s.id === 'browser')).toBe(true);
  });

  test('respects the persisted rail order', () => {
    const surfaces = getVisibleContextRailSurfaces({ ...baseOptions, railOrder: ['diff', 'git', 'context'] });
    expect(surfaces.slice(0, 2).map((surface) => surface.id)).toEqual(['diff', 'git']);
  });

  test('keeps built-in and extension buttons in their saved order', () => {
    const remoteDesktop = {
      id: 'plugin:openchamber-builtin-desktop',
      mode: 'plugin:openchamber-builtin-desktop',
      icon: 'window',
      label: 'Remote Desktop',
      labelKey: 'contextRail.surface.notes',
      descriptionKey: 'contextRail.surface.notes.description',
      availability: 'always',
    } as const;
    const surfaces = getVisibleContextRailSurfaces({
      ...baseOptions,
      extras: [remoteDesktop],
      railOrder: ['notes', remoteDesktop.id, 'git', 'editor', 'pr', 'terminal', 'context'],
    });
    expect(surfaces.map((surface) => surface.id)).toEqual([
      'notes', remoteDesktop.id, 'git', 'editor', 'pr', 'terminal', 'context', 'issues', 'ci', 'diff', 'walkthrough', 'browser',
    ]);
  });

  test('hides the Tracker until a repository host is connected or an item is open in it', () => {
    expect(getVisibleContextRailSurfaces({ ...baseOptions, sourceControlConnected: false }).some((s) => s.id === 'pr')).toBe(false);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, sourceControlConnected: true }).some((s) => s.id === 'pr')).toBe(true);
    const tabs: { mode: 'pr'; targetPath: string }[] = [{ mode: 'pr', targetPath: 'https://linear.app/acme/issue/ENG-7' }];
    expect(getVisibleContextRailSurfaces({ ...baseOptions, sourceControlConnected: false, tabs }).some((s) => s.id === 'pr')).toBe(true);
  });

  test('shows CI runs for connected GitHub across the selected project scope', () => {
    expect(getVisibleContextRailSurfaces(baseOptions).some((s) => s.id === 'ci')).toBe(true);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, githubConnected: false }).some((s) => s.id === 'ci')).toBe(false);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, repositoryProvider: 'gitlab' }).some((s) => s.id === 'ci')).toBe(false);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, repositoryProvider: 'gitlab', showAllWorkspaceProjects: true }).some((s) => s.id === 'ci')).toBe(true);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, isVSCode: true }).some((s) => s.id === 'ci')).toBe(false);
  });

  test('places Issues beside PRs for connected GitHub repositories', () => {
    const shown = (options: Partial<Parameters<typeof getVisibleContextRailSurfaces>[0]>) =>
      getVisibleContextRailSurfaces({ ...baseOptions, ...options }).map(surface => surface.id);
    expect(shown({}).slice(2, 5)).toEqual(['pr', 'issues', 'ci']);
    expect(shown({ githubConnected: false })).not.toContain('issues');
    expect(shown({ repositoryProvider: 'gitlab' })).not.toContain('issues');
    expect(shown({ repositoryProvider: 'gitlab', showAllWorkspaceProjects: true })).toContain('issues');
    expect(shown({ isVSCode: true })).not.toContain('issues');
  });

  test('requires complete, successful account checks before treating GitHub as disconnected', () => {
    const githubCom = { provider: 'github' as const, instance: 'github.com' };
    const enterprise = { provider: 'github' as const, instance: 'ghe.example.com' };
    const gitlab = { provider: 'gitlab' as const, instance: 'https://gitlab.com' };
    const unavailable = { status: null, isLoading: true, hasChecked: false };
    const disconnected = (identity: typeof githubCom | typeof enterprise | typeof gitlab) => ({
      status: { ...identity, status: 'disconnected' as const, connected: false as const },
      isLoading: false,
      hasChecked: true,
    });
    const inventory = {
      identities: [githubCom, enterprise, gitlab],
      identitiesLoaded: true,
      identitiesError: null,
      entries: {
        [getSourceControlAuthKey(githubCom)]: disconnected(githubCom),
        [getSourceControlAuthKey(gitlab)]: disconnected(gitlab),
        [getSourceControlAuthKey(enterprise)]: unavailable,
      },
    };
    expect(areSourceControlAccountsDisconnected(inventory)).toBe(false);
    const allDisconnected = {
      ...inventory,
      entries: {
        ...inventory.entries,
        [getSourceControlAuthKey(enterprise)]: disconnected(enterprise),
      },
    };
    expect(areSourceControlAccountsDisconnected(allDisconnected, 'github')).toBe(true);
    expect(areSourceControlAccountsDisconnected({ ...allDisconnected, identitiesLoaded: false }, 'github')).toBe(false);
    expect(areSourceControlAccountsDisconnected({ ...allDisconnected, identitiesError: 'offline' }, 'github')).toBe(false);
    for (const status of ['temporarily-unavailable', 'unreachable'] as const) {
      expect(areSourceControlAccountsDisconnected({
        ...inventory,
        entries: {
          ...inventory.entries,
          [getSourceControlAuthKey(enterprise)]: {
            ...disconnected(enterprise),
            status: { ...enterprise, status, connected: false },
          },
        },
      }, 'github')).toBe(false);
    }
  });

  test('offers Workflows only while the caller says so, and never in VS Code', () => {
    expect(getVisibleContextRailSurfaces(baseOptions).some((s) => s.id === 'workflows')).toBe(false);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, workflowsShown: true }).some((s) => s.id === 'workflows')).toBe(true);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, workflowsShown: true, isVSCode: true }).some((s) => s.id === 'workflows')).toBe(false);
  });

  test('appends installed guest panels except on VS Code', () => {
    const hello = {
      id: 'plugin:hello' as const,
      mode: 'plugin:hello' as const,
      icon: 'window' as const,
      label: 'Hello',
      labelKey: 'contextRail.surface.plugin' as const,
      descriptionKey: 'contextRail.surface.plugin.description' as const,
      availability: 'always' as const,
    };
    expect(getVisibleContextRailSurfaces({ ...baseOptions, extras: [hello] }).some((s) => s.id === 'plugin:hello')).toBe(true);
    expect(getVisibleContextRailSurfaces({ ...baseOptions, extras: [hello], isVSCode: true }).some((s) => s.id === 'plugin:hello')).toBe(false);
  });
});
