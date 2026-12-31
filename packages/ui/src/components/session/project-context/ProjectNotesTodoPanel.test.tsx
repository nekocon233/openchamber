import { resolveProjectContextId } from '@/lib/projectContextApi';
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';
import { z } from 'zod';
import type { fetchProjectContext, ProjectNote, ProjectRef } from '@/lib/projectContextApi';
import type { RuntimeAPIs } from '@/lib/api/types';

class TestEventSource {
  static CLOSED = 2;
  static instances: TestEventSource[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { TestEventSource.instances.push(this); }
  close() { this.readyState = TestEventSource.CLOSED; }
}

const browser = new Window({ url: 'http://runtime.test' });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser,
  document: browser.document, Event: browser.Event, CustomEvent: browser.CustomEvent,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  HTMLElement: browser.HTMLElement,
  Element: browser.Element,
  Node: browser.Node,
  Text: browser.Text,
  NodeList: browser.NodeList,
  customElements: browser.customElements,
  sessionStorage: browser.sessionStorage,
  HTMLAnchorElement: browser.HTMLAnchorElement,
  HTMLButtonElement: browser.HTMLButtonElement,
  HTMLDivElement: browser.HTMLDivElement,
  HTMLImageElement: browser.HTMLImageElement,
  DocumentFragment: browser.DocumentFragment,
  Range: browser.Range,
  DOMParser: browser.DOMParser,
  IntersectionObserver: browser.IntersectionObserver,
  HTMLInputElement: browser.HTMLInputElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement,
  PointerEvent: browser.PointerEvent,
  ResizeObserver: browser.ResizeObserver,
  MutationObserver: browser.MutationObserver,
  EventSource: TestEventSource,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

type Context = Awaited<ReturnType<typeof fetchProjectContext>>;
const emptyContext = (): Context => ({ notes: [], todos: [], plans: [] });
const peerNote: ProjectNote = {
  id: 'peer-note', body: 'Peer note', source: 'manual', pinned: false, createdAt: 1, updatedAt: 1,
};
let serverContext = emptyContext();
let readFailed = false;
let todoWriteFailed = false;
let readContext = async (): Promise<Response> => Response.json(serverContext);
let reads = 0;
const noteWrites: string[] = [];
/** How many of the next note saves fail. */
let noteSaveFailures = 0;
let noteSaveGate: Promise<void> = Promise.resolve();
let noteCreateGate: Promise<void> = Promise.resolve();
let noteCreateFails = false;
const todoWrites: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), 'http://runtime.test');
  if (url.pathname === '/api/knowledge' || url.pathname.startsWith('/api/knowledge/')) {
    const todoId = url.pathname.match(/\/todos\/([^/]+)$/)?.[1];
    if (todoId && init?.method === 'PATCH') {
      todoWrites.push(`${todoId} ${String(init.body)}`);
      if (todoWriteFailed) return Response.json({ error: 'offline' }, { status: 503 });
      const patch = z.object({ completed: z.boolean().optional(), text: z.string().optional() }).parse(JSON.parse(String(init.body)));
      serverContext = { ...serverContext, todos: serverContext.todos.map(todo => todo.id === todoId ? { ...todo, ...patch } : todo) };
      return Response.json(serverContext);
    }
    if (url.pathname.endsWith('/notes') && init?.method === 'POST') {
      await noteCreateGate;
      if (noteCreateFails) return Response.json({ error: 'offline' }, { status: 503 });
      const { body } = z.object({ body: z.string() }).parse(JSON.parse(String(init.body)));
      const created = { ...peerNote, id: `note-${serverContext.notes.length + 1}`, body };
      serverContext = { ...serverContext, notes: [...serverContext.notes, created] };
      return Response.json({ note: created, context: serverContext });
    }
    if (init?.method === 'PATCH') {
      noteWrites.push(String(init.body));
      await noteSaveGate;
      if (noteSaveFailures > 0) {
        noteSaveFailures -= 1;
        return Response.json({ error: 'offline' }, { status: 503 });
      }
      const { body } = z.object({ body: z.string() }).parse(JSON.parse(String(init.body)));
      const saved = { ...peerNote, body: body.trim(), updatedAt: 2 };
      serverContext = { ...serverContext, notes: [saved] };
      return Response.json({ note: saved });
    }
    const planId = url.pathname.match(/\/plans\/([^/]+)$/)?.[1];
    if (planId && (!init?.method || init.method === 'GET')) {
      const plan = serverContext.plans.find((entry) => entry.id === planId);
      if (!plan) return Response.json({ error: 'not found' }, { status: 404 });
      return Response.json({ ...plan, body: 'Plan body', raw: `# ${plan.title}\n\nPlan body` });
    }
    reads += 1;
    if (readFailed) return Response.json({ error: 'offline' }, { status: 503 });
    return readContext();
  }
  return Response.json({ error: 'Unavailable in this fixture' }, { status: 503 });
}, originalFetch);

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { SyncProvider } = await import('@/sync/sync-context');
const { OpenCode } = await import('@opencode/client');
const { subscribeOpenchamberEvents } = await import('@/lib/openchamberEvents');
const { useProjectContextStore } = await import('@/stores/useProjectContextStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { useInputStore } = await import('@/sync/input-store');
const { useSelectionStore } = await import('@/sync/selection-store');
const { useGlobalSessionStatusStore } = await import('@/sync/global-session-status');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { ProjectNotesTodoPanel } = await import('./ProjectNotesTodoPanel');
const { useWorkspaceViewStateStore } = await import('@/stores/useWorkspaceViewStateStore');
const { useWorkspaceDraftStore } = await import('@/stores/useWorkspaceDraftStore');
const { EditorView } = await import('@codemirror/view');

const project = { id: 'chats', path: '/fixture/chats' };
const host = document.createElement('div');
document.body.append(host);
let root: ReturnType<typeof createRoot> | null = null;
let releaseStream = () => {};

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const announce = async (projectId = 'knowledge') => {
  await act(async () => {
    TestEventSource.instances[0].onmessage?.({
      data: JSON.stringify({ type: 'openchamber:project-context-changed', properties: { projectId } }),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};
// An open note renders Markdown, which reads the runtime; nothing here may call it.
const unavailable = (): never => { throw new Error('The knowledge panel must not call runtime APIs'); };
const runtimeApis: RuntimeAPIs = {
  runtime: { platform: 'web', isDesktop: false, isVSCode: false },
  get terminal() { return unavailable(); },
  get git() { return unavailable(); },
  get files() { return unavailable(); },
  get settings() { return unavailable(); },
  get notifications() { return unavailable(); },
  get sourceControl() { return unavailable(); },
  get sidebarState() { return unavailable(); },
  get followUpQueue() { return unavailable(); },
  get nativeAgents() { return unavailable(); },
};
const sdk = OpenCode.make({
  baseUrl: 'http://runtime.test',
  fetch: async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } }),
});
const render = async (visible = true, owner: ProjectRef | null = project) => {
  await act(async () => root?.render(
    <RuntimeAPIContext.Provider value={runtimeApis}>
      <SyncProvider sdk={sdk} directory="">
        <ThemeSystemProvider>
          <I18nProvider><ProjectNotesTodoPanel project={owner} visible={visible} /></I18nProvider>
        </ThemeSystemProvider>
      </SyncProvider>
    </RuntimeAPIContext.Provider>,
  ));
  await settle();
};
const tabButton = (label: string) => {
  const tab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(button => button.textContent?.startsWith(label));
  if (!tab) throw new Error(`${label} tab missing`);
  return tab;
};
const backToList = () => {
  const back = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Back to list');
  if (!back) throw new Error('Back control missing');
  return back;
};
/** Opens the only note from the list and returns its editor. */
const openNoteEditor = async () => {
  const card = host.querySelector<HTMLElement>('li[role="button"]');
  if (!card) throw new Error('Note card missing');
  await act(async () => card.click());
  // The editor loads lazily.
  await settle();
  await settle();
  const editorNode = host.querySelector<HTMLElement>('.cm-editor');
  const view = editorNode ? EditorView.findFromDOM(editorNode) : null;
  if (!view) throw new Error('Note editor missing');
  return {
    type: (text: string) => act(async () => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    }),
    text: () => view.state.doc.toString(),
    blur: () => act(async () => {
      view.contentDOM.dispatchEvent(new Event('blur'));
    }),
  };
};
/** Holds the note autosave timer, so a test runs it instead of waiting for it. */
const holdAutosave = () => {
  const originalTimeout = browser.setTimeout.bind(browser);
  const originalClear = browser.clearTimeout.bind(browser);
  const scheduled: Array<{ save: () => void; handle: ReturnType<typeof originalTimeout>; cancelled: boolean }> = [];
  const timeout = spyOn(browser, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay !== 400) return originalTimeout(callback, delay, ...args);
    const handle = originalTimeout(() => undefined, 0);
    originalClear(handle);
    scheduled.push({ save: () => callback(...args), handle, cancelled: false });
    return handle;
  });
  const clear = spyOn(browser, 'clearTimeout').mockImplementation((handle) => {
    const held = scheduled.find((timer) => timer.handle === handle);
    if (held) held.cancelled = true;
    originalClear(handle);
  });
  return {
    scheduled,
    run: () => act(async () => {
      const timer = scheduled.at(-1);
      if (!timer || timer.cancelled) throw new Error('Autosave was not scheduled');
      timer.save();
    }),
    restore: () => {
      timeout.mockRestore();
      clear.mockRestore();
    },
  };
};
const mount = async () => {
  root = createRoot(host);
  await render();
};

