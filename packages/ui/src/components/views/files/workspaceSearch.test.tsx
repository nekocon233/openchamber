import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { FileContentSearchOutcome, FileContentSearchQuery, FileSearchQuery } from '@/lib/api/types';
import { useWorkspaceSearchGroup, type WorkspaceSearchState } from '@/hooks/useWorkspaceSearch';

import { getNestedSearchWorktrees, type WorkspaceSearchKind, type WorkspaceSearchScope } from './workspaceSearch';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  Event: browser.Event, IS_REACT_ACT_ENVIRONMENT: true,
});

let root: Root;
let latest: WorkspaceSearchState;
let pendingTimer: (() => void) | null;
const Probe = ({ kind, scope, query }: { kind: WorkspaceSearchKind; scope: WorkspaceSearchScope; query: string }) => {
  latest = useWorkspaceSearchGroup(kind, scope, query);
  return null;
};
const show = (kind: WorkspaceSearchKind, scope: WorkspaceSearchScope, query: string) =>
  act(async () => root.render(<Probe kind={kind} scope={scope} query={query} />));
const advance = () => act(async () => {
  const run = pendingTimer;
  pendingTimer = null;
  run?.();
});
let restoreClock: () => void;

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  pendingTimer = null;
  const timerHandle = browser.setTimeout(() => undefined);
  browser.clearTimeout(timerHandle);
  const timer = spyOn(browser, 'setTimeout').mockImplementation((callback) => {
    pendingTimer = () => callback();
    return timerHandle;
  });
  const clear = spyOn(browser, 'clearTimeout').mockImplementation(() => { pendingTimer = null; });
  restoreClock = () => {
    timer.mockRestore();
    clear.mockRestore();
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  restoreClock();
});

test('file coordinates open the same path while nested worktree copies stay out', async () => {
  const requests: FileSearchQuery[] = [];
  const scope: WorkspaceSearchScope = {
    directory: '/repo', nestedWorktrees: ['/repo/trees/branch'], includeHidden: true, respectGitignore: false,
    files: {
      search: async (payload) => {
        requests.push(payload);
        return [
          { path: '/repo/trees/branch/src/reader.ts' },
          { path: '/repo/src/reader.ts' },
          { path: '/sibling/src/reader.ts' },
        ];
      },
    },
  };
  await show('files', scope, '');
  await show('files', scope, 'src/reader.ts:12:4');
  expect(requests).toHaveLength(0);
  await advance();
  expect(requests[0]).toMatchObject({ query: 'src/reader.ts', includeHidden: true, respectGitignore: false });
  expect(latest).toEqual({
    status: 'results', stopped: null,
    results: [{ kind: 'files', path: '/repo/src/reader.ts', relativePath: 'src/reader.ts', line: 12, column: 4 }],
  });
});

test('Windows worktree filtering keeps the current tree with a differently cased path', () => {
  expect(getNestedSearchWorktrees('c:/repo', ['C:/Repo', 'C:/Repo/branch', 'C:/Repo-Other'])).toEqual(['C:/Repo/branch']);
});

test('file search preserves distinct paths that differ in trailing whitespace', async () => {
  const scope: WorkspaceSearchScope = {
    directory: '/repo', nestedWorktrees: [], includeHidden: false, respectGitignore: true,
    files: { search: async () => [{ path: '/repo/note' }, { path: '/repo/note ' }] },
  };
  await show('files', scope, '');
  await show('files', scope, 'note');
  await advance();
  expect(latest.status === 'results' && latest.results.map(({ path }) => path)).toEqual(['/repo/note', '/repo/note ']);
});

test('stale text results cannot replace the active query or another worktree', async () => {
  const requests: Array<{ payload: FileContentSearchQuery; finish: (outcome: FileContentSearchOutcome) => void }> = [];
  const scope: WorkspaceSearchScope = {
    directory: '/repo', nestedWorktrees: [], includeHidden: false, respectGitignore: true,
    files: {
      search: async () => [],
      searchContents: (payload) => new Promise((finish) => requests.push({ payload, finish })),
    },
  };
  await show('text', scope, '');
  await show('text', scope, 'original');
  await advance();
  await show('text', { ...scope, directory: '/next' }, 'needle');
  await advance();
  expect(requests[0].payload.signal?.aborted).toBe(true);
  expect(requests[1].payload).toMatchObject({ directory: '/next', query: 'needle', regex: false });
  await act(async () => requests[0].finish({ status: 'ok', matches: [{
    path: '/repo/from-another-tree.ts', relativePath: 'from-another-tree.ts', text: 'original',
    line: 1, column: 1, ranges: [[0, 8]], cutStart: false,
  }], stopped: null }));
  expect(latest).toEqual({ status: 'loading' });
  await act(async () => requests[1].finish({ status: 'ok', matches: [], stopped: null }));
  expect(latest).toEqual({ status: 'results', results: [], stopped: null });
});
