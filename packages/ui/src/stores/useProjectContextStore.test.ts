import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { ProjectTodoChange } from '@/lib/projectContextApi';

interface NotePayload {
  id: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  source: 'manual' | 'selection' | 'agent';
  pinned: boolean;
  planId?: string;
}

interface ContextPayload {
  notes: NotePayload[];
  todos: { id: string; text: string; completed: boolean; createdAt: number; planId?: string; dependsOn?: string[] }[];
  plans: { id: string; file: string; title: string; createdAt: number; pinned: boolean }[];
}

const emptyPayload = (): ContextPayload => ({ notes: [], todos: [], plans: [] });

const note = (overrides: Partial<NotePayload> = {}): NotePayload => ({
  id: 'n1',
  body: 'body',
  createdAt: 1,
  updatedAt: 1,
  source: 'manual',
  pinned: false,
  ...overrides,
});

const planLink = (overrides: Partial<ContextPayload['plans'][number]> = {}) => ({
  id: 'p1',
  file: 'a.md',
  title: 'A',
  createdAt: 1,
  pinned: false,
  ...overrides,
});

// The UI tsconfig does not load bun's test globals, so these tests follow the
// local precedent of swapping plain handlers instead of using mock helpers.
const handlers = {
  fetch: async (): Promise<ContextPayload> => emptyPayload(),
  saveTodos: async (todos: ContextPayload['todos']): Promise<ContextPayload> => ({
    notes: [],
    todos,
    plans: [],
  }),
  createNote: async (): Promise<{ note: NotePayload; context: ContextPayload }> => ({
    note: note(),
    context: { notes: [note()], todos: [], plans: [] },
  }),
  updateNote: async (): Promise<NotePayload | null> => note(),
  deleteNote: async (): Promise<ContextPayload> => emptyPayload(),
  writeTodo: async (_change: ProjectTodoChange): Promise<ContextPayload | null> => emptyPayload(),
  create: async (): Promise<{ plan: ContextPayload['plans'][number]; context: ContextPayload }> => ({
    plan: planLink(),
    context: { notes: [], todos: [], plans: [planLink()] },
  }),
  update: async (): Promise<{ plan: ContextPayload['plans'][number]; raw: string } | null> => ({
    plan: planLink(),
    raw: '# A',
  }),
  pinPlan: async (): Promise<ContextPayload['plans'][number] | null> => planLink({ pinned: true }),
  remove: async (): Promise<ContextPayload> => emptyPayload(),
};

const calls = { fetch: 0, saveTodos: 0, writeTodo: 0, createNote: 0, updateNote: 0, deleteNote: 0, create: 0, update: 0, pinPlan: 0, remove: 0 };

mock.module('@/lib/projectContextApi', () => ({
  fetchProjectContext: () => {
    calls.fetch += 1;
    return handlers.fetch();
  },
  saveProjectTodos: (todos: ContextPayload['todos']) => {
    calls.saveTodos += 1;
    return handlers.saveTodos(todos);
  },
  writeProjectTodo: (change: ProjectTodoChange) => {
    calls.writeTodo += 1;
    return handlers.writeTodo(change);
  },
  createProjectNote: () => {
    calls.createNote += 1;
    return handlers.createNote();
  },
  updateProjectNote: () => {
    calls.updateNote += 1;
    return handlers.updateNote();
  },
  deleteProjectNote: () => {
    calls.deleteNote += 1;
    return handlers.deleteNote();
  },
  linkProjectPlanSession: async () => null,
  setProjectPlanPinned: () => {
    calls.pinPlan += 1;
    return handlers.pinPlan();
  },
  createProjectPlan: () => {
    calls.create += 1;
    return handlers.create();
  },
  updateProjectPlan: () => {
    calls.update += 1;
    return handlers.update();
  },
  deleteProjectPlan: () => {
    calls.remove += 1;
    return handlers.remove();
  },
}));

const { useProjectContextStore } = await import('./useProjectContextStore');

const store = () => useProjectContextStore.getState();
const entry = () => store().entry;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const failWith = (message: string) => async (): Promise<never> => {
  throw new Error(message);
};