beforeEach(() => {
  useWorkspaceViewStateStore.setState({ snapshots: useWorkspaceViewStateStore.getInitialState().snapshots });
  useWorkspaceDraftStore.setState({ drafts: {}, pendingInputs: {} });
  TestEventSource.instances = [];
  serverContext = emptyContext();
  readFailed = false;
  todoWriteFailed = false;
  readContext = async () => Response.json(serverContext);
  reads = 0;
  noteWrites.length = 0;
  noteSaveFailures = 0;
  noteSaveGate = Promise.resolve();
  todoWrites.length = 0;
  noteCreateGate = Promise.resolve();
  noteCreateFails = false;
  Object.defineProperty(browser.document, 'visibilityState', { value: 'visible', configurable: true });
  Object.defineProperty(browser.navigator, 'onLine', { value: true, configurable: true });
  useProjectContextStore.getState().reset();
  useUIStore.setState({ isMobile: false });
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
  // App already owns this shared connection before its knowledge panel opens.
  releaseStream = subscribeOpenchamberEvents(() => {});
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  releaseStream();
  useProjectContextStore.getState().reset();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await browser.happyDOM.close();
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('adopts peer note creation, edits, and todo completion without remounting', async () => {
  await mount();
  expect(host.querySelectorAll('li')).toHaveLength(0);

  serverContext = { ...serverContext, notes: [peerNote] };
  await announce();
  expect(host.textContent).toContain('Peer note');

  serverContext = { ...serverContext, notes: [{ ...peerNote, body: 'Peer edited note', updatedAt: 2 }] };
  await announce();
  expect(host.textContent).toContain('Peer edited note');
  expect(host.querySelectorAll('li')).toHaveLength(1);

  // Opening a note swaps the list for the note; Back to list returns.
  const card = host.querySelector<HTMLElement>('li[role="button"]');
  if (!card) throw new Error('Note card missing');
  await act(async () => card.click());
  expect(host.querySelector('li')).toBeNull();
  await act(async () => backToList().click());
  expect(host.querySelectorAll('li')).toHaveLength(1);

  serverContext = { ...serverContext, todos: [{ id: 'peer-todo', text: 'Peer todo', completed: false, createdAt: 1 }] };
  await announce();
  await act(async () => tabButton('Todo').click());
  expect(host.textContent).toContain('Peer todo');
  expect(host.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('false');

  serverContext = { ...serverContext, todos: [{ ...serverContext.todos[0], completed: true }] };
  await announce();
  expect(host.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('true');
  expect(TestEventSource.instances).toHaveLength(1);
});

test('checking a todo sends that todo alone and keeps one an agent added meanwhile', async () => {
  serverContext = { ...serverContext, todos: [{ id: 'mine', text: 'Mine', completed: false, createdAt: 1 }] };
  await mount();
  await act(async () => tabButton('Todo').click());
  // Added on the server with no announcement reaching the panel yet.
  serverContext = { ...serverContext, todos: [{ id: 'agent', text: 'From an agent', completed: false, createdAt: 2 }, ...serverContext.todos] };

  const checkbox = host.querySelector<HTMLElement>('[role="checkbox"]');
  if (!checkbox) throw new Error('Todo checkbox missing');
  await act(async () => checkbox.click());
  await settle();

  expect(todoWrites).toEqual(['mine {"completed":true}']);
  expect(host.textContent).toContain('From an agent');
  expect(host.textContent).toContain('Mine');
});

test('a change announced for any project refreshes the panel and keeps the unsaved draft of an edited note', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  const editor = await openNoteEditor();
  await editor.type('Unsaved local draft');

  const initialReads = reads;
  serverContext = { ...serverContext, notes: [{ ...peerNote, body: 'Peer replacement', updatedAt: 2 }] };
  await announce('path_another_project');
  expect(reads).toBe(initialReads + 1);
  expect(useProjectContextStore.getState().entry.notes[0].body).toBe('Peer replacement');
  expect(editor.text()).toBe('Unsaved local draft');
});

test('every conversation, with or without a project, shows the one knowledge store without reading it again', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  expect(host.textContent).toContain('Peer note');
  const readsBefore = reads;
  await render(true, { id: 'other', path: '/fixture/other' });
  expect(host.textContent).toContain('Peer note');
  await act(async () => useSessionUIStore.setState({ currentSessionDirectory: '/fixture/unregistered' }));
  await render(true, null);
  expect(host.textContent).toContain('Peer note');
  expect(reads).toBe(readsBefore);
});

test('peer refreshes do not postpone the local note autosave', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  const editor = await openNoteEditor();
  const autosave = holdAutosave();
  try {
    await editor.type('Local autosave draft');
    for (let index = 0; index < 8; index += 1) {
      if (index === 4) {
        await autosave.run();
        await settle();
      }
      serverContext = { ...serverContext, todos: [{ id: 'peer-todo', text: `Peer edit ${index}`, completed: false, createdAt: 1 }] };
      await announce();
    }
    expect(autosave.scheduled).toHaveLength(1);
  } finally {
    autosave.restore();
  }
  expect(noteWrites).toEqual([JSON.stringify({ body: 'Local autosave draft' })]);
});

test('note autosave keeps whitespace in the editor and accepts later peer changes', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  const editor = await openNoteEditor();
  const autosave = holdAutosave();
  try {
    await editor.type('  Local draft \n');
    expect(noteWrites).toEqual([]);
    await autosave.run();
  } finally {
    autosave.restore();
  }
  expect(noteWrites).toEqual([JSON.stringify({ body: 'Local draft' })]);
  expect(editor.text()).toBe('  Local draft \n');

  serverContext = { ...serverContext, notes: [{ ...peerNote, body: 'Peer replacement', updatedAt: 3 }] };
  await announce();
  expect(editor.text()).toBe('Peer replacement');
});

