import { describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { Session } from '@/lib/opencode/model';
import type { SessionNodeItemProps } from './SessionNodeItem';
import type { SessionTreeItemProps } from './SessionTreeItem';
import { I18nProvider } from '@/lib/i18n';

const renderedRows: SessionNodeItemProps[] = [];

mock.module('./SessionNodeItem', () => ({
  SessionNodeItem: (props: SessionNodeItemProps) => {
    renderedRows.push(props);
    return (
      <button type="button" data-row-key={props.rowKey} onClick={() => props.handleDeleteSession(props.node.session)}>Archive</button>
    );
  },
}));

const noopStartSessionWorktreeMenuLoad: SessionTreeItemProps['startSessionWorktreeMenuLoad'] = () => ({
  cachedTargets: [],
  refreshTargets: Promise.resolve([]),
});

const session = (id: string): Session => ({
  id,
  projectID: 'project',
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  title: 'Shared title',
  directory: '/workspace',
  time: { created: 1, updated: 1 },
});

const createTestBrowserDom = () => {
  const browser = new Window({ url: 'http://localhost' });
  const globals = {
    window: browser, document: browser.document, navigator: browser.navigator,
    localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
    fetch: async () => Response.error(),
    Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLIFrameElement: browser.HTMLIFrameElement,
    Event: browser.Event, CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    getComputedStyle: browser.getComputedStyle.bind(browser),
  };
  const descriptors = new Map(Object.entries(globals).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    return [key, descriptor] as const;
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const cleanup = async () => {
    await act(async () => root.unmount());
    renderedRows.length = 0;
    await browser.happyDOM.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  return { container, root, cleanup };
};

describe('SessionTreeItem public behavior', () => {
  test('updates work actions for metadata-only changes and skips equivalent row rebuilds', async () => {
    const { root, cleanup } = createTestBrowserDom();
    const { SessionTreeItem } = await import('./SessionTreeItem');
    const noop = () => undefined;
    const ids = new Set<string>();
    const current = { ...session('chat'), metadata: { openchamber: { work: { state: 'open' } } } };
    const props: SessionTreeItemProps = {
      node: { session: current, children: [], worktree: null },
      pinnedSessionIds: ids, expandedParents: ids,
      editingId: null, editingRowKey: null, editTitle: '', openSidebarMenuKey: null,
      setEditingId: noop, setEditingRowKey: noop, setEditTitle: noop, toggleParent: noop, setOpenSidebarMenuKey: noop,
      allowReselect: false,
      startFolderRename: noop, startSessionWorktreeMenuLoad: noopStartSessionWorktreeMenuLoad,
      mobileVariant: false, alwaysShowActions: false, renderContext: 'tree-chat',
    };
    const render = () => act(async () => root.render(<I18nProvider><SessionTreeItem {...props} /></I18nProvider>));
    try {
      await render();
      expect(renderedRows).toHaveLength(1);
      for (let index = 0; index < 10; index += 1) {
        props.node = { ...props.node, session: { ...props.node.session }, children: [] };
        await render();
      }
      expect(renderedRows).toHaveLength(1);

      props.node = { ...props.node, session: { ...current, metadata: { openchamber: { work: { state: 'done' } } } } };
      await render();
      expect(renderedRows).toHaveLength(2);
      expect(renderedRows.at(-1)?.node.session.metadata).toEqual(props.node.session.metadata);

      props.node = { ...props.node, session: { ...props.node.session, time: { ...current.time, idle: 2 } } };
      await render();
      expect(renderedRows).toHaveLength(3);
    } finally {
      await cleanup();
    }
  });

  test('keeps duplicate row state parent-owned while targeting one rename occurrence', async () => {
    const { root, cleanup } = createTestBrowserDom();
    const { SessionTreeItem } = await import('./SessionTreeItem');
    const sharedSession = session('same-session');
    const rowNode = { session: sharedSession, children: [], worktree: null };
    const noop = () => undefined;

    const Harness = () => {
      const [editingId, setEditingId] = React.useState<string | null>(null);
      const [editingRowKey, setEditingRowKey] = React.useState<string | null>(null);
      const [editTitle, setEditTitle] = React.useState('');
      const [menuKey, setMenuKey] = React.useState<string | null>(null);
      const rows = [
        { renderContext: 'project' as const, groupDirectory: '/workspace', rowKey: 'project:session:same-session' },
        { renderContext: 'timeline-mixed' as const, groupDirectory: '/workspace', rowKey: 'recent:session:same-session' },
      ];
      return <>{rows.map((context) => <SessionTreeItem
        key={context.renderContext}
        node={rowNode}
        pinnedSessionIds={new Set()}
        expandedParents={new Set()}
        editingId={editingId}
        editingRowKey={editingRowKey}
        setEditingId={setEditingId}
        setEditingRowKey={setEditingRowKey}
        editTitle={editTitle}
        setEditTitle={setEditTitle}
        toggleParent={noop}
        openSidebarMenuKey={menuKey}
        setOpenSidebarMenuKey={setMenuKey}
        allowReselect={false}
        startFolderRename={noop}
        startSessionWorktreeMenuLoad={noopStartSessionWorktreeMenuLoad}
        mobileVariant={false}
        alwaysShowActions={false}
        {...context}
      />)}</>;
    };

    try {
      await act(async () => root.render(<I18nProvider><Harness /></I18nProvider>));
      expect(renderedRows).toHaveLength(2);

      await act(async () => renderedRows[0]?.handleSessionDoubleClick(sharedSession.id, sharedSession.title));
      expect(renderedRows).toHaveLength(4);
      expect(renderedRows.slice(-2).map((row) => [row.editingId, row.editingRowKey, row.editTitle]))
        .toEqual([
          [sharedSession.id, 'project:session:same-session', sharedSession.title],
          [sharedSession.id, 'project:session:same-session', sharedSession.title],
        ]);

      await act(async () => renderedRows[3]?.setOpenSidebarMenuKey('session-menu:recent:session:same-session'));
      expect(renderedRows).toHaveLength(6);
      expect(renderedRows.slice(-2).map((row) => row.openSidebarMenuKey))
        .toEqual(['session-menu:recent:session:same-session', 'session-menu:recent:session:same-session']);
    } finally {
      await cleanup();
    }
  });

  test('archive confirmation closes when its row disappears and stays closed when the row returns', async () => {
    const { container, root, cleanup } = createTestBrowserDom();
    const { SessionTreeItem } = await import('./SessionTreeItem');
    const noop = () => undefined;
    const rowProps: SessionTreeItemProps = {
      node: { session: session('same-session'), children: [], worktree: null },
      pinnedSessionIds: new Set(),
      expandedParents: new Set(),
      editingId: null,
      editingRowKey: null,
      setEditingId: noop,
      setEditingRowKey: noop,
      editTitle: '',
      setEditTitle: noop,
      toggleParent: noop,
      openSidebarMenuKey: null,
      setOpenSidebarMenuKey: noop,
      allowReselect: false,
      startFolderRename: noop,
      startSessionWorktreeMenuLoad: noopStartSessionWorktreeMenuLoad,
      mobileVariant: false,
      alwaysShowActions: false,
    };
    const render = (showPinned: boolean) => root.render(
      <I18nProvider>
        <SessionTreeItem {...rowProps} rowKey="chats" renderContext="tree-chat" />
        {showPinned ? <SessionTreeItem {...rowProps} rowKey="pinned" renderContext="mixed-compact" /> : null}
      </I18nProvider>,
    );
    const archiveDialogs = () => Array.from(document.querySelectorAll('[role="dialog"]'))
      .filter((dialog) => dialog.textContent?.includes('Archive session?'));

    try {
      await act(async () => render(true));
      await act(async () => container.querySelector<HTMLButtonElement>('[data-row-key="pinned"]')?.click());
      expect(archiveDialogs()).toHaveLength(1);
      await act(async () => render(false));
      expect(archiveDialogs()).toHaveLength(0);
      await act(async () => render(true));
      expect(archiveDialogs()).toHaveLength(0);
    } finally {
      await cleanup();
    }
  });
});
