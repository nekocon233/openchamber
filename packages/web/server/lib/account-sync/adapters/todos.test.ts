import fs from 'node:fs/promises';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { proveAdapter } from '../test-support/adapter-proof.js';
import { knowledgePair } from '../test-support/knowledge.js';
import { createNotesTodosSyncAdapters } from './notes.js';
import { createPlansSyncAdapter } from './plans.js';
import { parseJsonItem } from './support.js';

const idOf = (key: string) => key.slice(key.indexOf('/') + 1);
proveAdapter({
  namespace: 'todos', factory: createNotesTodosSyncAdapters,
  async seed({ projectContextRuntime }) {
    const { todo } = await projectContextRuntime.createTodo({ text: 'First task' });
    return `knowledge/${todo.id}`;
  },
  async edit({ projectContextRuntime }, key) { await projectContextRuntime.updateTodo(idOf(key), { text: 'Updated task' }); },
  async racingEdit({ projectContextRuntime }, key) { await projectContextRuntime.updateTodo(idOf(key), { completed: true }); },
  checkMerge(item) {
    expect(parseJsonItem(item, z.record(z.string(), z.json()))).toMatchObject({ text: 'Updated task', completed: true });
  },
  async remove({ projectContextRuntime }, key) { await projectContextRuntime.deleteTodo(idOf(key)); },
  async corrupt({ projectContextRuntime }) { await fs.writeFile(projectContextRuntime.contextPath, '{'); },
});

it('holds a todo until its plan and its predecessor are available', async () => {
  const pair = await knowledgePair((machine) => [...createNotesTodosSyncAdapters(machine), createPlansSyncAdapter(machine)]);
  const { a, b } = pair;
  try {
    const { plan } = await a.projectContextRuntime.createPlan({ title: 'Steps', body: 'Do the work' });
    const first = (await a.projectContextRuntime.createTodo({ text: 'First', planId: plan.id })).todo;
    const second = (await a.projectContextRuntime.createTodo({ text: 'Second', planId: plan.id, dependsOn: [first.id] })).todo;
    await a.engine.syncAll();
    await b.engine.syncNamespace('todos');
    expect(b.engine.status().namespaces.todos?.deferred).toHaveLength(2);
    await b.engine.syncNamespace('plans');
    const incoming = await a.adapter('todos').read(`knowledge/${second.id}`);
    expect(await b.adapter('todos').apply([{
      type: 'put', scope: 'knowledge', key: `knowledge/${second.id}`, item: incoming.item, expectedRevision: null,
    }])).toMatchObject([{ result: 'deferred' }]);
    await b.engine.syncNamespace('todos');
    await b.engine.syncNamespace('todos');
    expect((await b.projectContextRuntime.readContext()).todos).toEqual(expect.arrayContaining([first, second]));
    expect(b.engine.status().namespaces.todos?.deferred).toEqual([]);
  } finally {
    await pair.stop();
  }
});