test('a failed note autosave keeps the typed text and saves it when the editor loses focus', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  const editor = await openNoteEditor();
  noteSaveFailures = 1;
  let release = () => {};
  noteSaveGate = new Promise((resolve) => { release = resolve; });
  const autosave = holdAutosave();
  try {
    await editor.type('Peer note and more');
    await autosave.run();
    await act(async () => release());
    await settle();
    expect(useProjectContextStore.getState().entry.notes[0].body).toBe('Peer note');
    expect(editor.text()).toBe('Peer note and more');
    expect(autosave.scheduled).toHaveLength(1);
    expect(noteWrites).toHaveLength(1);
  } finally {
    autosave.restore();
  }

  await editor.blur();
  await settle();
  expect(serverContext.notes[0].body).toBe('Peer note and more');
  expect(editor.text()).toBe('Peer note and more');
});

test('a failed early save does not mark a later save of the same text as unsaved', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  const editor = await openNoteEditor();
  noteSaveFailures = 1;
  let release = () => {};
  noteSaveGate = new Promise((resolve) => { release = resolve; });
  const autosave = holdAutosave();
  try {
    await editor.type('Peer note A');
    await autosave.run();
    await editor.type('Peer note B');
    await autosave.run();
    await editor.type('Peer note A');
    await autosave.run();
    await act(async () => release());
    await settle();
  } finally {
    autosave.restore();
  }
  expect(noteWrites).toHaveLength(3);
  expect(serverContext.notes[0].body).toBe('Peer note A');
  expect(editor.text()).toBe('Peer note A');

  await editor.blur();
  await settle();
  expect(noteWrites).toHaveLength(3);

  serverContext = { ...serverContext, notes: [{ ...peerNote, body: 'Peer replacement', updatedAt: 3 }] };
  await announce();
  expect(editor.text()).toBe('Peer replacement');
});

