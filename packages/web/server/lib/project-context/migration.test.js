import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { migrateProjectKnowledge } from './migration.js';
import { createProjectContextRuntime } from './runtime.js';

let root;
let projectsDirPath;
let knowledgeDirPath;
let warnings;

const writeJson = async (filePath, value) => {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(filePath, typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'utf8');
};
const writeText = async (filePath, text) => {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(filePath, text, 'utf8');
};
const exists = (filePath) => fsPromises.access(filePath).then(() => true, () => false);
const store = (stem, context) => writeJson(path.join(projectsDirPath, stem, 'context.json'), { version: 2, ...context });
const note = (id, createdAt, extra = {}) => ({ id, body: `note ${id}`, createdAt, updatedAt: createdAt, source: 'manual', pinned: false, ...extra });
const todo = (id, completed = false, extra = {}) => ({ id, text: `todo ${id}`, completed, createdAt: 1, ...extra });

const migrate = (overrides = {}) => migrateProjectKnowledge({
  fsPromises, path, projectsDirPath, knowledgeDirPath,
  projectIdsOf: () => [],
  resolveNotesTodosFile: async () => null,
  resolveSharedPlansDir: async () => null,
  warn: (message) => warnings.push(message),
  ...overrides,
});
const knowledge = () => createProjectContextRuntime({ fsPromises, path, knowledgeDirPath }).readContext();

beforeEach(async () => {
  root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'knowledge-migration-'));
  projectsDirPath = path.join(root, 'projects');
  knowledgeDirPath = path.join(root, 'knowledge');
  warnings = [];
});

afterEach(async () => {
  await fsPromises.rm(root, { recursive: true, force: true });
});