describe('draft write ownership', () => {
  test('queued note saves cannot use a new runtime or replace its cache', async () => {
    handlers.fetch = async () => ({ ...emptyPayload(), notes: [note({ body: 'Original' })] });
    await store().load();
    const gate = deferred<{ note: NotePayload; context: ContextPayload }>();
    handlers.createNote = () => gate.promise;
    const creating = store().createNote({ body: 'Created in original runtime' });
    await Promise.resolve();
    const queued = store().saveNoteBody('n1', 'Queued text');
    store().reset();
    handlers.fetch = async () => ({ ...emptyPayload(), notes: [note({ body: 'New runtime' })] });
    await store().load();
    gate.resolve({ note: note({ body: 'Created in original runtime' }), context: { ...emptyPayload(), notes: [note({ body: 'Old result' })] } });
    expect(await creating).not.toBeNull();
    expect(await queued).toBe(false);
    expect(calls.updateNote).toBe(0);
    expect(entry().notes[0].body).toBe('New runtime');
  });

  test('a delete or pin that fails after a runtime reset cannot roll the old list into the new runtime', async () => {
    handlers.fetch = async () => ({ ...emptyPayload(), notes: [note({ id: 'old-note', body: 'Old runtime' })], plans: [planLink({ id: 'old-plan' })] });
    await store().load();
    const deleteGate = deferred<ContextPayload>();
    const pinGate = deferred<ContextPayload['plans'][number] | null>();
    pinGate.promise.catch(() => {});
    handlers.deleteNote = () => deleteGate.promise;
    handlers.pinPlan = () => pinGate.promise;
    const deleting = store().deleteNote('old-note');
    const pinning = store().setPlanPinned('old-plan', true);
    await Promise.resolve();
    store().reset();
    handlers.fetch = async () => ({ ...emptyPayload(), notes: [note({ id: 'new-note', body: 'New runtime' })] });
    await store().load();
    deleteGate.reject(new Error('offline'));
    pinGate.reject(new Error('offline'));
    expect(await deleting).toBe(false);
    expect(await pinning).toBe(false);
    expect(entry().notes.map((entry) => entry.id)).toEqual(['new-note']);
    expect(entry().plans).toEqual([]);
    expect(entry().error).toBeNull();
  });

  test('queued plan saves cannot use a new runtime or replace its cache', async () => {
    handlers.fetch = async () => ({ ...emptyPayload(), plans: [planLink()] });
    await store().load();
    const gate = deferred<{ plan: ContextPayload['plans'][number]; context: ContextPayload }>();
    handlers.create = () => gate.promise;
    const creating = store().createPlan({ title: 'Original', body: '' });
    await Promise.resolve();
    const queued = store().savePlan('p1', '# Queued text');
    store().reset();
    handlers.fetch = async () => ({ ...emptyPayload(), plans: [planLink({ title: 'New runtime' })] });
    await store().load();
    gate.resolve({ plan: planLink(), context: { ...emptyPayload(), plans: [planLink({ title: 'Old result' })] } });
    expect(await creating).not.toBeNull();
    expect(await queued).toBe(false);
    expect(calls.update).toBe(0);
    expect(entry().plans[0].title).toBe('New runtime');
  });

  test('a stale editor cannot start optimistic or remote writes on the active host', async () => {
    expect(await store().createNote({ body: 'Old input' }, 'another-runtime')).toBeNull();
    expect(await store().saveNoteBody('n1', 'Old input', 'another-runtime')).toBe(false);
    expect(await store().createPlan({ title: 'Old input', body: '' }, 'another-runtime')).toBeNull();
    expect(await store().savePlan('p1', '# Old input', 'another-runtime')).toBe(false);
    expect(calls.createNote + calls.updateNote + calls.create + calls.update).toBe(0);
  });
});

beforeEach(() => {
  store().reset();
  calls.fetch = 0;
  calls.saveTodos = 0;
  calls.writeTodo = 0;
  calls.createNote = 0;
  calls.updateNote = 0;
  calls.deleteNote = 0;
  calls.create = 0;
  calls.update = 0;
  calls.pinPlan = 0;
  calls.remove = 0;

  handlers.fetch = async () => emptyPayload();
  handlers.saveTodos = async (todos) => ({ notes: [], todos, plans: [] });
  handlers.createNote = async () => ({ note: note(), context: { notes: [note()], todos: [], plans: [] } });
  handlers.updateNote = async () => note();
  handlers.deleteNote = async () => emptyPayload();
  handlers.writeTodo = async () => emptyPayload();
  handlers.create = async () => ({ plan: planLink(), context: { notes: [], todos: [], plans: [planLink()] } });
  handlers.update = async () => ({ plan: planLink(), raw: '# A' });
  handlers.pinPlan = async () => planLink({ pinned: true });
  handlers.remove = async () => emptyPayload();
});

