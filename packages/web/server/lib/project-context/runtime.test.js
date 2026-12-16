import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fsPromises from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createProjectContextRuntime } from './runtime.js';
import { parsePlanMarkdown } from './stored-inputs.js';

let dataDir;
let knowledgeDirPath;
let runtime;
let idCounter;

const contextPath = () => path.join(knowledgeDirPath, 'context.json');
const plansDir = () => path.join(knowledgeDirPath, 'plans');

const writeJson = async (filePath, value) => {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
};

const readJson = async (filePath) => JSON.parse(await fsPromises.readFile(filePath, 'utf8'));

beforeEach(async () => {
  dataDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-project-context-'));
  knowledgeDirPath = path.join(dataDir, 'knowledge');
  idCounter = 0;
  runtime = createProjectContextRuntime({
    fsPromises,
    path,
    knowledgeDirPath,
    createId: () => `plan-${++idCounter}`,
  });
});

afterEach(async () => {
  await fsPromises.rm(dataDir, { recursive: true, force: true });
});

describe('atomic todo mutations', () => {
  test('returns actual created items and matching snapshots for concurrent identical text', async () => {
    const changes = [];
    const announcing = createProjectContextRuntime({
      fsPromises, path, knowledgeDirPath, createId: () => `todo-${++idCounter}`,
      onChanged: () => changes.push('changed'),
    });
    await announcing.saveTodos([{ id: 'completed', text: 'same', completed: true, createdAt: 1 }]);
    changes.length = 0;
    const [first, second, third] = await Promise.all([
      announcing.createTodo({ text: ' same ' }),
      announcing.createTodo({ text: 'same' }),
      announcing.createTodo({ text: 'same' }),
    ]);
    expect(first.todo).toEqual({ id: 'todo-1', text: 'same', completed: false, createdAt: expect.any(Number) });
    expect(first.context.todos).toEqual([first.todo, { id: 'completed', text: 'same', completed: true, createdAt: 1 }]);
    expect(second.context.todos.map((todo) => todo.id)).toEqual(['todo-1', 'todo-2', 'completed']);
    expect(third.todo.id).toBe('todo-3');
    expect(third.context.todos.map((todo) => todo.id)).toEqual(['todo-1', 'todo-2', 'todo-3', 'completed']);
    expect(third.context.todos.find((todo) => todo.id === third.todo.id)).toEqual(third.todo);
    expect((await announcing.readContext()).todos).toEqual(third.context.todos);
    expect(changes).toHaveLength(3);
  });

  test('a todo created as done goes to the end', async () => {
    await runtime.createTodo({ text: 'open' });
    const { todo, context } = await runtime.createTodo({ text: 'logged', completed: true });
    await runtime.createTodo({ text: 'next' });
    expect(todo.completed).toBe(true);
    expect(context.todos.at(-1)).toEqual(todo);
    expect((await runtime.readContext()).todos.map((entry) => entry.text)).toEqual(['open', 'next', 'logged']);
  });

  test('a failed or refused create writes nothing and announces nothing', async () => {
    const changes = [];
    const guarded = createProjectContextRuntime({
      fsPromises: { ...fsPromises, rename: async () => { throw new Error('commit failed'); } },
      path, knowledgeDirPath, createId: () => `todo-${++idCounter}`, onChanged: () => changes.push('changed'),
    });
    await expect(guarded.createTodo({ text: 'new' })).rejects.toThrow('commit failed');
    expect((await guarded.readContext()).todos).toEqual([]);
    expect(changes).toEqual([]);
    await expect(guarded.createTodo({ text: '' })).rejects.toMatchObject({ status: 400 });
    await runtime.saveTodos(Array.from({ length: 500 }, (_, index) => ({ id: `t${index}`, text: 'todo', createdAt: 1 })));
    await expect(guarded.createTodo({ text: 'overflow' })).rejects.toMatchObject({ status: 400 });
  });

  test('stores original completion, reopening and creation order while preserving peers', async () => {
    const initial = await runtime.saveTodos([
      { id: 'a', text: 'A', completed: false, createdAt: 1 },
      { id: 'b', text: 'B', completed: false, createdAt: 2 },
      { id: 'c', text: 'C', completed: true, createdAt: 3 },
      { id: 'd', text: 'D', completed: true, createdAt: 4 },
    ]);
    const completed = await runtime.updateTodo('a', { completed: true });
    expect(completed.todos.map((todo) => todo.id)).toEqual(['b', 'c', 'd', 'a']);
    expect((await runtime.updateTodo('c', { completed: true })).todos).toEqual(completed.todos);
    const edited = await runtime.updateTodo('c', { text: 'edited' });
    expect(edited.todos.map((todo) => todo.id)).toEqual(['b', 'c', 'd', 'a']);
    const reopened = await runtime.updateTodo('a', { text: 'reopened', completed: false });
    expect(reopened.todos.map((todo) => todo.id)).toEqual(['b', 'a', 'c', 'd']);
    await Promise.all([
      runtime.createTodo({ text: 'peer' }),
      runtime.updateTodo('d', { completed: false }),
    ]);
    const current = (await runtime.readContext()).todos;
    expect(current.map((todo) => todo.text)).toEqual(['B', 'reopened', 'peer', 'D', 'edited']);
    expect(current.find((todo) => todo.id === 'a')).toEqual({ ...initial.todos[0], text: 'reopened' });
    await runtime.updateTodo('c', { completed: false });
    const allOpen = await runtime.updateTodo('b', { completed: true });
    expect(allOpen.todos.at(-1).id).toBe('b');
    expect((await runtime.updateTodo('b', { completed: false })).todos.at(-1).id).toBe('b');
  });
  test('creates stable server ids, patches fields, reopens and deletes one item', async () => {
    const { todo: item } = await runtime.createTodo({ text: ' one ' });
    await runtime.createTodo({ text: 'two' });
    await runtime.updateTodo(item.id, { completed: true });
    const edited = await runtime.updateTodo(item.id, { text: 'edited' });
    expect(edited.todos.at(-1)).toEqual({ ...item, text: 'edited', completed: true });
    await runtime.updateTodo(item.id, { completed: false });
    const deleted = await runtime.deleteTodo(item.id);
    expect(deleted.todos.map((todo) => todo.text)).toEqual(['two']);
    expect((await runtime.readContext()).todos).toEqual(deleted.todos);
    await expect(runtime.updateTodo(item.id, { completed: true })).rejects.toMatchObject({ status: 404 });
    await expect(runtime.deleteTodo(item.id)).rejects.toMatchObject({ status: 404 });
  });

  test('serializes parallel creates and field patches without losing unrelated data', async () => {
    await runtime.createNote({ body: 'keep note', source: 'agent', origin: { sessionId: 'ses_1' } });
    await Promise.all(Array.from({ length: 20 }, (_, index) => runtime.createTodo({ text: `todo ${index}` })));
    const before = await runtime.readContext();
    const id = before.todos[0].id;
    await Promise.all([
      runtime.updateTodo(id, { text: 'edited' }),
      runtime.updateTodo(id, { completed: true }),
      runtime.deleteTodo(before.todos[1].id),
    ]);
    const after = await runtime.readContext();
    expect(after.todos).toHaveLength(19);
    expect(after.todos.at(-1)).toEqual({ ...before.todos[0], text: 'edited', completed: true });
    expect(after.notes).toEqual(before.notes);
  });

  test('rejects invalid items and capacity overflow', async () => {
    for (const text of ['', '   ', 12, 'x'.repeat(1001)]) {
      await expect(runtime.createTodo({ text })).rejects.toMatchObject({ status: 400 });
    }
    await expect(runtime.updateTodo('x', {})).rejects.toMatchObject({ status: 400 });
    await expect(runtime.updateTodo('x', { completed: 'yes' })).rejects.toMatchObject({ status: 400 });
    await runtime.saveTodos(Array.from({ length: 500 }, (_, index) => ({ id: `t${index}`, text: 'todo', createdAt: 1 })));
    await expect(runtime.createTodo({ text: 'overflow' }))
      .rejects.toMatchObject({ status: 400, message: 'Knowledge can hold at most 500 todos' });
    expect((await runtime.readContext()).todos).toHaveLength(500);
  });

  test('failed commits and malformed reads emit no change', async () => {
    const changes = [];
    let failRename = false;
    const guarded = createProjectContextRuntime({
      fsPromises: { ...fsPromises, rename: async (...args) => {
        if (failRename) throw new Error('commit failed');
        return fsPromises.rename(...args);
      } },
      path, knowledgeDirPath, createId: () => 'todo-1', onChanged: () => changes.push('changed'),
    });
    const { context: initial } = await guarded.createTodo({ text: 'keep' });
    changes.length = 0;
    failRename = true;
    await expect(guarded.updateTodo('todo-1', { completed: true })).rejects.toThrow('commit failed');
    expect((await guarded.readContext()).todos).toEqual(initial.todos);
    await fsPromises.writeFile(contextPath(), '{ malformed', 'utf8');
    await expect(guarded.createTodo({ text: 'new' })).rejects.toThrow('malformed');
    expect(changes).toEqual([]);
  });
});