describe('moving project knowledge into the global store', () => {
  test('joins every project store, keeps ids and order, carries plans and retires the sources', async () => {
    await store('git_one', {
      notes: [note('n1', 10)],
      todos: [todo('a'), todo('done-a', true)],
      plans: [{ id: 'p1', file: '10-plan.md', title: 'One', createdAt: 10, pinned: false }],
      planSessions: { p1: { sessionId: 'ses_1', linkedAt: 5 } },
    });
    await writeText(path.join(projectsDirPath, 'git_one', 'plans', '10-plan.md'), '# One\n\n## Steps\n\n- [x] first\n- [ ] second\n');
    await store('path_two', { notes: [note('n2', 20)], todos: [todo('b'), todo('done-b', true)], plans: [] });
    await store('.identity-backup', { notes: [note('stale', 1)], todos: [], plans: [] });

    await migrate();

    const context = await knowledge();
    expect(context.notes.map((entry) => entry.id)).toEqual(['n2', 'n1']);
    expect(context.todos.map((entry) => entry.id)).toEqual(['a', 'b', 'done-a', 'done-b']);
    expect(context.plans).toEqual([expect.objectContaining({ id: 'p1', title: 'One', progress: { done: 1, total: 2 }, session: { sessionId: 'ses_1', linkedAt: 5 } })]);
    expect(await exists(path.join(projectsDirPath, 'git_one', 'context.json'))).toBe(false);
    expect(await exists(path.join(projectsDirPath, 'git_one', 'context.migrated.json'))).toBe(true);
    expect(await exists(path.join(projectsDirPath, 'git_one', 'plans.migrated', '10-plan.md'))).toBe(true);
    expect(await exists(path.join(projectsDirPath, '.identity-backup', 'context.json'))).toBe(true);
    expect(warnings).toEqual([]);
  });

  test('runs once per source, so an entry deleted afterwards stays deleted', async () => {
    const repositoryFile = path.join(root, 'checkout', '.openchamber', 'notes-todos.json');
    await writeJson(repositoryFile, { version: 1, notes: [note('shared-note', 30)], todos: [todo('shared-todo')] });
    await writeJson(path.join(projectsDirPath, 'path_checkout.json'), { version: 1, scheduledTasks: [] });
    const options = { resolveNotesTodosFile: async (projectId) => (projectId === 'path_checkout' ? repositoryFile : null) };

    await migrate(options);
    const runtime = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath });
    expect((await runtime.readContext()).todos.map((entry) => entry.id)).toEqual(['shared-todo']);
    await runtime.deleteTodo('shared-todo');
    await migrate(options);

    expect((await runtime.readContext()).todos).toEqual([]);
    expect((await runtime.readContext()).notes.map((entry) => entry.id)).toEqual(['shared-note']);
    expect(await exists(repositoryFile)).toBe(true);
  });

  test('gives a clashing entry a new id and follows it in the links of its own source', async () => {
    await store('git_one', { notes: [], todos: [todo('t1')], plans: [{ id: 'p1', file: '1-one.md', title: 'One', createdAt: 1, pinned: false }] });
    await writeText(path.join(projectsDirPath, 'git_one', 'plans', '1-one.md'), '# One\n');
    await store('git_two', {
      notes: [note('n2', 2, { planId: 'p1' })],
      todos: [todo('t1', false, { text: 'a different todo', planId: 'p1' }), todo('t2', false, { planId: 'p1', dependsOn: ['t1'] })],
      plans: [{ id: 'p1', file: '1-one.md', title: 'Other', createdAt: 2, pinned: false }],
      planSessions: { p1: { sessionId: 'ses_2', linkedAt: 2 } },
    });
    await writeText(path.join(projectsDirPath, 'git_two', 'plans', '1-one.md'), '# Other\n');

    await migrate();

    const context = await knowledge();
    const plan = context.plans.find((entry) => entry.title === 'Other');
    expect(plan?.id).toMatch(/^p1~[0-9a-f]{8}$/);
    expect(plan?.file).toBe('1-one-1.md');
    expect(plan?.session).toEqual({ sessionId: 'ses_2', linkedAt: 2 });
    const renamed = context.todos.find((entry) => entry.text === 'a different todo');
    expect(renamed?.id).toMatch(/^t1~[0-9a-f]{8}$/);
    expect(renamed?.planId).toBe(plan?.id);
    expect(context.todos.find((entry) => entry.id === 't2')).toMatchObject({ planId: plan?.id, dependsOn: [renamed?.id] });
    expect(context.notes.find((entry) => entry.id === 'n2')?.planId).toBe(plan?.id);
    expect(context.plans.find((entry) => entry.id === 'p1')?.title).toBe('One');
  });

  test('leaves an unreadable source in place and retries it on the next start', async () => {
    await writeJson(path.join(projectsDirPath, 'git_bad', 'context.json'), '{ not json');
    await store('git_good', { notes: [note('good', 1)], todos: [], plans: [] });

    await migrate();
    expect((await knowledge()).notes.map((entry) => entry.id)).toEqual(['good']);
    expect(warnings).toEqual([expect.stringContaining('store:git_bad')]);
    expect(await exists(path.join(projectsDirPath, 'git_bad', 'context.json'))).toBe(true);

    await store('git_bad', { notes: [note('fixed', 2)], todos: [], plans: [] });
    await migrate();
    expect((await knowledge()).notes.map((entry) => entry.id)).toEqual(['fixed', 'good']);
  });

  test('brings a plan back from the team folder it was shared to', async () => {
    const teamDir = path.join(root, 'checkout', '.openchamber', 'plans');
    await store('git_team', { notes: [], todos: [], plans: [{ id: 'shared-plan', file: 'roadmap.md', title: 'Roadmap', createdAt: 1, pinned: false, shared: true }] });
    await writeText(path.join(teamDir, 'roadmap.md'), '# Roadmap\n');

    await migrate({
      projectIdsOf: (stem) => (stem === 'git_team' ? ['path_checkout'] : []),
      resolveSharedPlansDir: async (projectId) => (projectId === 'path_checkout' ? teamDir : null),
    });

    const runtime = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath });
    expect((await runtime.readPlan('shared-plan'))?.raw).toBe('# Roadmap\n');
    expect(await exists(path.join(teamDir, 'roadmap.md'))).toBe(true);
  });

  test('moves notes still in an old checkout config even when the store folder already exists', async () => {
    await writeJson(path.join(projectsDirPath, 'path_old.json'), {
      version: 1,
      projectNotes: [note('legacy-note', 5)],
      projectTodos: [todo('legacy-todo')],
      projectPlanFiles: [],
    });
    await writeText(path.join(projectsDirPath, 'path_old', 'memory.json'), '{"version":1,"entries":[]}');

    await migrate();

    const context = await knowledge();
    expect(context.notes.map((entry) => entry.id)).toEqual(['legacy-note']);
    expect(context.todos.map((entry) => entry.id)).toEqual(['legacy-todo']);
  });

  test('a plan that cannot be read keeps its source for the next start without holding up the others', async () => {
    await store('git_a', { notes: [note('a-note', 1)], todos: [], plans: [{ id: 'broken', file: '1-broken.md', title: 'Broken', createdAt: 1, pinned: false }] });
    await writeText(path.join(projectsDirPath, 'git_a', 'plans', '1-broken.md'), '# Broken\n');
    await store('git_b', { notes: [note('b-note', 2)], todos: [], plans: [] });
    const failing = {
      ...fsPromises,
      open: (filePath, ...rest) => (String(filePath).endsWith('1-broken.md')
        ? Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
        : fsPromises.open(filePath, ...rest)),
    };

    await migrate({ fsPromises: failing });

    expect((await knowledge()).notes.map((entry) => entry.id)).toEqual(['b-note']);
    expect(warnings).toEqual([expect.stringContaining('store:git_a')]);
    expect(await exists(path.join(projectsDirPath, 'git_a', 'context.json'))).toBe(true);

    await migrate();
    expect((await knowledge()).notes.map((entry) => entry.id)).toEqual(['b-note', 'a-note']);
  });

  test('leaves out a plan too large to open and moves the rest of its source', async () => {
    await store('git_big', {
      notes: [note('kept', 1)], todos: [],
      plans: [{ id: 'huge', file: '1-huge.md', title: 'Huge', createdAt: 1, pinned: false }],
    });
    await writeText(path.join(projectsDirPath, 'git_big', 'plans', '1-huge.md'), `# Huge\n\n${'x'.repeat(900_000)}\n`);

    await migrate();

    const context = await knowledge();
    expect(context.notes.map((entry) => entry.id)).toEqual(['kept']);
    expect(context.plans).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('Plan huge from store:git_big')]);
    expect(await exists(path.join(projectsDirPath, 'git_big', 'plans.migrated', '1-huge.md'))).toBe(true);
  });

  test('keeps a source out when together the lists would pass their limits', async () => {
    await store('git_one', { notes: Array.from({ length: 150 }, (_, index) => note(`a${index}`, index)), todos: [], plans: [] });
    await store('git_two', { notes: Array.from({ length: 60 }, (_, index) => note(`b${index}`, index)), todos: [], plans: [] });

    await migrate();

    expect((await knowledge()).notes).toHaveLength(150);
    expect(warnings).toEqual([expect.stringContaining('store:git_two')]);
    expect(await exists(path.join(projectsDirPath, 'git_two', 'context.json'))).toBe(true);
  });
});
