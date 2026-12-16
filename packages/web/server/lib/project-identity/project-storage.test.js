import { execFileSync } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { createProjectIdFromPath, projectConfigFileStemOf } from '../projects/project-id.js';
import { composeProjectStorage } from './project-storage.js';

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fsPromises.rm(root, { recursive: true, force: true })));
});

// Startup probes the checkouts with git, so they are real repositories.
const checkout = async (root, name) => {
  const directory = path.join(root, name);
  await fsPromises.mkdir(directory, { recursive: true });
  execFileSync('git', ['init', '-q', directory]);
  execFileSync('git', ['-C', directory, 'remote', 'add', 'origin', 'https://github.com/example/widget.git']);
  const id = createProjectIdFromPath(directory);
  return { id, path: directory, stem: projectConfigFileStemOf(id) };
};

it('brings the knowledge of checkouts whose identity moves at the first startup into the one store', async () => {
  const dataDir = await fsPromises.realpath(await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-project-storage-')));
  roots.push(dataDir);
  const projectsDirPath = path.join(dataDir, 'projects');
  const a = await checkout(dataDir, 'a');
  const b = await checkout(dataDir, 'b');
  // A build before project identities kept a's knowledge under its path id...
  await fsPromises.mkdir(path.join(projectsDirPath, a.stem, 'plans'), { recursive: true });
  await fsPromises.writeFile(path.join(projectsDirPath, a.stem, 'context.json'), JSON.stringify({
    version: 2,
    notes: [{ id: 'note-a', body: 'Note from a', createdAt: 1, updatedAt: 1 }],
    todos: [{ id: 'todo-a', text: 'Todo from a', completed: false, createdAt: 1 }],
    plans: [{ id: 'plan-a', file: '1-plan.md', title: 'Plan from a', createdAt: 1 }],
  }));
  await fsPromises.writeFile(path.join(projectsDirPath, a.stem, 'plans', '1-plan.md'), '# Plan from a\n');
  // ...and a build before context.json kept b's notes in its checkout file.
  await fsPromises.writeFile(path.join(projectsDirPath, `${b.stem}.json`), JSON.stringify({ projectNotes: 'Note from b' }));

  const storage = composeProjectStorage({ dataDir, projectsDirPath, onContextChanged: () => {}, knowledgeOwnerPaths: async () => [], adoptEnvironment: async () => {} });
  await storage.startProjectIdentities(async () => [a, b].map(({ id, path: directory }) => ({ id, path: directory })));

  // Both checkouts moved from their path ids to the repository's identity.
  expect(storage.storageIdOf(a.id)).toMatch(/^git_/);
  expect(storage.storageIdOf(b.id)).toBe(storage.storageIdOf(a.id));
  const knowledge = await storage.projectContextRuntime.readContext();
  expect(knowledge.notes.map((note) => note.body).sort()).toEqual(['Note from a', 'Note from b']);
  expect(knowledge.todos.map((todo) => todo.text)).toEqual(['Todo from a']);
  expect((await storage.projectContextRuntime.readPlan('plan-a'))?.raw).toBe('# Plan from a\n');
});

it('announces a knowledge change for current clients and once per project id for older ones', async () => {
  const dataDir = await fsPromises.realpath(await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-project-storage-')));
  roots.push(dataDir);
  const announced = [];
  const storage = composeProjectStorage({
    dataDir, projectsDirPath: path.join(dataDir, 'projects'),
    onContextChanged: (projectId) => announced.push(projectId),
    knowledgeOwnerPaths: async () => ['/srv/chats', '/srv/widget'],
    adoptEnvironment: async () => {},
  });

  await storage.projectContextRuntime.createTodo({ text: 'Shared todo' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(announced).toEqual(['knowledge', createProjectIdFromPath('/srv/chats'), createProjectIdFromPath('/srv/widget')]);
});
