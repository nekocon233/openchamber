import { describe, expect, test } from 'bun:test';

import {
  defaultMobileWorkspaceTab,
  leadingMobileWorkspaceAnchor,
  orderMobileWorkspaceTabs,
  shownMobileWorkspaceTabs,
  storedMobileWorkspaceTabOrder,
  stripMobileWorkspaceTabs,
  withLeadTab,
  withWorkflowsTab,
} from './mobileWorkspaceTabs';

describe('mobile workspace tabs', () => {
  test('hosted mobile omits Work Status and Preview even when they lead a saved order', () => {
    const saved = ['status', 'preview', 'files', 'changes', 'terminal', 'notes'];
    expect(orderMobileWorkspaceTabs(saved)).toEqual(['pages', 'files', 'changes', 'terminal', 'notes']);
    expect(stripMobileWorkspaceTabs(saved, [], 'status')).toEqual(['pages', 'files', 'changes', 'terminal', 'notes']);
  });

  test('a saved order keeps its tabs and places tabs it does not name where they go by default', () => {
    expect(orderMobileWorkspaceTabs(['terminal', 'gone', 'changes', 'terminal'])).toEqual(['pages', 'files', 'terminal', 'changes', 'notes']);
    expect(orderMobileWorkspaceTabs([])).toEqual(['pages', 'changes', 'files', 'terminal', 'notes']);
    expect(orderMobileWorkspaceTabs(['changes', 'files', 'terminal', 'notes', 'pages'])).toEqual(['changes', 'files', 'terminal', 'notes', 'pages']);
  });

  test('a legacy MCP tab drops out of the saved order', () => {
    expect(orderMobileWorkspaceTabs(['mcp', 'files', 'changes', 'terminal', 'notes'])).toEqual(['pages', 'files', 'changes', 'terminal', 'notes']);
  });

  test('hidden tabs leave the strip, but never all of them', () => {
    expect(shownMobileWorkspaceTabs(['files'], ['changes', 'mcp'])).toEqual(['pages', 'files', 'terminal', 'notes']);
    expect(shownMobileWorkspaceTabs([], ['pages'])).toEqual(['changes', 'files', 'terminal', 'notes']);
    expect(shownMobileWorkspaceTabs([], ['pages', 'changes', 'files', 'terminal', 'notes'])).toEqual(['pages', 'changes', 'files', 'terminal', 'notes']);
  });

  test('a hidden tab something opened stays in the strip, in its place, while it is open', () => {
    expect(stripMobileWorkspaceTabs([], ['files', 'terminal'], 'files')).toEqual(['pages', 'changes', 'files', 'notes']);
    expect(stripMobileWorkspaceTabs([], ['files', 'terminal'], 'notes')).toEqual(['pages', 'changes', 'notes']);
    expect(stripMobileWorkspaceTabs(['changes', 'files', 'pages', 'terminal', 'notes'], ['pages'], 'pages'))
      .toEqual(['changes', 'files', 'pages', 'terminal', 'notes']);
    expect(stripMobileWorkspaceTabs(['changes', 'files', 'pages', 'terminal', 'notes'], ['pages'], 'changes'))
      .toEqual(['changes', 'files', 'terminal', 'notes']);
  });

  test('defaultMobileWorkspaceTab prefers the first non-pages tab unless Shared pages is the only one shown', () => {
    expect(defaultMobileWorkspaceTab(['pages', 'changes', 'files'])).toBe('changes');
    expect(defaultMobileWorkspaceTab(['pages', 'files', 'changes'])).toBe('files');
    expect(defaultMobileWorkspaceTab(['pages'])).toBe('pages');
  });

  test('omits Shared pages when sharing is unavailable and preserves its saved place across reorders', () => {
    const saved = ['changes', 'files', 'pages', 'terminal', 'notes'];
    expect(orderMobileWorkspaceTabs(saved, [], { pagesShown: false })).toEqual(['changes', 'files', 'terminal', 'notes']);
    expect(shownMobileWorkspaceTabs(saved, ['changes', 'files', 'terminal', 'notes'], [], { pagesShown: false }))
      .toEqual(['changes', 'files', 'terminal', 'notes']);
    expect(storedMobileWorkspaceTabOrder(['files', 'changes', 'terminal', 'notes'], saved, { pagesShown: false }))
      .toEqual(['files', 'pages', 'changes', 'terminal', 'notes']);
  });

  test('a new extension tab goes last; a saved one keeps its place; one not available now is left out', () => {
    expect(orderMobileWorkspaceTabs([], ['plugin:tasks'])).toEqual(['pages', 'changes', 'files', 'terminal', 'notes', 'plugin:tasks']);
    const saved = ['plugin:tasks', 'status', 'changes', 'plugin:gone', 'files', 'terminal', 'notes'];
    expect(orderMobileWorkspaceTabs(saved, ['plugin:tasks', 'plugin:config'])).toEqual(['plugin:tasks', 'pages', 'changes', 'files', 'terminal', 'notes', 'plugin:config']);
    expect(orderMobileWorkspaceTabs(saved)).toEqual(['pages', 'changes', 'files', 'terminal', 'notes']);
    expect(shownMobileWorkspaceTabs(saved, ['plugin:tasks'], ['plugin:tasks'])).toEqual(['pages', 'changes', 'files', 'terminal', 'notes']);
  });

  test('a stored order keeps the saved place of an extension that is not available now', () => {
    const previous = ['changes', 'plugin:gone', 'files', 'terminal', 'notes', 'plugin:tasks'];
    expect(storedMobileWorkspaceTabOrder(['plugin:tasks', 'changes', 'files', 'terminal', 'notes'], previous))
      .toEqual(['plugin:tasks', 'pages', 'changes', 'plugin:gone', 'files', 'terminal', 'notes']);
    // Unavailable tabs that led the saved order stay first, in their saved order.
    expect(storedMobileWorkspaceTabOrder(['notes', 'status', 'changes', 'files', 'terminal'], ['plugin:a', 'plugin:b', 'status', 'changes', 'files', 'terminal', 'notes']))
      .toEqual(['plugin:a', 'plugin:b', 'pages', 'notes', 'changes', 'files', 'terminal']);
    expect(storedMobileWorkspaceTabOrder(['notes', 'unknown', 'files'], [])).toEqual(['pages', 'changes', 'terminal', 'notes', 'files']);
  });
});