test('hidden panels stop refreshing and re-read when they become visible again', async () => {
  await mount();
  const initialReads = reads;
  await render(false);
  serverContext = { ...serverContext, notes: [peerNote] };
  await announce();
  await act(async () => browser.dispatchEvent(new browser.Event('focus')));
  expect(reads).toBe(initialReads);

  await render();
  expect(reads).toBe(initialReads + 1);
  expect(host.textContent).toContain('Peer note');
});

test('hidden and offline documents catch up on return without background reads', async () => {
  await mount();
  const initialReads = reads;
  Object.defineProperty(browser.document, 'visibilityState', { value: 'hidden', configurable: true });
  serverContext = { ...serverContext, notes: [peerNote] };
  await announce();
  expect(reads).toBe(initialReads);

  Object.defineProperty(browser.document, 'visibilityState', { value: 'visible', configurable: true });
  Object.defineProperty(browser.navigator, 'onLine', { value: false, configurable: true });
  await act(async () => browser.document.dispatchEvent(new browser.Event('visibilitychange')));
  expect(reads).toBe(initialReads);

  Object.defineProperty(browser.navigator, 'onLine', { value: true, configurable: true });
  await act(async () => {
    browser.dispatchEvent(new browser.Event('online'));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(reads).toBe(initialReads + 1);
  expect(host.textContent).toContain('Peer note');
});

test('failed refreshes keep the last good snapshot and a reconnect recovers missed changes', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();
  readFailed = true;
  await announce();
  expect(host.textContent).toContain('Peer note');
  expect(useProjectContextStore.getState().entry.error).toBe('offline');

  readFailed = false;
  serverContext = { ...serverContext, notes: [{ ...peerNote, body: 'Changed while disconnected' }] };
  await act(async () => {
    TestEventSource.instances[0].onmessage?.({ data: JSON.stringify({ type: 'openchamber:event-stream-ready', properties: {} }) });
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(host.textContent).toContain('Changed while disconnected');
  expect(useProjectContextStore.getState().entry.error).toBeNull();
  expect(TestEventSource.instances).toHaveLength(1);
});

test('bursts share one read and changes during that read earn only one trailing refresh', async () => {
  await mount();
  const initialReads = reads;
  let releaseRead: (response: Response) => void = () => { throw new Error('No pending read'); };
  const pending = new Promise<Response>(resolve => { releaseRead = resolve; });
  readContext = () => pending;
  const event = { data: JSON.stringify({ type: 'openchamber:project-context-changed', properties: { projectId: 'knowledge' } }) };
  await act(async () => {
    for (let index = 0; index < 20; index += 1) TestEventSource.instances[0].onmessage?.(event);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(reads).toBe(initialReads + 1);

  serverContext = { ...serverContext, notes: [peerNote] };
  readContext = async () => Response.json(serverContext);
  await act(async () => {
    for (let index = 0; index < 20; index += 1) TestEventSource.instances[0].onmessage?.(event);
    releaseRead(Response.json(emptyContext()));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(reads).toBe(initialReads + 2);
  expect(host.textContent).toContain('Peer note');
});

test('lists both notes with no search control', async () => {
  serverContext = { ...serverContext, notes: [peerNote, { ...peerNote, id: 'other-note', body: 'Release checklist' }] };
  await mount();

  expect(host.querySelector('button[aria-label="Search chats"]')).toBeNull();
  expect(host.querySelectorAll('li')).toHaveLength(2);
  expect(host.textContent).toContain('Peer note');
  expect(host.textContent).toContain('Release checklist');
});

test('an open note fills the panel and Back to list returns to where the list was', async () => {
  serverContext = { ...serverContext, notes: [peerNote, { ...peerNote, id: 'second-note', body: 'Second note' }] };
  await mount();
  expect(host.querySelector('[role="tablist"]')).not.toBeNull();
  const scroller = host.querySelector<HTMLElement>('ul')?.closest<HTMLElement>('.overflow-y-auto');
  if (!scroller) throw new Error('List scroller missing');
  scroller.scrollTop = 120;

  const card = host.querySelector<HTMLElement>('li[data-knowledge-entry-id="second-note"]');
  if (!card) throw new Error('Note card missing');
  await act(async () => card.click());
  expect(host.querySelector('[role="tablist"]')).toBeNull();
  scroller.scrollTop = 0;
  await act(async () => backToList().click());

  expect(host.querySelector('[role="tablist"]')).not.toBeNull();
  expect(scroller.scrollTop).toBe(120);
  expect(browser.document.activeElement?.getAttribute('data-knowledge-entry-id')).toBe('second-note');
});

type SendMessage = ReturnType<typeof useSessionUIStore.getState>['sendMessage'];

const startTodoEdit = async (index = 0) => {
  await act(async () => tabButton('Todo').click());
  const menu = host.querySelectorAll<HTMLButtonElement>('li button[aria-label="More actions"]')[index];
  if (!menu) throw new Error('Todo menu missing');
  await act(async () => menu.click());
  const edit = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent === 'Edit');
  if (!edit) throw new Error('Edit action missing');
  await act(async () => edit.click());
};
const todoEditor = () => {
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Todo text"]');
  if (!field) throw new Error('Todo editor missing');
  return field;
};
const typeTodo = async (text: string) => act(async () => {
  const setter = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Textarea setter missing');
  setter.call(todoEditor(), text);
  todoEditor().dispatchEvent(new Event('input', { bubbles: true }));
});
const todoButton = (label: string) => {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('form button')).find(item => item.textContent === label);
  if (!button) throw new Error(`Todo ${label} button missing`);
  return button;
};

test('edits one completed todo while preserving peer additions and metadata', async () => {
  const todo = { id: 'edit-me', text: 'Original todo', completed: true, createdAt: 3 };
  serverContext = { ...serverContext, todos: [todo] };
  await mount(); await startTodoEdit();
  await typeTodo('Updated todo\nwith more context');
  serverContext = { ...serverContext, todos: [{ id: 'peer', text: 'Peer addition', completed: false, createdAt: 4 }, todo] };
  await act(async () => todoButton('Save').click()); await settle();
  expect(todoWrites).toEqual(['edit-me {"text":"Updated todo\\nwith more context"}']);
  expect(serverContext.todos).toEqual([{ id: 'peer', text: 'Peer addition', completed: false, createdAt: 4 }, { ...todo, text: 'Updated todo\nwith more context' }]);
  expect(host.querySelector('textarea[aria-label="Todo text"]')).toBeNull();
  expect(host.textContent).toContain('Peer addition');
});

test('cancel and empty edits write nothing; a failed save keeps the draft for retry', async () => {
  serverContext = { ...serverContext, todos: [{ id: 'edit-me', text: 'Original todo', completed: false, createdAt: 3 }] };
  await mount(); await startTodoEdit();
  await typeTodo('   '); expect(todoButton('Save').disabled).toBe(true);
  await typeTodo('Discard this'); await act(async () => todoButton('Cancel').click());
  expect(todoWrites).toHaveLength(0);
  await startTodoEdit(); expect(todoEditor().value).toBe('Original todo');
  await typeTodo('Keep this draft');
  todoWriteFailed = true;
  await act(async () => todoButton('Save').click()); await settle();
  expect(todoEditor().value).toBe('Keep this draft');
  expect(todoEditor().disabled).toBe(false);
  expect(useProjectContextStore.getState().entry.todos[0].text).toBe('Original todo');
  todoWriteFailed = false;
  await act(async () => todoButton('Save').click()); await settle();
  expect(serverContext.todos[0].text).toBe('Keep this draft');
  expect(host.querySelector('textarea[aria-label="Todo text"]')).toBeNull();
});

test('peer refreshes and a move to another project keep the todo being edited and its typing', async () => {
  const todo = { id: 'same-id', text: 'Original todo', completed: false, createdAt: 3 };
  serverContext = { ...serverContext, todos: [todo] };
  await mount(); await startTodoEdit(); await typeTodo('Local unsaved draft');
  serverContext = { ...serverContext, todos: [{ ...todo, text: 'Peer update', completed: true }] };
  await announce();
  expect(todoEditor().value).toBe('Local unsaved draft');
  await render(true, { id: 'other', path: '/fixture/other' });
  expect(todoEditor().value).toBe('Local unsaved draft');
  expect(todoWrites).toHaveLength(0);
});

test('a deleted todo leaves its unfinished text readable after remount', async () => {
  serverContext = { ...serverContext, todos: [{ id: 'removed', text: 'Original', completed: false, createdAt: 3 }] };
  await mount(); await startTodoEdit(); await typeTodo('Text recovered after deletion');
  serverContext = { ...serverContext, todos: [] };
  await announce();
  expect(todoEditor().value).toBe('Text recovered after deletion');
  expect(todoEditor().readOnly).toBe(true);
  expect(host.textContent).toContain('This item no longer exists');
  await act(async () => root?.unmount());
  await mount();
  expect(todoEditor().value).toBe('Text recovered after deletion');
  expect(todoEditor().readOnly).toBe(true);
  expect(todoWrites).toHaveLength(0);
});

test('an unconfirmed add and the next typed input both survive a remount', async () => {
  const fixtureFetch = globalThis.fetch;
  let finish: ((response: Response) => void) | null = null;
  let additions = 0;
  globalThis.fetch = Object.assign(async (request: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' && String(request).includes('/notes')) {
      additions += 1;
      return new Promise<Response>(resolve => { finish = resolve; });
    }
    return fixtureFetch(request, init);
  }, fixtureFetch);
  const typeNew = async (text: string) => act(async () => {
    const field = host.querySelector<HTMLTextAreaElement>('textarea');
    if (!field) throw new Error('Missing new note field');
    Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await mount();
    await typeNew('Awaiting confirmation');
    const add = host.querySelector<HTMLButtonElement>('button[aria-label="Add note"]');
    if (!add) throw new Error('Missing add note action');
    await act(async () => add.click());
    await typeNew('Next input');
    await act(async () => root?.unmount());
    browser.dispatchEvent(new browser.Event('pagehide'));
    await useWorkspaceDraftStore.persist.rehydrate();
    await mount();
    expect(host.querySelector('textarea')?.value).toBe('Next input');
    expect(additions).toBe(1);
    await act(async () => { if (finish) finish(Response.json({ error: 'offline' }, { status: 503 })); });
    const recover = host.querySelector<HTMLButtonElement>('button[aria-label="Restore unconfirmed input"]');
    expect(recover?.textContent).toContain('Awaiting confirmation');
    await act(async () => recover?.click());
    expect(host.querySelector('textarea')?.value).toBe('Awaiting confirmation');
    expect(host.textContent).toContain('Next input');
    expect(additions).toBe(1);
  } finally {
    globalThis.fetch = fixtureFetch;
  }
});

type SentMessage = { content: string; options: Parameters<SendMessage>[9] };

/** Swaps the store's send for a recorder, and puts the real one back on exit. */
const captureTodoSends = () => {
  const original = useSessionUIStore.getState().sendMessage;
  const sent: SentMessage[] = [];
  const recorder: SendMessage = async (content, _providerID, _modelID, _agent, _attachments, _agentMentionName, _additionalParts, _variant, _inputMode, options) => {
    sent.push({ content, options });
  };
  useSessionUIStore.setState({ sendMessage: recorder });
  return {
    sent,
    restore: () => useSessionUIStore.setState({ sendMessage: original }),
  };
};

const clickTodoSend = async () => {
  await act(async () => tabButton('Todo').click());

  const trigger = host.querySelector<HTMLButtonElement>('li button[aria-label^="Send "]');
  if (!trigger) throw new Error('Send button missing');
  // The send resolves behind the click, so its state updates stay inside act.
  await act(async () => {
    trigger.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(document.querySelector('[role="menu"]')).toBeNull();
};

const todoSendSession = () => {
  useProjectsStore.setState({ projects: [{ ...project, label: 'Chats' }], activeProjectId: project.id });
  useSessionUIStore.setState({ currentSessionId: 'ses_todo', currentSessionDirectory: '/fixture/chats' });
  useSelectionStore.setState({
    sessionModelSelections: new Map([['ses_todo', { providerId: 'provider-1', modelId: 'model-1' }]]),
  });
};

test('sending a todo to the current session sends it as it is, not into the composer', async () => {
  serverContext = { ...serverContext, todos: [{ id: 'mine', text: 'Mine', completed: false, createdAt: 1 }] };
  const originalSelection = useSelectionStore.getState().sessionModelSelections;
  const sends = captureTodoSends();
  try {
    await mount();
    await act(async () => todoSendSession());
    await clickTodoSend();

    expect(sends.sent).toHaveLength(1);
    expect(sends.sent[0].content).toBe('Mine');
    expect(sends.sent[0].options?.target?.sessionId).toBe('ses_todo');
    expect(sends.sent[0].options?.target?.directory).toBe('/fixture/chats');
    expect(sends.sent[0].options?.delivery).toBeUndefined();
    expect(useInputStore.getState().pendingInputText).toBeNull();
  } finally {
    await act(async () => {
      sends.restore();
      useSelectionStore.setState({ sessionModelSelections: originalSelection });
      useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
    });
  }
});

test('a todo sent while the session is working steers into the running turn', async () => {
  serverContext = { ...serverContext, todos: [{ id: 'mine', text: 'Mine', completed: false, createdAt: 1 }] };
  const originalSelection = useSelectionStore.getState().sessionModelSelections;
  const sends = captureTodoSends();
  try {
    todoSendSession();
    useGlobalSessionStatusStore.setState({ resolvedStatusById: new Map([['ses_todo', 'busy']]) });
    await mount();
    await clickTodoSend();

    expect(sends.sent).toHaveLength(1);
    expect(sends.sent[0].options?.delivery).toBe('steer');
  } finally {
    await act(async () => {
      sends.restore();
      useGlobalSessionStatusStore.setState({ resolvedStatusById: new Map() });
      useSelectionStore.setState({ sessionModelSelections: originalSelection });
      useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
    });
  }
});

/** The add field of the open section. */
const field = () => {
  const element = host.querySelector<HTMLTextAreaElement>('textarea');
  if (!element) throw new Error('Add field missing');
  return element;
};
const type = (text: string) => act(async () => {
  const element = browser.document.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set;
  if (!element || !setter) throw new Error('Add field missing');
  setter.call(element, text);
  element.dispatchEvent(new browser.Event('input', { bubbles: true }));
});
const openTab = async (label: string) => {
  await act(async () => tabButton(label).click());
};

test('a new note keeps its unsaved text through a tab switch, a move to another project and a remount, until it is added', async () => {
  await mount();
  await type('Half-written note');
  await openTab('Todo');
  await type('Half-written todo');
  await openTab('Notes');
  expect(field().value).toBe('Half-written note');

  await render(true, { id: 'other', path: '/fixture/other' });
  expect(field().value).toBe('Half-written note');
  await render();

  // A remount stands for a reload: the text comes back from storage.
  await act(async () => root?.unmount());
  root = createRoot(host);
  await render();
  expect(field().value).toBe('Half-written note');
  await openTab('Todo');
  expect(field().value).toBe('Half-written todo');
  await openTab('Notes');

  const send = host.querySelector<HTMLButtonElement>('button[aria-label="Add note"]');
  if (!send) throw new Error('Send button missing');
  await act(async () => send.click());
  await settle();
  expect(serverContext.notes.map(note => note.body)).toEqual(['Half-written note']);
  expect(field().value).toBe('');

  await act(async () => root?.unmount());
  root = createRoot(host);
  await render();
  expect(field().value).toBe('');
});

test('a failed add puts the text back, also after the conversation moved to another project', async () => {
  await mount();
  await type('Note for this project');
  let release = () => {};
  noteCreateGate = new Promise((resolve) => { release = resolve; });
  noteCreateFails = true;
  const send = host.querySelector<HTMLButtonElement>('button[aria-label="Add note"]');
  if (!send) throw new Error('Send button missing');
  await act(async () => send.click());
  expect(field().value).toBe('');

  await render(true, { id: 'other', path: '/fixture/other' });
  await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 0)); });
  await settle();
  expect(field().value).toBe('Note for this project');
});

// The phone's pinned row asks the panel to open one note.
const { toast } = await import('@/components/ui');
const secondNote: ProjectNote = { id: 'second-note', body: 'Second note', source: 'manual', pinned: false, createdAt: 2, updatedAt: 2 };
const askForNote = async (noteId: string, projectContextId = resolveProjectContextId(project) ?? '') => {
  await act(async () => useUIStore.getState().requestProjectKnowledgeNote(projectContextId, noteId));
  await settle();
};
const noteRequest = () => useUIStore.getState().projectKnowledgeNoteRequest;
const openEditorText = async () => {
  await settle();
  await settle();
  const editorNode = host.querySelector<HTMLElement>('.cm-editor');
  const view = editorNode ? EditorView.findFromDOM(editorNode) : null;
  return view ? view.state.doc.toString() : null;
};

test('a requested note opens once a panel that was still loading holds it', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  readContext = async () => { await gate; return Response.json(serverContext); };
  await mount();

  await askForNote(peerNote.id);
  expect(await openEditorText()).toBeNull();
  expect(noteRequest()).not.toBeNull();

  await act(async () => release());
  await settle();
  expect(await openEditorText()).toBe('Peer note');
  expect(noteRequest()).toBeNull();
});

test('a requested note waits for a hidden panel and opens when it is shown, on the Notes section', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  root = createRoot(host);
  await render(false);
  useUIStore.setState({ projectContextTab: 'todos' });

  await askForNote(peerNote.id);
  expect(await openEditorText()).toBeNull();
  expect(noteRequest()).not.toBeNull();

  await render(true);
  expect(await openEditorText()).toBe('Peer note');
  expect(useUIStore.getState().projectContextTab).toBe('notes');
});

test('a requested note the project no longer has is reported as gone, and a failed read as failed', async () => {
  const reported = spyOn(toast, 'error').mockImplementation(() => '');
  try {
    serverContext = { ...serverContext, notes: [peerNote] };
    await mount();

    await askForNote('deleted-note');
    await settle();
    expect(reported.mock.calls.map((call) => call[0])).toEqual(['This note no longer exists']);
    expect(noteRequest()).toBeNull();
    expect(await openEditorText()).toBeNull();

    // The same request while the server cannot be read says nothing about the note.
    readFailed = true;
    await askForNote('another-note');
    await settle();
    expect(reported.mock.calls.map((call) => call[0])).toEqual(['This note no longer exists', 'Failed to load notes, todos and plans']);
    expect(noteRequest()).toBeNull();
  } finally {
    reported.mockRestore();
  }
});

test('a requested note replaces another open note without losing what was typed there', async () => {
  serverContext = { ...serverContext, notes: [peerNote, secondNote] };
  await mount();
  const firstCard = [...host.querySelectorAll<HTMLElement>('li[role="button"]')].find((card) => card.textContent?.includes('Peer note'));
  if (!firstCard) throw new Error('Note card missing');
  await act(async () => firstCard.click());
  await settle();
  await settle();
  const editorNode = host.querySelector<HTMLElement>('.cm-editor');
  const view = editorNode ? EditorView.findFromDOM(editorNode) : null;
  if (!view) throw new Error('Note editor missing');
  await act(async () => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Typed and not saved yet' } }); });
  const searchToggle = () => host.querySelector<HTMLButtonElement>('button[aria-pressed][aria-label^="Search"]');
  expect(searchToggle()).toBeNull();

  await askForNote(secondNote.id);

  expect(await openEditorText()).toBe('Second note');
  expect(noteWrites.map((write) => JSON.parse(write).body)).toContain('Typed and not saved yet');
  expect(searchToggle()).toBeNull();
});

test('a note requested for another project or another host is dropped', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  await mount();

  await askForNote(peerNote.id, 'path_another_project');
  expect(noteRequest()).toBeNull();
  expect(await openEditorText()).toBeNull();

  await act(async () => {
    useUIStore.setState({ projectKnowledgeNoteRequest: { projectContextId: resolveProjectContextId(project) ?? '', noteId: peerNote.id, runtimeKey: 'another-host' } });
  });
  await settle();
  expect(noteRequest()).toBeNull();
  expect(await openEditorText()).toBeNull();
});

test('a requested note still being read for is dropped when the panel is closed, and does not open on the next visit', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  readContext = async () => { await gate; return Response.json(serverContext); };
  await mount();
  await askForNote(peerNote.id);
  expect(noteRequest()).not.toBeNull();

  await render(false);
  expect(noteRequest()).toBeNull();

  await act(async () => release());
  await settle();
  await render(true);
  expect(await openEditorText()).toBeNull();
});