describe('conditional plan updates', () => {
  test('refuses capacity overflow before creating a file', async () => {
    await writeJson(contextPath(), { version: 2, notes: [], todos: [],
      plans: Array.from({ length: 500 }, (_, index) => ({ id: `p${index}`, file: `${index}.md`, title: 'Plan', createdAt: 1 })) });
    await expect(runtime.createPlan({ title: 'overflow', body: 'new' }))
      .rejects.toMatchObject({ status: 400, message: 'Knowledge can hold at most 500 plans' });
    expect((await readJson(contextPath())).plans).toHaveLength(500);
    await expect(fsPromises.access(plansDir())).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('preserves raw markdown and legacy calls; rejects stale replacement', async () => {
    const { plan } = await runtime.createPlan({ title: 'A', body: 'original' });
    const original = await runtime.readPlan(plan.id);
    const raw = '# B\r\n\r\n  keep formatting\n';
    await runtime.updatePlan(plan.id, { raw }, { expectedRaw: original.raw });
    await expect(runtime.updatePlan(plan.id, { raw: '# stale' }, { expectedRaw: original.raw })).rejects.toMatchObject({ status: 409 });
    expect((await runtime.readPlan(plan.id)).raw).toBe(raw);
    await runtime.updatePlan(plan.id, { raw: '# Legacy\n' });
    expect((await runtime.readPlan(plan.id)).raw).toBe('# Legacy\n');
  });

  test('checks the raw text under the lock and does not announce a conflict', async () => {
    const changes = [];
    const announcing = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath, onChanged: () => changes.push('changed') });
    const { plan } = await announcing.createPlan({ title: 'Team', body: '' });
    const { raw } = await announcing.readPlan(plan.id);
    changes.length = 0;
    const results = await Promise.allSettled([
      announcing.updatePlan(plan.id, { raw: '# First\n' }, { expectedRaw: raw }),
      announcing.updatePlan(plan.id, { raw: '# Second\n' }, { expectedRaw: raw }),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({ status: 'rejected', reason: { status: 409 } });
    expect((await announcing.readPlan(plan.id)).raw).toBe('# First\n');
    expect(changes).toHaveLength(1);
  });
});

test('personal import preserves note ids, times, and provenance and refuses stale writes', async () => {
  const note = { id: 'preserved', body: 'A note', source: 'selection', createdAt: 10, updatedAt: 20, pinned: false, origin: { sessionId: 'original' } };
  const insert = (current) => current === null;
  expect(await runtime.importPersonalEntry('notes', note.id, note, insert)).toBe('applied');
  expect(await runtime.importPersonalEntry('notes', note.id, null, insert)).toBe('changed');
  expect(await runtime.readPersonalEntries('notes')).toEqual([note]);
});

test('a failed plan manifest import restores the previous markdown and publishes nothing', async () => {
  const { plan } = await runtime.createPlan({ title: 'Original', body: 'Body' });
  const original = await runtime.readPersonalPlan(plan.id);
  const changes = [];
  const refusing = createProjectContextRuntime({
    fsPromises: {
      ...fsPromises,
      rename: async (from, to) => {
        if (to.endsWith('context.json')) throw new Error('test manifest write refused');
        return fsPromises.rename(from, to);
      },
    },
    path, knowledgeDirPath,
  });
  const stop = refusing.subscribe((hint) => changes.push(hint));
  await expect(refusing.importPersonalPlan(plan.id, { plan: { ...original.plan, pinned: true }, raw: '# New text' },
    (current) => current?.raw === original.raw)).rejects.toThrow('test manifest write refused');
  expect(await runtime.readPersonalPlan(plan.id)).toEqual(original);
  stop();
  expect(changes).toEqual([]);
});

describe('readContext', () => {
  test('missing file is authoritative empty', async () => {
    expect(await runtime.readContext()).toEqual({ version: 2, notes: [], todos: [], plans: [] });
  });

  test('malformed stored context fails instead of reading as empty', async () => {
    await fsPromises.mkdir(path.dirname(contextPath()), { recursive: true });
    await fsPromises.writeFile(contextPath(), '{ not json', 'utf8');
    await expect(runtime.readContext()).rejects.toThrow('Stored knowledge is malformed');
  });

  test('drops malformed todo and plan entries without failing the read', async () => {
    await writeJson(contextPath(), {
      version: 2,
      notes: [{ id: 'n1', body: 'kept', createdAt: 1, updatedAt: 1, source: 'manual' }],
      todos: [{ id: 'a', text: 'ok', completed: false, createdAt: 1 }, { id: '', text: 'no id' }, { text: 'no id' }],
      plans: [
        { id: 'p1', file: 'a.md', title: 'A', createdAt: 2 },
        { id: 'p2', file: '../escape.md', title: 'Bad', createdAt: 3 },
        { id: 'p3', file: 'no-extension', createdAt: 4 },
      ],
    });

    const context = await runtime.readContext();
    expect(context.notes.map((note) => note.body)).toEqual(['kept']);
    expect(context.todos.map((todo) => todo.id)).toEqual(['a']);
    expect(context.plans.map((plan) => plan.id)).toEqual(['p1']);
  });

  test('clamps a note body to the maximum length', async () => {
    await writeJson(contextPath(), {
      version: 2,
      notes: [{ id: 'n1', body: 'x'.repeat(5000), createdAt: 1, updatedAt: 1 }],
      todos: [],
      plans: [],
    });
    expect((await runtime.readContext()).notes[0].body).toHaveLength(3000);
  });

  test('converts a version 1 string note into a single entry', async () => {
    await writeJson(contextPath(), { version: 1, notes: 'legacy blob', todos: [], plans: [] });

    const notes = (await runtime.readContext()).notes;
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toBe('legacy blob');
    expect(notes[0].source).toBe('manual');
    expect(notes[0].pinned).toBe(false);
  });

  test('an empty version 1 string converts to no notes at all', async () => {
    await writeJson(contextPath(), { version: 1, notes: '   ', todos: [], plans: [] });
    expect((await runtime.readContext()).notes).toEqual([]);
  });

  test('newest note is listed first', async () => {
    await writeJson(contextPath(), {
      version: 2,
      notes: [
        { id: 'old', body: 'old', createdAt: 1, updatedAt: 1 },
        { id: 'new', body: 'new', createdAt: 9, updatedAt: 9 },
      ],
      todos: [],
      plans: [],
    });
    expect((await runtime.readContext()).notes.map((note) => note.id)).toEqual(['new', 'old']);
  });
});

describe('todos', () => {
  test('round-trips through disk', async () => {
    await runtime.saveTodos([{ id: 't1', text: 'do it', completed: false, createdAt: 1 }]);

    expect((await runtime.readContext()).todos).toEqual([
      { id: 't1', text: 'do it', completed: false, createdAt: 1 },
    ]);
  });

  test('preserves notes and plans it does not write', async () => {
    const { note } = await runtime.createNote({ body: 'keep me' });
    const { plan } = await runtime.createPlan({ title: 'Keep me', body: 'x' });

    await runtime.saveTodos([{ id: 't1', text: 'todo', createdAt: 1 }]);

    const context = await runtime.readContext();
    expect(context.notes.map((entry) => entry.id)).toEqual([note.id]);
    expect(context.plans.map((entry) => entry.id)).toEqual([plan.id]);
  });

  test('clamps oversized todo text', async () => {
    await runtime.saveTodos([{ id: 't1', text: 'z'.repeat(1500), createdAt: 1 }]);
    expect((await runtime.readContext()).todos[0].text).toHaveLength(1000);
  });
});

describe('committed changes', () => {
  test('announces only after note and todo changes reach disk', async () => {
    const changes = [];
    const announcing = createProjectContextRuntime({
      fsPromises,
      path,
      knowledgeDirPath,
      createId: () => `note-${++idCounter}`,
      onChanged: () => {
        changes.push(JSON.parse(readFileSync(announcing.contextPath, 'utf8')));
      },
    });
    await announcing.readContext();
    expect(changes).toEqual([]);
    const { note } = await announcing.createNote({ body: 'peer note' });
    expect(changes).toHaveLength(1);
    expect(changes[0].notes[0].body).toBe('peer note');

    await announcing.updateNote(note.id, { body: 'peer edit' });
    await announcing.saveTodos([{ id: 't1', text: 'peer todo', completed: true, createdAt: 1 }]);
    expect(changes).toHaveLength(3);
    expect(changes[1].notes[0].body).toBe('peer edit');
    expect(changes[2].todos[0].completed).toBe(true);

    await announcing.deleteNote(note.id);
    expect(changes.at(-1).notes).toEqual([]);
    const count = changes.length;
    await announcing.deleteNote('missing');
    await expect(announcing.createNote({ body: ' ' })).rejects.toThrow('body is required');
    expect(changes).toHaveLength(count);
  });

  test('a failed atomic write does not announce or replace the last committed context', async () => {
    await runtime.createNote({ body: 'kept' });
    const changes = [];
    const failing = createProjectContextRuntime({
      fsPromises: { ...fsPromises, rename: async () => { throw new Error('disk full'); } },
      path,
      knowledgeDirPath,
      onChanged: () => changes.push('changed'),
    });
    await expect(failing.saveTodos([{ id: 't1', text: 'not saved' }])).rejects.toThrow('disk full');
    expect(changes).toEqual([]);
    const context = await runtime.readContext();
    expect(context.notes[0].body).toBe('kept');
    expect(context.todos).toEqual([]);
  });
});

describe('notes', () => {
  test('serializes conditional writers in both directions without stale writes or events', async () => {
    const changes = [];
    const announcing = createProjectContextRuntime({
      fsPromises, path, knowledgeDirPath, createId: () => `note-${++idCounter}`,
      onChanged: () => changes.push('changed'),
    });
    for (const [first, second] of [['agent', 'ui'], ['ui', 'agent']]) {
      const { note } = await announcing.createNote({ body: 'original' });
      const peer = await announcing.createNote({ body: 'peer' });
      await announcing.createTodo({ text: 'peer todo' });
      changes.length = 0;
      const results = await Promise.allSettled([
        announcing.updateNote(note.id, { body: first }, { expectedBody: note.body }),
        announcing.updateNote(note.id, { body: second }, { expectedBody: note.body }),
      ]);
      expect(results[0].status).toBe('fulfilled');
      expect(results[1]).toMatchObject({ status: 'rejected', reason: { status: 409 } });
      expect(changes).toHaveLength(1);
      const committed = await fsPromises.readFile(contextPath(), 'utf8');
      await expect(announcing.updateNote(note.id, { pinned: true }, { expectedBody: 'original' }))
        .rejects.toMatchObject({ status: 409 });
      expect(await fsPromises.readFile(contextPath(), 'utf8')).toBe(committed);
      expect(changes).toHaveLength(1);
      const current = await announcing.readContext();
      expect(current.notes.find((entry) => entry.id === note.id).body).toBe(first);
      expect(current.notes.find((entry) => entry.id === peer.note.id)).toEqual(peer.note);
      expect(current.todos.some((todo) => todo.text === 'peer todo')).toBe(true);
    }
  });

  test('checks exact bodies and preserves matching, legacy, missing and invalid patch behavior', async () => {
    const { note } = await runtime.createNote({ body: 'original' });
    await expect(runtime.updateNote(note.id, { body: 'new' }, { expectedBody: ' original ' }))
      .rejects.toMatchObject({ status: 409 });
    for (const expectedBody of [null, 1, false, {}]) {
      await expect(runtime.updateNote(note.id, { body: 'new' }, { expectedBody }))
        .rejects.toMatchObject({ status: 400 });
    }
    await expect(runtime.updateNote('', { body: 'new' }, { expectedBody: note.body }))
      .rejects.toThrow('noteId is required');
    await expect(runtime.updateNote(note.id, {}, { expectedBody: note.body }))
      .rejects.toThrow('body, pinned or planId is required');
    await expect(runtime.updateNote(note.id, { body: ' ' }, { expectedBody: note.body }))
      .rejects.toThrow('body is required');
    expect(await runtime.updateNote('gone', { body: 'new' }, { expectedBody: note.body })).toBeNull();
    const pinned = await runtime.updateNote(note.id, { pinned: true }, { expectedBody: note.body });
    expect(pinned.note.updatedAt).toBe(note.updatedAt);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const same = await runtime.updateNote(note.id, { body: note.body }, { expectedBody: note.body });
    expect(same.note.body).toBe(note.body);
    expect(same.note.updatedAt).toBeGreaterThan(note.updatedAt);
    expect(same.note.pinned).toBe(true);
    const clamped = await runtime.updateNote(note.id, { body: 'x'.repeat(4000) }, { expectedBody: note.body });
    expect(clamped.note.body).toHaveLength(3000);
    expect((await runtime.updateNote(note.id, { body: 'legacy' })).note.body).toBe('legacy');
  });

  test('conditional same-body writes announce but missing, malformed and failed writes do not', async () => {
    const changes = [];
    let failRename = false;
    const guarded = createProjectContextRuntime({
      fsPromises: { ...fsPromises, rename: async (...args) => {
        if (failRename) throw new Error('commit failed');
        return fsPromises.rename(...args);
      } },
      path, knowledgeDirPath, createId: () => 'n1', onChanged: () => changes.push('changed'),
    });
    const { note } = await guarded.createNote({ body: 'keep' });
    changes.length = 0;
    await guarded.updateNote(note.id, { body: 'keep' }, { expectedBody: 'keep' });
    expect(changes).toHaveLength(1);
    changes.length = 0;
    expect(await guarded.updateNote('gone', { body: 'new' }, { expectedBody: 'keep' })).toBeNull();
    const committed = await fsPromises.readFile(contextPath(), 'utf8');
    failRename = true;
    await expect(guarded.updateNote(note.id, { body: 'new' }, { expectedBody: 'keep' }))
      .rejects.toThrow('commit failed');
    expect(await fsPromises.readFile(contextPath(), 'utf8')).toBe(committed);
    await fsPromises.writeFile(contextPath(), '{ malformed', 'utf8');
    await expect(guarded.updateNote(note.id, { body: 'new' }, { expectedBody: 'keep' }))
      .rejects.toThrow('malformed');
    expect(changes).toEqual([]);
  });

  test('create returns the stored note and prepends it', async () => {
    const first = await runtime.createNote({ body: 'first' });
    const second = await runtime.createNote({ body: 'second' });

    expect(first.note.source).toBe('manual');
    expect(first.note.pinned).toBe(false);
    expect(second.context.notes.map((note) => note.body)).toEqual(['second', 'first']);
  });

  test('create records provenance for a note distilled from a chat selection', async () => {
    const { note } = await runtime.createNote({
      body: 'insight',
      source: 'selection',
      origin: { sessionId: 'ses_1', messageId: 'msg_1' },
    });

    expect(note.source).toBe('selection');
    expect(note.origin).toEqual({ sessionId: 'ses_1', messageId: 'msg_1' });
  });

  test('create drops an origin with no session', async () => {
    const { note } = await runtime.createNote({ body: 'x', origin: { messageId: 'msg_1' } });
    expect(note.origin).toBeUndefined();
  });

  test('create rejects an empty body', async () => {
    await expect(runtime.createNote({ body: '   ' })).rejects.toThrow('body is required');
  });

  test('create clamps an oversized body', async () => {
    const { note } = await runtime.createNote({ body: 'y'.repeat(4000) });
    expect(note.body).toHaveLength(3000);
  });

  test('update patches the body and bumps updatedAt without touching createdAt', async () => {
    const { note } = await runtime.createNote({ body: 'before' });
    await new Promise((resolve) => setTimeout(resolve, 2));

    const result = await runtime.updateNote(note.id, { body: 'after' });
    expect(result.note.body).toBe('after');
    expect(result.note.createdAt).toBe(note.createdAt);
    expect(result.note.updatedAt).toBeGreaterThan(note.updatedAt);
  });

  test('pinning alone leaves the body and updatedAt untouched', async () => {
    const { note } = await runtime.createNote({ body: 'body' });

    const result = await runtime.updateNote(note.id, { pinned: true });
    expect(result.note.pinned).toBe(true);
    expect(result.note.body).toBe('body');
    expect(result.note.updatedAt).toBe(note.updatedAt);
  });

  test('update rejects an empty patch', async () => {
    const { note } = await runtime.createNote({ body: 'body' });
    await expect(runtime.updateNote(note.id, {})).rejects.toThrow('body, pinned or planId is required');
  });

  test('update rejects blanking the body', async () => {
    const { note } = await runtime.createNote({ body: 'body' });
    await expect(runtime.updateNote(note.id, { body: '  ' })).rejects.toThrow('body is required');
  });

  test('update returns null for an unknown note', async () => {
    expect(await runtime.updateNote('missing', { body: 'x' })).toBeNull();
  });

  test('delete removes only the requested note', async () => {
    const keep = await runtime.createNote({ body: 'keep' });
    const drop = await runtime.createNote({ body: 'drop' });

    const result = await runtime.deleteNote(drop.note.id);
    expect(result.deleted).toBe(true);
    expect(result.context.notes.map((note) => note.id)).toEqual([keep.note.id]);
  });

  test('deleting an unknown note reports no deletion', async () => {
    const result = await runtime.deleteNote('missing');
    expect(result.deleted).toBe(false);
  });

  test('refuses to grow past the note limit', async () => {
    const notes = Array.from({ length: 200 }, (_unused, index) => ({
      id: `n${index}`,
      body: `note ${index}`,
      createdAt: index,
      updatedAt: index,
    }));
    await writeJson(contextPath(), { version: 2, notes, todos: [], plans: [] });

    await expect(runtime.createNote({ body: 'one too many' })).rejects.toThrow('Knowledge can hold at most 200 notes');
  });

  test('concurrent creates all survive', async () => {
    await Promise.all([
      runtime.createNote({ body: 'a' }),
      runtime.createNote({ body: 'b' }),
      runtime.createNote({ body: 'c' }),
    ]);

    const bodies = (await runtime.readContext()).notes.map((note) => note.body);
    expect(bodies.sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('plans', () => {
  test('create writes markdown and returns a readable plan', async () => {
    const { plan } = await runtime.createPlan({ title: 'My Plan', body: 'step one' });
    expect(plan.file).toMatch(/^\d+-my-plan\.md$/);

    const read = await runtime.readPlan(plan.id);
    expect(read.title).toBe('My Plan');
    expect(read.body).toBe('step one');
    expect(read.raw).toBe('# My Plan\n\nstep one');
    // Where the file lives, so a comment on the plan can point an agent at it.
    expect(read.path).toBe(path.join(plansDir(), plan.file));
  });

  test('newest plan is listed first', async () => {
    const first = await runtime.createPlan({ title: 'First', body: 'a' });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = await runtime.createPlan({ title: 'Second', body: 'b' });

    const context = await runtime.readContext();
    expect(context.plans.map((entry) => entry.id)).toEqual([second.plan.id, first.plan.id]);
  });

  test('reading an unknown plan returns null rather than throwing', async () => {
    expect(await runtime.readPlan('nope')).toBeNull();
  });

  test('reading a plan whose markdown was deleted returns null', async () => {
    const { plan } = await runtime.createPlan({ title: 'Doomed', body: 'x' });
    await fsPromises.rm(path.join(plansDir(), plan.file));

    expect(await runtime.readPlan(plan.id)).toBeNull();
  });

  test('a plan file replaced by a symbolic link is neither read nor written through', async () => {
    const outside = path.join(dataDir, 'outside.md');
    const secret = '# Private\n\n## Steps\n- [x] kept\n';
    await fsPromises.writeFile(outside, secret);
    const { plan } = await runtime.createPlan({ title: 'Linked', body: '' });
    const file = path.join(plansDir(), plan.file);
    await fsPromises.rm(file);
    await fsPromises.symlink(outside, file);

    expect(await runtime.readPlan(plan.id)).toBeNull();
    expect(await runtime.updatePlan(plan.id, { raw: '# Overwritten\n' })).toBeNull();
    const context = await runtime.readContext();
    expect(context.plans.map((entry) => entry.id)).toEqual([plan.id]);
    expect(context.plans[0]).not.toHaveProperty('progress');
    expect(await fsPromises.readFile(outside, 'utf8')).toBe(secret);
  });

  test('delete removes both the entry and the markdown', async () => {
    const { plan } = await runtime.createPlan({ title: 'Bye', body: 'x' });

    const result = await runtime.deletePlan(plan.id);
    expect(result.deleted).toBe(true);
    expect(result.context.plans).toEqual([]);
    await expect(fsPromises.access(path.join(plansDir(), plan.file))).rejects.toThrow();
  });

  test('deleting an unknown plan reports no deletion and keeps state', async () => {
    const { plan } = await runtime.createPlan({ title: 'Stay', body: 'x' });

    const result = await runtime.deletePlan('missing');
    expect(result.deleted).toBe(false);
    expect(result.context.plans.map((entry) => entry.id)).toEqual([plan.id]);
  });

  test('plans created in the same millisecond do not collide on a file name', async () => {
    const created = await Promise.all([
      runtime.createPlan({ title: 'Same', body: 'a' }),
      runtime.createPlan({ title: 'Same', body: 'b' }),
    ]);

    const files = new Set(created.map((entry) => entry.plan.file));
    expect(files.size).toBe(2);
    const context = await runtime.readContext();
    expect(context.plans).toHaveLength(2);
  });

  test('update rewrites the markdown verbatim and re-derives the manifest title', async () => {
    const { plan } = await runtime.createPlan({ title: 'Old', body: 'first' });

    const result = await runtime.updatePlan(plan.id, { raw: '# New title\n\n- step\n- step two\n' });
    expect(result.plan.title).toBe('New title');
    expect(result.plan.file).toBe(plan.file);

    expect(await fsPromises.readFile(path.join(plansDir(), plan.file), 'utf8')).toBe('# New title\n\n- step\n- step two\n');
    expect((await runtime.readContext()).plans[0].title).toBe('New title');
  });

  test('update keeps the file name when the title changes', async () => {
    const { plan } = await runtime.createPlan({ title: 'Original', body: 'x' });

    await runtime.updatePlan(plan.id, { raw: '# Totally different\n\nx' });

    const context = await runtime.readContext();
    expect(context.plans[0].file).toBe(plan.file);
    expect(context.plans).toHaveLength(1);
  });

  test('update returns null for an unknown plan without writing anything', async () => {
    expect(await runtime.updatePlan('missing', { raw: '# X' })).toBeNull();
    await expect(fsPromises.readdir(plansDir())).rejects.toThrow();
  });

  test('update refuses to recreate markdown deleted underneath it', async () => {
    const { plan } = await runtime.createPlan({ title: 'Gone', body: 'x' });
    await fsPromises.rm(path.join(plansDir(), plan.file));

    expect(await runtime.updatePlan(plan.id, { raw: '# Resurrected' })).toBeNull();
    await expect(fsPromises.access(path.join(plansDir(), plan.file))).rejects.toThrow();
  });

  test('update rejects a non-string payload', async () => {
    const { plan } = await runtime.createPlan({ title: 'A', body: 'x' });
    await expect(runtime.updatePlan(plan.id, {})).rejects.toThrow('raw is required');
  });

  test('update does not disturb notes or todos', async () => {
    await runtime.createNote({ body: 'keep me' });
    await runtime.saveTodos([{ id: 't1', text: 'keep', completed: false, createdAt: 1 }]);
    const { plan } = await runtime.createPlan({ title: 'A', body: 'x' });

    await runtime.updatePlan(plan.id, { raw: '# B\n\ny' });

    const context = await runtime.readContext();
    expect(context.notes.map((note) => note.body)).toEqual(['keep me']);
    expect(context.todos).toHaveLength(1);
  });

  test('pinning a plan leaves its title and file alone', async () => {
    const { plan } = await runtime.createPlan({ title: 'Pin me', body: 'x' });

    const result = await runtime.setPlanPinned(plan.id, true);
    expect(result.plan).toEqual({ ...plan, pinned: true });
    expect((await runtime.readContext()).plans[0].pinned).toBe(true);
  });

  test('pinning an unknown plan returns null', async () => {
    expect(await runtime.setPlanPinned('missing', true)).toBeNull();
  });

  test('editing a plan preserves its pin state', async () => {
    const { plan } = await runtime.createPlan({ title: 'A', body: 'x' });
    await runtime.setPlanPinned(plan.id, true);

    const result = await runtime.updatePlan(plan.id, { raw: '# B\n\ny' });
    expect(result.plan.pinned).toBe(true);
  });

  test('an untitled body still produces a titled markdown file', async () => {
    const { plan } = await runtime.createPlan({ title: '', body: '' });
    const read = await runtime.readPlan(plan.id);
    expect(read.title).toBe('Plan');
    expect(read.body).toBe('');
  });
});

describe('parsePlanMarkdown', () => {
  test('reads the leading heading as the title', () => {
    expect(parsePlanMarkdown('# Title\n\nbody')).toEqual({ title: 'Title', body: 'body' });
  });

  test('falls back to the first non-empty line', () => {
    expect(parsePlanMarkdown('\n\njust text\nmore')).toEqual({ title: 'just text', body: 'just text\nmore' });
  });

  test('normalizes CRLF input', () => {
    expect(parsePlanMarkdown('# Title\r\n\r\nbody')).toEqual({ title: 'Title', body: 'body' });
  });

  test('empty input yields the default title', () => {
    expect(parsePlanMarkdown('')).toEqual({ title: 'Plan', body: '' });
  });
});

describe('plan progress and session', () => {
  test('the list carries each plan\'s step counts, and a change to the file shows on the next read', async () => {
    const { plan } = await runtime.createPlan({ title: 'Ship', body: '## Steps\n- [ ] one\n- [ ] two' });
    const { plan: loose } = await runtime.createPlan({ title: 'Loose', body: 'no checklist' });
    expect(plan.progress).toEqual({ done: 0, total: 2 });

    // An agent ticks a step with its own file tools, outside the API.
    const file = path.join(plansDir(), (await readJson(contextPath())).plans.find((entry) => entry.id === plan.id).file);
    await fsPromises.writeFile(file, '# Ship\n\n## Steps\n- [x] one\n- [ ] two\n');

    const context = await runtime.readContext();
    expect(context.plans.find((entry) => entry.id === plan.id).progress).toEqual({ done: 1, total: 2 });
    expect(context.plans.find((entry) => entry.id === loose.id)).not.toHaveProperty('progress');
  });

  test('a plan whose file is missing still lists, without progress', async () => {
    const { plan } = await runtime.createPlan({ title: 'Gone', body: '## Steps\n- [ ] one' });
    await fsPromises.rm(plansDir(), { recursive: true, force: true });
    const listed = (await runtime.readContext()).plans.find((entry) => entry.id === plan.id);
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty('progress');
  });

  test('a plan remembers the session it was sent to until it is deleted', async () => {
    const { plan } = await runtime.createPlan({ title: 'Ship', body: 'x' });
    const linked = await runtime.setPlanSession(plan.id, { sessionId: 'ses_1' });
    expect(linked.plan.session).toEqual({ sessionId: 'ses_1', linkedAt: expect.any(Number) });

    await runtime.setPlanSession(plan.id, { sessionId: 'ses_2' });
    const pinned = await runtime.setPlanPinned(plan.id, true);
    expect(pinned.plan.session.sessionId).toBe('ses_2');

    await runtime.deletePlan(plan.id);
    expect((await readJson(contextPath())).planSessions).toEqual({});
  });

  test('linking an unknown plan changes nothing, and a session id is required', async () => {
    expect(await runtime.setPlanSession('missing', { sessionId: 'ses_1' })).toBeNull();
    const { plan } = await runtime.createPlan({ title: 'Ship', body: 'x' });
    await expect(runtime.setPlanSession(plan.id, {})).rejects.toMatchObject({ status: 400 });
  });
});

describe('plan links and todo dependencies', () => {
  let changes;
  let linked;
  let planId;
  let otherPlanId;

  beforeEach(async () => {
    changes = [];
    linked = createProjectContextRuntime({
      fsPromises, path, knowledgeDirPath, createId: () => `id-${++idCounter}`,
      onChanged: () => changes.push('changed'),
    });
    planId = (await linked.createPlan({ title: 'Ship', body: 'x' })).plan.id;
    otherPlanId = (await linked.createPlan({ title: 'Other', body: 'x' })).plan.id;
  });

  /** Runs a refused mutation and checks that nothing was written or announced. */
  const expectRefused = async (mutation, status) => {
    const before = await fsPromises.readFile(contextPath(), 'utf8');
    changes.length = 0;
    await expect(mutation()).rejects.toMatchObject({ status });
    expect(await fsPromises.readFile(contextPath(), 'utf8')).toBe(before);
    expect(changes).toEqual([]);
  };

  test('links survive a reload, omitted fields are kept, null and [] clear them', async () => {
    const { note } = await linked.createNote({ body: 'context', planId });
    await linked.createTodo({ id: 'a', text: 'A', planId });
    await linked.createTodo({ id: 'b', text: 'B', planId, dependsOn: ['a', 'a'] });
    await linked.updateTodo('b', { text: 'B2', completed: true });
    await linked.updateNote(note.id, { body: 'edited' });

    const reloaded = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath });
    const context = await reloaded.readContext();
    expect(context.notes[0]).toMatchObject({ body: 'edited', planId });
    expect(context.todos.find((todo) => todo.id === 'b')).toMatchObject({ text: 'B2', completed: true, planId, dependsOn: ['a'] });

    const cleared = await linked.updateTodo('b', { dependsOn: [] });
    expect(cleared.todos.find((todo) => todo.id === 'b')).not.toHaveProperty('dependsOn');
    expect((await linked.updateTodo('b', { planId: null })).todos.find((todo) => todo.id === 'b')).not.toHaveProperty('planId');
    expect((await linked.updateNote(note.id, { planId: null })).note).not.toHaveProperty('planId');
    await expectRefused(() => linked.updateTodo('a', { planId: '' }), 400);
    await expectRefused(() => linked.updateTodo('a', { dependsOn: 'b' }), 400);
    await expectRefused(() => linked.createNote({ body: 'x', planId: 'missing' }), 400);
  });

  test('the whole-list write keeps omitted links and enforces the same rules', async () => {
    await linked.saveTodos([
      { id: 'a', text: 'A', planId },
      { id: 'b', text: 'B', planId, dependsOn: ['a'] },
      { id: 'c', text: 'C', planId: otherPlanId },
    ]);
    // A client that knows nothing of links reorders the list.
    const reordered = await linked.saveTodos([{ id: 'c', text: 'C' }, { id: 'b', text: 'B' }, { id: 'a', text: 'A' }]);
    expect(reordered.todos).toEqual([
      { id: 'c', text: 'C', completed: false, createdAt: expect.any(Number), planId: otherPlanId },
      { id: 'b', text: 'B', completed: false, createdAt: expect.any(Number), planId, dependsOn: ['a'] },
      { id: 'a', text: 'A', completed: false, createdAt: expect.any(Number), planId },
    ]);
    // Removing a todo, as Clear completed does, drops it from the todos that depended on it.
    const cleared = await linked.saveTodos([{ id: 'c', text: 'C' }, { id: 'b', text: 'B' }]);
    expect(cleared.todos[1]).toEqual({ id: 'b', text: 'B', completed: false, createdAt: expect.any(Number), planId });
    await expectRefused(() => linked.saveTodos([{ id: 'a', text: 'A', dependsOn: ['b'] }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }]), 400);
    await expectRefused(() => linked.saveTodos([{ id: 'a', text: 'A', planId: 7 }]), 400);
    // A batch may move a connected group to another plan together.
    const moved = await linked.saveTodos([
      { id: 'a', text: 'A', planId: otherPlanId }, { id: 'b', text: 'B', planId: otherPlanId }, { id: 'c', text: 'C', planId: null },
    ]);
    expect(moved.todos.map((todo) => todo.planId ?? null)).toEqual([otherPlanId, otherPlanId, null]);
  });

  test('refuses missing, self, cyclic, cross-plan and standalone dependencies', async () => {
    await linked.createTodo({ id: 'a', text: 'A', planId });
    await linked.createTodo({ id: 'b', text: 'B', planId, dependsOn: ['a'] });
    await linked.createTodo({ id: 'c', text: 'C', planId, dependsOn: ['b'] });
    await linked.createTodo({ id: 'loose', text: 'Loose' });
    await linked.createTodo({ id: 'other', text: 'Other', planId: otherPlanId });

    await expectRefused(() => linked.createTodo({ text: 'X', planId, dependsOn: ['missing'] }), 400);
    await expectRefused(() => linked.updateTodo('a', { dependsOn: ['a'] }), 400);
    await expectRefused(() => linked.updateTodo('a', { dependsOn: ['c'] }), 400);
    await expectRefused(() => linked.updateTodo('other', { dependsOn: ['a'] }), 400);
    await expectRefused(() => linked.updateTodo('loose', { dependsOn: ['a'] }), 400);
    await expectRefused(() => linked.createTodo({ text: 'X', planId: 'missing' }), 400);
    // Moving or unlinking a todo would leave an edge across plans.
    await expectRefused(() => linked.updateTodo('b', { planId: otherPlanId }), 400);
    await expectRefused(() => linked.updateTodo('a', { planId: null }), 400);
  });

  test('opposite dependencies requested together cannot both commit', async () => {
    await linked.createTodo({ id: 'a', text: 'A', planId });
    await linked.createTodo({ id: 'b', text: 'B', planId });
    const results = await Promise.allSettled([
      linked.updateTodo('a', { dependsOn: ['b'] }),
      linked.updateTodo('b', { dependsOn: ['a'] }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const { todos } = await linked.readContext();
    expect(todos.filter((todo) => todo.dependsOn)).toHaveLength(1);
  });

  test('deleting a referenced todo drops it from the todos that depended on it', async () => {
    await linked.createTodo({ id: 'a', text: 'A', planId });
    await linked.createTodo({ id: 'b', text: 'B', planId, dependsOn: ['a'] });
    const { todos } = await linked.deleteTodo('a');
    expect(todos).toEqual([{ id: 'b', text: 'B', completed: false, createdAt: expect.any(Number), planId }]);
  });

  test('deleting a linked plan unlinks its notes and todos', async () => {
    const { note } = await linked.createNote({ body: 'context', planId });
    await linked.createTodo({ id: 'a', text: 'A', planId });
    await linked.createTodo({ id: 'b', text: 'B', planId, dependsOn: ['a'] });
    await linked.createTodo({ id: 'other', text: 'Other', planId: otherPlanId });
    expect((await linked.deletePlan(planId)).deleted).toBe(true);
    const context = await linked.readContext();
    expect(context.notes.find((entry) => entry.id === note.id).planId).toBeUndefined();
    expect(context.todos.map(({ id, planId: link, dependsOn }) => ({ id, link, dependsOn }))).toEqual([
      { id: 'a', link: undefined, dependsOn: undefined },
      { id: 'b', link: undefined, dependsOn: undefined },
      { id: 'other', link: otherPlanId, dependsOn: undefined },
    ]);
  });

  test('stored links to a vanished plan or todos stay in full through unrelated writes', async () => {
    // More vanished ids than the todo limit, so a cap on the list would cut them.
    const missing = Array.from({ length: 501 }, (_, index) => `gone-${index}`);
    await writeJson(contextPath(), { version: 2, notes: [], plans: [], todos: [
      { id: 'real', text: 'Real', createdAt: 1, planId: 'gone-plan' },
      { id: 'a', text: 'A', createdAt: 1, planId: 'gone-plan', dependsOn: missing },
    ] });
    const { todos } = await linked.updateTodo('a', { text: 'edited' });
    expect(todos[1]).toMatchObject({ text: 'edited', planId: 'gone-plan', dependsOn: missing });
    await linked.updateTodo('a', { dependsOn: [...missing, 'real'] });
    await linked.saveTodos([{ id: 'real', text: 'Real' }, { id: 'a', text: 'A' }]);
    const reloaded = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath });
    expect((await reloaded.readContext()).todos[1]).toMatchObject({ planId: 'gone-plan', dependsOn: [...missing, 'real'] });
  });

  test('a todo with a dependency on a vanished todo keeps its plan until that dependency is cleared', async () => {
    const stored = await readJson(contextPath());
    await writeJson(contextPath(), { ...stored, todos: [{ id: 'b', text: 'B', createdAt: 1, planId, dependsOn: ['deleted'] }] });
    await expectRefused(() => linked.updateTodo('b', { planId: null }), 400);
    await expectRefused(() => linked.updateTodo('b', { planId: otherPlanId }), 400);
    await expectRefused(() => linked.saveTodos([{ id: 'b', text: 'B', planId: otherPlanId }]), 400);
    const { todos } = await linked.updateTodo('b', { dependsOn: [], planId: otherPlanId });
    expect(todos[0]).toEqual({ id: 'b', text: 'B', completed: false, createdAt: 1, planId: otherPlanId });
  });

  test('a plan session is cleared only by an explicit null', async () => {
    await linked.setPlanSession(planId, { sessionId: 'ses_1' });
    await expect(linked.setPlanSession(planId, {})).rejects.toMatchObject({ status: 400 });
    expect((await readJson(contextPath())).planSessions[planId].sessionId).toBe('ses_1');
    const cleared = await linked.setPlanSession(planId, { sessionId: null });
    expect(cleared.plan).not.toHaveProperty('session');
    expect((await readJson(contextPath())).planSessions).toEqual({});
    expect(await linked.setPlanSession('missing', { sessionId: null })).toBeNull();
  });
});