test('starts with nothing loaded', () => {
  expect(entry()).toEqual({ notes: [], todos: [], plans: [], plansLoaded: false, loaded: false, loading: false, error: null });
});

describe('load', () => {
  test('populates from the server', async () => {
    handlers.fetch = async () => ({
      notes: [note({ body: 'server note' })],
      todos: [{ id: 't1', text: 'a', completed: false, createdAt: 1 }],
      plans: [planLink()],
    });

    await store().load();

    expect(entry().notes.map((entryNote) => entryNote.body)).toEqual(['server note']);
    expect(entry().todos).toHaveLength(1);
    expect(entry().plans).toHaveLength(1);
    expect(entry().loaded).toBe(true);
    expect(entry().error).toBeNull();
  });

  test('knows the plans only from a read that returned them whole', async () => {
    await store().createNote({ body: 'first' });
    expect(entry().loaded).toBe(true);
    expect(entry().plansLoaded).toBe(false);

    handlers.fetch = async () => ({ notes: [], todos: [], plans: [], sharedPlansDir: null, sharedPlansError: 'project.json is invalid' });
    await store().load({ force: true });
    expect(entry().plansLoaded).toBe(false);

    handlers.fetch = async () => emptyPayload();
    await store().load({ force: true });
    expect(entry().plansLoaded).toBe(true);
  });

  test('does not refetch once loaded', async () => {
    await store().load();
    await store().load();
    expect(calls.fetch).toBe(1);
  });

  test('refetches when forced', async () => {
    await store().load();
    await store().load({ force: true });
    expect(calls.fetch).toBe(2);
  });

  test('a failed load preserves previously loaded data instead of clearing it', async () => {
    handlers.fetch = async () => ({ notes: [note({ body: 'kept' })], todos: [], plans: [] });
    await store().load();

    handlers.fetch = failWith('offline');
    await store().load({ force: true });

    expect(entry().notes.map((entryNote) => entryNote.body)).toEqual(['kept']);
    expect(entry().loaded).toBe(true);
    expect(entry().error).toBe('offline');
  });

  test('a first-load failure reports the error and stays unloaded', async () => {
    handlers.fetch = failWith('boom');

    await store().load();

    expect(entry().loaded).toBe(false);
    expect(entry().notes).toEqual([]);
    expect(entry().error).toBe('boom');
  });

  test('concurrent loads issue a single request', async () => {
    await Promise.all([store().load(), store().load(), store().load()]);
    expect(calls.fetch).toBe(1);
  });

  test('coalesces refreshes requested during a load into one authoritative trailing read', async () => {
    const gate = deferred<ContextPayload>();
    handlers.fetch = () => calls.fetch === 1
      ? gate.promise
      : Promise.resolve({ notes: [note({ body: 'peer change' })], todos: [], plans: [] });

    const initial = store().load();
    await Promise.resolve();
    const firstRefresh = store().load({ force: true });
    const secondRefresh = store().load({ force: true });
    gate.resolve(emptyPayload());
    await Promise.all([initial, firstRefresh, secondRefresh]);

    expect(entry().notes.map((item) => item.body)).toEqual(['peer change']);
    expect(calls.fetch).toBe(2);
  });

  test('a refresh cannot undo a local write that completed after the read began', async () => {
    handlers.fetch = async () => ({ notes: [note()], todos: [], plans: [] });
    await store().load();
    const gate = deferred<ContextPayload>();
    handlers.fetch = () => gate.promise;
    const refresh = store().load({ force: true });
    await Promise.resolve();
    handlers.updateNote = async () => note({ body: 'new local body', updatedAt: 2 });
    await store().saveNoteBody('n1', 'new local body');
    gate.resolve({ notes: [note()], todos: [], plans: [] });
    await refresh;

    expect(entry().notes[0].body).toBe('new local body');
  });

  test('a peer change during a local note save is read after that save settles', async () => {
    handlers.fetch = async () => ({ notes: [note()], todos: [], plans: [] });
    await store().load();
    const gate = deferred<NotePayload | null>();
    handlers.updateNote = () => gate.promise;
    const saving = store().saveNoteBody('n1', 'local edit');
    handlers.fetch = async () => ({
      notes: [note({ body: 'local edit' }), note({ id: 'peer', body: 'peer note' })],
      todos: [],
      plans: [],
    });
    const refresh = store().load({ force: true });
    await Promise.resolve();
    gate.resolve(note({ body: 'local edit' }));
    await Promise.all([saving, refresh]);

    expect(entry().notes.map((item) => item.body)).toEqual(['local edit', 'peer note']);
  });

  for (const failureOrder of ['before the read', 'after the read']) {
    test(`a local write failing ${failureOrder} cannot hide the peer snapshot`, async () => {
      handlers.fetch = async () => ({ notes: [note()], todos: [], plans: [] });
      await store().load();
      const reading = deferred<ContextPayload>();
      handlers.fetch = () => reading.promise;
      const refresh = store().load({ force: true });
      await Promise.resolve();
      const writing = deferred<NotePayload | null>();
      handlers.updateNote = () => writing.promise;
      const saving = store().saveNoteBody('n1', 'rejected local edit');
      await Promise.resolve();
      const peer = { notes: [note(), note({ id: 'peer', body: 'peer note' })], todos: [], plans: [] };
      handlers.fetch = async () => peer;
      if (failureOrder === 'after the read') {
        reading.resolve(peer);
        await Promise.resolve();
        await Promise.resolve();
      }
      writing.reject(new Error('save failed'));
      expect(await saving).toBe(false);
      if (failureOrder === 'before the read') reading.resolve(peer);
      await refresh;

      expect(entry().notes.map((item) => item.body)).toEqual(['body', 'peer note']);
    });
  }

  test('reset rejects an old runtime read', async () => {
    const gate = deferred<ContextPayload>();
    handlers.fetch = () => gate.promise;
    const obsolete = store().load();
    await Promise.resolve();
    store().reset();
    handlers.fetch = async () => ({ notes: [note({ body: 'new runtime' })], todos: [], plans: [] });
    await store().load();
    gate.resolve({ notes: [note({ body: 'old runtime' })], todos: [], plans: [] });
    await obsolete;

    expect(entry().notes[0].body).toBe('new runtime');
  });
});

