import { afterEach, beforeEach, expect, test } from 'bun:test';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createAgentMemoryRuntime } from '../agent-memory/runtime.js';
import { createProjectContextRuntime } from './runtime.js';

const PROJECT_ID = 'path_dGVzdA';
let projectsDirPath;
let runtime;

const contextPath = () => path.join(projectsDirPath, PROJECT_ID, 'context.json');
const readJson = async (file) => JSON.parse(await fsPromises.readFile(file, 'utf8'));
const writeJson = async (file, value) => {
  await fsPromises.mkdir(path.dirname(file), { recursive: true });
  await fsPromises.writeFile(file, JSON.stringify(value), 'utf8');
};

beforeEach(async () => {
  projectsDirPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-context-symlinks-'));
  runtime = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath: path.dirname(contextPath()) });
});

afterEach(async () => {
  await fsPromises.rm(projectsDirPath, { recursive: true, force: true });
});

test('an app-data todo save goes through a relative link to its target', async () => {
  const shared = path.join(projectsDirPath, 'shared');
  const target = path.join(shared, 'context.json');
  await writeJson(target, { version: 2, notes: [], todos: [] });
  await fsPromises.chmod(target, 0o600);
  await fsPromises.mkdir(path.dirname(contextPath()));
  const link = path.join('..', 'shared', 'context.json');
  await fsPromises.symlink(link, contextPath());
  await runtime.createTodo({ text: 'ship it' });
  expect(await fsPromises.readlink(contextPath())).toBe(link);
  expect((await readJson(target)).todos.map((todo) => todo.text)).toEqual(['ship it']);
  expect((await fsPromises.stat(target)).mode & 0o777).toBe(0o600);
  expect(await fsPromises.readdir(shared)).toEqual(['context.json']);
});

test('a dangling context link creates its target', async () => {
  const target = path.join(projectsDirPath, 'shared', 'nested', 'context.json');
  await fsPromises.mkdir(path.dirname(contextPath()));
  await fsPromises.symlink(path.join('..', 'shared', 'nested', 'context.json'), contextPath());
  await runtime.createTodo({ text: 'ship it' });
  expect((await fsPromises.lstat(contextPath())).isSymbolicLink()).toBe(true);
  expect((await readJson(target)).todos).toHaveLength(1);
});

test('aliased project saves cannot replace snapshots read by a concurrent save', async () => {
  const target = contextPath();
  const alias = path.join(projectsDirPath, 'another-project', 'context.json');
  await writeJson(target, { version: 2, notes: [], todos: [] });
  await fsPromises.mkdir(path.dirname(alias));
  await fsPromises.symlink(target, alias);
  const readyToCommit = Promise.withResolvers();
  const release = Promise.withResolvers();
  const blocked = createProjectContextRuntime({
    fsPromises: {
      ...fsPromises,
      async rename(from, to) {
        readyToCommit.resolve();
        await release.promise;
        await fsPromises.rename(from, to);
      },
    },
    path, knowledgeDirPath: path.dirname(target),
  });
  const other = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath: path.dirname(alias) });
  const firstSave = blocked.createTodo({ text: 'First edit' });
  try {
    await Promise.race([readyToCommit.promise, firstSave]);
    await expect(other.createTodo({ text: 'Second edit' })).rejects.toMatchObject({ status: 409 });
    expect((await readJson(target)).todos).toEqual([]);
  } finally {
    release.resolve();
    await firstSave;
  }
  await other.createTodo({ text: 'Second edit' });
  expect((await readJson(target)).todos.map((todo) => todo.text)).toEqual(['First edit', 'Second edit']);
  expect(await fsPromises.readlink(alias)).toBe(target);
});

test('a todo save refuses to replace a file shared with agent memory', async () => {
  const memory = createAgentMemoryRuntime({ fsPromises, path, userConfigRoot: projectsDirPath, projectsDirPath });
  const global = { scope: 'global' };
  await memory.create(global, { title: 'Build', body: 'Use the default target.' });
  const target = memory.resolveTarget(global).filePath;
  const before = await fsPromises.readFile(target, 'utf8');
  await fsPromises.mkdir(path.dirname(contextPath()));
  await fsPromises.symlink(target, contextPath());
  await expect(runtime.createTodo({ text: 'First' })).rejects.toThrow('points to an agent memory file');
  expect(await fsPromises.readFile(target, 'utf8')).toBe(before);
  expect(await fsPromises.readlink(contextPath())).toBe(target);
});