test('hides the Plans tab in the category strip and falls back a stored plans tab to Notes', async () => {
  serverContext = { ...serverContext, notes: [peerNote] };
  useUIStore.getState().setProjectContextTab('plans');
  await mount();

  const tabLabels = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .map((button) => button.textContent?.trim());
  expect(tabLabels).toEqual(['Notes', 'Todo']);
  expect(tabButton('Notes').getAttribute('aria-selected')).toBe('true');
  expect(host.textContent).toContain('Peer note');
});

test('keeps Plans hidden when Memory is enabled', async () => {
  const previous = useUIStore.getState();
  useUIStore.setState({ agentMemoryFeatureAvailable: true, agentMemoryToolEnabled: true });
  try {
    await mount();

    const tabLabels = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .map((button) => button.textContent?.trim());
    expect(tabLabels).toEqual(['Notes', 'Todo', 'Memory']);
  } finally {
    useUIStore.setState({
      agentMemoryFeatureAvailable: previous.agentMemoryFeatureAvailable,
      agentMemoryToolEnabled: previous.agentMemoryToolEnabled,
    });
  }
});

test('explicitly requested plans still open under Back to list and return to Notes', async () => {
  serverContext = {
    ...serverContext,
    notes: [peerNote],
    plans: [{ id: 'plan-1', title: 'Hidden tab plan', file: 'plan-1.md', pinned: false, createdAt: 1 }],
  };
  useUIStore.getState().setProjectContextTab('plans');
  await mount();

  await act(async () => {
    useUIStore.setState({ projectKnowledgePlanRequest: { planId: 'plan-1' } });
  });
  await settle();
  expect(useUIStore.getState().projectKnowledgePlanRequest).toBeNull();
  expect(backToList()).toBeDefined();

  await act(async () => backToList().click());
  await settle();
  const tabLabels = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .map((button) => button.textContent?.trim());
  expect(tabLabels).toEqual(['Notes', 'Todo']);
  expect(tabButton('Notes').getAttribute('aria-selected')).toBe('true');
});

test('opening a todo linked plan returns to Todo when leaving PlanView', async () => {
  serverContext = {
    ...serverContext,
    todos: [{ id: 'todo-1', text: 'Linked task', completed: false, createdAt: 1, planId: 'plan-1' }],
    plans: [{ id: 'plan-1', title: 'Linked plan', file: 'plan-1.md', pinned: false, createdAt: 1 }],
  };
  await mount();
  await act(async () => tabButton('Todo').click());
  await settle();

  const planButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button'))
    .find((button) => button.textContent?.includes('Linked plan'));
  if (!planButton) throw new Error('Linked plan button missing');
  await act(async () => planButton.click());
  await settle();
  expect(backToList()).toBeDefined();

  await act(async () => backToList().click());
  await settle();
  expect(tabButton('Todo').getAttribute('aria-selected')).toBe('true');
});
