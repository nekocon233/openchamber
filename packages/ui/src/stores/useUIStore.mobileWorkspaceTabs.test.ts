import { beforeEach, describe, expect, test } from 'bun:test';

import { useUIStore } from './useUIStore';

describe('useUIStore mobile workspace tabs', () => {
  beforeEach(() => {
    useUIStore.setState({ mobileWorkspaceTabOrder: [], mobileWorkspaceHiddenTabs: [] });
  });

  test('hides and shows tabs, including Shared pages, but never the last one shown', () => {
    const { setMobileWorkspaceTabVisible } = useUIStore.getState();
    for (const tab of ['pages', 'changes', 'files', 'terminal'] as const) setMobileWorkspaceTabVisible(tab, false);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['pages', 'changes', 'files', 'terminal']);

    setMobileWorkspaceTabVisible('notes', false);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['pages', 'changes', 'files', 'terminal']);

    setMobileWorkspaceTabVisible('files', true);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['pages', 'changes', 'terminal']);
  });

  test('stores a full order of known tabs and keeps Shared pages place when sharing is unavailable', () => {
    const { setMobileWorkspaceTabOrder } = useUIStore.getState();
    setMobileWorkspaceTabOrder(['notes', 'unknown', 'notes', 'mcp', 'files']);
    expect(useUIStore.getState().mobileWorkspaceTabOrder).toEqual(['pages', 'changes', 'terminal', 'notes', 'files']);

    setMobileWorkspaceTabOrder(['changes', 'files', 'pages', 'terminal', 'notes']);
    expect(useUIStore.getState().mobileWorkspaceTabOrder).toEqual(['changes', 'files', 'pages', 'terminal', 'notes']);

    setMobileWorkspaceTabOrder(['terminal', 'changes', 'files', 'notes'], { pagesShown: false });
    expect(useUIStore.getState().mobileWorkspaceTabOrder).toEqual(['terminal', 'changes', 'files', 'pages', 'notes']);
  });

  test('can customize the fallback when Work Status was the only visible tab', () => {
    const hidden = ['pages', 'changes', 'files', 'terminal', 'notes', 'plugin:offline'];
    useUIStore.setState({ mobileWorkspaceTabOrder: ['status'], mobileWorkspaceHiddenTabs: hidden });
    const { setMobileWorkspaceTabVisible } = useUIStore.getState();
    setMobileWorkspaceTabVisible('files', true);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(hidden);
    setMobileWorkspaceTabVisible('files', false);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['plugin:offline', 'files']);
  });

  test('counts the extension tabs shown, and keeps a saved extension tab across a reorder without it', () => {
    const { setMobileWorkspaceTabVisible, setMobileWorkspaceTabOrder } = useUIStore.getState();
    for (const tab of ['pages', 'changes', 'files', 'terminal'] as const) setMobileWorkspaceTabVisible(tab, false, ['plugin:tasks']);
    setMobileWorkspaceTabVisible('notes', false, ['plugin:tasks']);
    expect(useUIStore.getState().mobileWorkspaceHiddenTabs).toEqual(['pages', 'changes', 'files', 'terminal', 'notes']);

    setMobileWorkspaceTabOrder(['pages', 'changes', 'plugin:tasks', 'files', 'terminal', 'notes']);
    // The extension keeps its place after Git when another server omits it.
    setMobileWorkspaceTabOrder(['pages', 'notes', 'changes', 'files', 'terminal']);
    expect(useUIStore.getState().mobileWorkspaceTabOrder).toEqual(['pages', 'notes', 'changes', 'plugin:tasks', 'files', 'terminal']);
  });
});