describe('saveTodos', () => {
  test('a refused whole list reloads the list', async () => {
    const todo = { id: 'a', text: 'A', completed: false, createdAt: 1 };
    handlers.fetch = async () => ({ notes: [], todos: [todo], plans: [] });
    await store().load();
    handlers.fetch = async () => ({ notes: [], todos: [{ ...todo, id: 'agent' }, todo], plans: [] });
    handlers.saveTodos = failWith('The list changed; reload it');

    expect(await store().saveTodos([])).toBe(false);
    await store().load();
    expect(entry().todos.map((item) => item.id)).toEqual(['agent', 'a']);
  });

  test('applies optimistically before the request resolves', async () => {
    const gate = deferred<ContextPayload>();
    handlers.saveTodos = () => gate.promise;

    const pending = store().saveTodos([{ id: 't1', text: 'typed', completed: false, createdAt: 1 }]);
    expect(entry().todos).toHaveLength(1);

    gate.resolve({ notes: [], todos: [{ id: 't1', text: 'typed', completed: false, createdAt: 1 }], plans: [] });
    expect(await pending).toBe(true);
    expect(entry().todos).toHaveLength(1);
  });

  test('a refused clear-completed restores every todo with its plan links and reports the error', async () => {
    const done = { id: 'done', text: 'done', completed: true, createdAt: 1, planId: 'p1' };
    const next = { id: 'next', text: 'next', completed: false, createdAt: 2, planId: 'p1', dependsOn: ['done'] };
    await store().saveTodos([next, done]);
    handlers.saveTodos = failWith('A dependency must link two todos of the same plan');

    expect(await store().saveTodos([next])).toBe(false);
    expect(entry().todos).toEqual([next, done]);
    expect(entry().error).toBe('A dependency must link two todos of the same plan');
  });

  test('serializes concurrent writes in call order', async () => {
    const order: string[] = [];
    handlers.saveTodos = async (todos) => {
      const label = todos[0]?.text ?? 'empty';
      order.push(`start:${label}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`end:${label}`);
      return { notes: [], todos, plans: [] };
    };

    await Promise.all([
      store().saveTodos([{ id: '1', text: 'first', completed: false, createdAt: 1 }]),
      store().saveTodos([{ id: '2', text: 'second', completed: false, createdAt: 2 }]),
    ]);

    expect(order).toEqual(['start:first', 'end:first', 'start:second', 'end:second']);
  });

  test('a load resolving during an in-flight write does not clobber it', async () => {
    const gate = deferred<ContextPayload>();
    handlers.saveTodos = () => gate.promise;
    handlers.fetch = async () => ({
      notes: [note({ body: 'from server' })],
      todos: [{ id: 'stale', text: 'stale', completed: false, createdAt: 0 }],
      plans: [],
    });

    const pending = store().saveTodos([{ id: 'local', text: 'local', completed: false, createdAt: 1 }]);
    await store().load();

    expect(entry().todos.map((todo) => todo.id)).toEqual(['local']);
    // The same snapshot still delivers the fields the write did not touch.
    expect(entry().notes.map((entryNote) => entryNote.body)).toEqual(['from server']);

    gate.resolve({ notes: [], todos: [{ id: 'local', text: 'local', completed: false, createdAt: 1 }], plans: [] });
    await pending;
  });

  test('sends one todo when the change names it and shows the list the server committed', async () => {
    const mine = { id: 'mine', text: 'mine', completed: false, createdAt: 1 };
    const agents = { id: 'agent', text: 'from an agent', completed: false, createdAt: 2 };
    await store().saveTodos([mine]);
    const sent: ProjectTodoChange[] = [];
    const gate = deferred<ContextPayload>();
    handlers.writeTodo = (change) => {
      sent.push(change);
      return gate.promise;
    };

    const pending = store().saveTodos([{ ...mine, completed: true }], { kind: 'complete', id: 'mine', completed: true });
    expect(entry().todos).toEqual([{ ...mine, completed: true }]);

    gate.resolve({ notes: [], todos: [agents, { ...mine, completed: true }], plans: [] });
    expect(await pending).toBe(true);
    expect(sent).toEqual([{ kind: 'complete', id: 'mine', completed: true }]);
    expect(calls.saveTodos).toBe(1);
    expect(entry().todos.map((todo) => todo.id)).toEqual(['agent', 'mine']);
  });

  test('a todo someone already removed is no failure: the list is re-read', async () => {
    const mine = { id: 'mine', text: 'mine', completed: false, createdAt: 1 };
    await store().saveTodos([mine]);
    handlers.writeTodo = async () => null;
    handlers.fetch = async () => emptyPayload();
    const fetchesBefore = calls.fetch;

    expect(await store().saveTodos([{ ...mine, completed: true }], { kind: 'complete', id: 'mine', completed: true })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await store().load();

    expect(calls.fetch).toBeGreaterThan(fetchesBefore);
    expect(entry().todos).toEqual([]);
    expect(entry().error).toBeNull();
  });

  test('rolls a refused single-todo delete back like a whole-list one', async () => {
    const mine = { id: 'mine', text: 'mine', completed: false, createdAt: 1, planId: 'p1' };
    const later = { id: 'later', text: 'later', completed: false, createdAt: 2, planId: 'p1', dependsOn: ['mine'] };
    await store().saveTodos([mine, later]);
    handlers.writeTodo = failWith('A dependency must link two todos of the same plan');

    expect(await store().saveTodos([later], { kind: 'delete', id: 'mine' })).toBe(false);
    expect(entry().todos).toEqual([mine, later]);
    expect(entry().error).toBe('A dependency must link two todos of the same plan');
  });

  test('a missing todo edit is not reported as saved and refreshes the list', async () => {
    const mine = { id: 'mine', text: 'mine', completed: false, createdAt: 1 };
    await store().saveTodos([mine]);
    handlers.writeTodo = async () => null;
    handlers.fetch = async () => emptyPayload();
    expect(await store().saveTodos([{ ...mine, text: 'edited' }], { kind: 'edit', id: 'mine', text: 'edited' })).toBe(false);
    await store().load();
    expect(entry().todos).toEqual([]);
  });

  test('runtime reset rejects queued edits and late results cannot replace the new cache', async () => {
    const mine = { id: 'mine', text: 'mine', completed: false, createdAt: 1 };
    await store().saveTodos([mine]);
    const gate = deferred<ContextPayload>();
    const sent: ProjectTodoChange[] = [];
    handlers.writeTodo = change => { sent.push(change); return gate.promise; };
    const first = store().saveTodos([{ ...mine, text: 'first' }], { kind: 'edit', id: 'mine', text: 'first' });
    await Promise.resolve();
    const queued = store().saveTodos([{ ...mine, text: 'queued' }], { kind: 'edit', id: 'mine', text: 'queued' });
    store().reset();
    handlers.fetch = async () => ({ ...emptyPayload(), todos: [{ ...mine, text: 'New runtime' }] });
    await store().load();
    gate.resolve({ ...emptyPayload(), todos: [{ ...mine, text: 'first' }] });
    expect(await first).toBe(false);
    expect(await queued).toBe(false);
    expect(sent).toEqual([{ kind: 'edit', id: 'mine', text: 'first' }]);
    expect(entry().todos[0].text).toBe('New runtime');
  });
});

describe('notes', () => {
  test('createNote adopts the committed list', async () => {
    handlers.createNote = async () => ({
      note: note({ id: 'n9', body: 'fresh' }),
      context: { notes: [note({ id: 'n9', body: 'fresh' })], todos: [], plans: [] },
    });

    const created = await store().createNote({ body: 'fresh' });
    expect(created?.id).toBe('n9');
    expect(entry().notes.map((entryNote) => entryNote.id)).toEqual(['n9']);
  });

  test('createNote refuses a whitespace-only body without calling the server', async () => {
    expect(await store().createNote({ body: '   ' })).toBeNull();
    expect(calls.createNote).toBe(0);
  });

  test('createNote reports failure without inserting a placeholder row', async () => {
    handlers.createNote = failWith('no space');

    expect(await store().createNote({ body: 'x' })).toBeNull();
    expect(entry().notes).toEqual([]);
    expect(entry().error).toBe('no space');
  });

  test('saveNoteBody applies optimistically, keeps the plan link and commits the server copy', async () => {
    const linked = note({ planId: 'p1' });
    handlers.createNote = async () => ({ note: linked, context: { notes: [linked], todos: [], plans: [] } });
    await store().createNote({ body: 'before' });
    const gate = deferred<NotePayload | null>();
    handlers.updateNote = () => gate.promise;

    const pending = store().saveNoteBody('n1', 'after');
    expect(entry().notes[0]).toEqual({ ...linked, body: 'after' });

    gate.resolve({ ...linked, body: 'after', updatedAt: 9 });
    expect(await pending).toBe(true);
    expect(entry().notes[0]).toEqual({ ...linked, body: 'after', updatedAt: 9 });
  });

  test('saveNoteBody rolls back on failure', async () => {
    await store().createNote({ body: 'before' });
    handlers.updateNote = failWith('read only');

    expect(await store().saveNoteBody('n1', 'after')).toBe(false);
    expect(entry().notes[0].body).toBe('body');
    expect(entry().error).toBe('read only');
  });

  test('overlapping failed saves of one note restore the text the server holds', async () => {
    await store().createNote({ body: 'before' });
    handlers.updateNote = failWith('offline');

    const saves = [store().saveNoteBody('n1', 'first'), store().saveNoteBody('n1', 'second')];
    expect(await Promise.all(saves)).toEqual([false, false]);

    expect(entry().notes[0].body).toBe('body');
  });

  test('a save finishing after a runtime reset leaves the new runtime\'s rollback intact', async () => {
    await store().createNote({ body: 'before' });
    const oldSave = deferred<NotePayload | null>();
    handlers.updateNote = () => oldSave.promise;
    const stale = store().saveNoteBody('n1', 'old typing');

    store().reset();
    await store().createNote({ body: 'before' });
    const newSave = deferred<NotePayload | null>();
    handlers.updateNote = () => newSave.promise;
    const first = store().saveNoteBody('n1', 'first');
    oldSave.resolve(note({ body: 'old runtime' }));
    await stale;
    handlers.updateNote = failWith('offline');
    const second = store().saveNoteBody('n1', 'second');
    newSave.reject(new Error('offline'));

    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(entry().notes[0].body).toBe('body');
  });

  test('saveNoteBody drops a note the server reports as gone', async () => {
    await store().createNote({ body: 'before' });
    handlers.updateNote = async () => null;

    expect(await store().saveNoteBody('n1', 'after')).toBe(false);
    expect(entry().notes).toEqual([]);
  });

  test('setNotePinned applies optimistically', async () => {
    await store().createNote({ body: 'x' });
    const gate = deferred<NotePayload | null>();
    handlers.updateNote = () => gate.promise;

    const pending = store().setNotePinned('n1', true);
    expect(entry().notes[0].pinned).toBe(true);

    gate.resolve(note({ pinned: true }));
    expect(await pending).toBe(true);
  });

  test('setNotePinned rolls back on failure', async () => {
    await store().createNote({ body: 'x' });
    handlers.updateNote = failWith('locked');

    expect(await store().setNotePinned('n1', true)).toBe(false);
    expect(entry().notes[0].pinned).toBe(false);
  });

  test('deleteNote removes optimistically and restores on failure', async () => {
    await store().createNote({ body: 'x' });
    handlers.deleteNote = failWith('busy');

    expect(await store().deleteNote('n1')).toBe(false);
    expect(entry().notes.map((entryNote) => entryNote.id)).toEqual(['n1']);
    expect(entry().error).toBe('busy');
  });

  test('deleteNote commits the server list on success', async () => {
    await store().createNote({ body: 'x' });

    expect(await store().deleteNote('n1')).toBe(true);
    expect(entry().notes).toEqual([]);
  });
});

describe('plans', () => {
  test('createPlan commits the server context', async () => {
    const plan = await store().createPlan({ title: 'A', body: 'x' });

    expect(plan?.id).toBe('p1');
    expect(entry().plans.map((item) => item.id)).toEqual(['p1']);
  });

  test('createPlan reports failure without inserting a placeholder row', async () => {
    handlers.create = failWith('no space');

    expect(await store().createPlan({ title: 'A', body: 'x' })).toBeNull();
    expect(entry().plans).toEqual([]);
    expect(entry().error).toBe('no space');
  });

  test('deletePlan removes optimistically', async () => {
    await store().createPlan({ title: 'A', body: 'x' });

    const gate = deferred<ContextPayload>();
    handlers.remove = () => gate.promise;

    const pending = store().deletePlan('p1');
    expect(entry().plans).toEqual([]);

    gate.resolve(emptyPayload());
    expect(await pending).toBe(true);
  });

  test('savePlan folds the refreshed title back into the list', async () => {
    await store().createPlan({ title: 'A', body: 'x' });
    handlers.update = async () => ({ plan: planLink({ title: 'Renamed' }), raw: '# Renamed' });

    expect(await store().savePlan('p1', '# Renamed')).toBe(true);
    expect(entry().plans[0].title).toBe('Renamed');
  });

  test('savePlan drops a plan the server reports as gone', async () => {
    await store().createPlan({ title: 'A', body: 'x' });
    handlers.update = async () => null;

    expect(await store().savePlan('p1', '# X')).toBe(false);
    expect(entry().plans).toEqual([]);
  });

  test('savePlan keeps the row and reports the error when the request fails', async () => {
    await store().createPlan({ title: 'A', body: 'x' });
    handlers.update = failWith('read only');

    expect(await store().savePlan('p1', '# X')).toBe(false);
    expect(entry().plans.map((item) => item.id)).toEqual(['p1']);
    expect(entry().error).toBe('read only');
  });

  test('setPlanPinned applies optimistically and rolls back on failure', async () => {
    await store().createPlan({ title: 'A', body: 'x' });
    handlers.pinPlan = failWith('locked');

    expect(await store().setPlanPinned('p1', true)).toBe(false);
    expect(entry().plans[0].pinned).toBe(false);
    expect(entry().error).toBe('locked');
  });

  test('setPlanPinned commits the server copy', async () => {
    await store().createPlan({ title: 'A', body: 'x' });

    expect(await store().setPlanPinned('p1', true)).toBe(true);
    expect(entry().plans[0].pinned).toBe(true);
  });

  test('deletePlan restores the row when the request fails', async () => {
    await store().createPlan({ title: 'A', body: 'x' });
    handlers.remove = failWith('locked');

    expect(await store().deletePlan('p1')).toBe(false);
    expect(entry().plans.map((item) => item.id)).toEqual(['p1']);
    expect(entry().error).toBe('locked');
  });
});

describe('reset', () => {
  test('drops the cached knowledge', async () => {
    await store().load();
    expect(entry().loaded).toBe(true);

    store().reset();
    expect(entry().loaded).toBe(false);
  });
});