describe('the workflows and lead tabs', () => {
  test('sit after Status and leading Shared pages, and stay at the front when Shared pages is moved later', () => {
    expect(withWorkflowsTab(['changes', 'status', 'files'])).toEqual(['changes', 'status', 'workflows', 'files']);
    expect(withWorkflowsTab(['status', 'pages', 'changes'])).toEqual(['status', 'pages', 'workflows', 'changes']);
    expect(withWorkflowsTab(['pages', 'changes', 'files'])).toEqual(['pages', 'workflows', 'changes', 'files']);
    expect(withWorkflowsTab(['changes', 'files', 'pages'])).toEqual(['workflows', 'changes', 'files', 'pages']);
    expect(withWorkflowsTab(['status', 'changes', 'files', 'pages'])).toEqual(['status', 'workflows', 'changes', 'files', 'pages']);
    expect(withWorkflowsTab(['changes', 'files'])).toEqual(['workflows', 'changes', 'files']);
    expect(withWorkflowsTab(['workflows', 'status'])).toEqual(['status', 'workflows']);
    expect(withLeadTab(['changes', 'files', 'pages'])).toEqual(['lead', 'changes', 'files', 'pages']);
    expect(withLeadTab(['status', 'pages', 'workflows', 'changes'])).toEqual(['status', 'pages', 'workflows', 'lead', 'changes']);
    expect(leadingMobileWorkspaceAnchor(['changes', 'files', 'pages'])).toBe(-1);
    expect(leadingMobileWorkspaceAnchor(['status', 'pages', 'changes'])).toBe(1);
  });

  test('places missing Shared pages right after Status on Capacitor even when another tab precedes Status', () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: { Capacitor: { isNativePlatform: () => true } },
    });
    try {
      expect(orderMobileWorkspaceTabs(['changes', 'status', 'files', 'terminal', 'preview', 'notes']))
        .toEqual(['changes', 'status', 'pages', 'files', 'terminal', 'preview', 'notes']);
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});
