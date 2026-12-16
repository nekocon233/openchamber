import fs from 'node:fs/promises';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { proveAdapter } from '../test-support/adapter-proof.js';
import { knowledgePair, projectScope } from '../test-support/knowledge.js';
import { createNotesTodosSyncAdapters } from './notes.js';
import { parseJsonItem } from './support.js';

const idOf = (key: string) => key.slice(key.indexOf('/') + 1);
proveAdapter({
  namespace: 'notes', factory: createNotesTodosSyncAdapters,
  async seed({ projectContextRuntime }) {
    const { note } = await projectContextRuntime.createNote({ body: 'First note' });
    return `knowledge/${note.id}`;
  },
  async edit({ projectContextRuntime }, key) { await projectContextRuntime.updateNote(idOf(key), { body: 'Updated note' }); },
  async racingEdit({ projectContextRuntime }, key) { await projectContextRuntime.updateNote(idOf(key), { pinned: true }); },
  checkMerge(item) {
    expect(parseJsonItem(item, z.record(z.string(), z.json()))).toMatchObject({ body: 'Updated note', pinned: true });
  },
  async remove({ projectContextRuntime }, key) { await projectContextRuntime.deleteNote(idOf(key)); },
  async corrupt({ projectContextRuntime }) { await fs.writeFile(projectContextRuntime.contextPath, '{'); },
});

it('defers a note an older device keeps under its project scope, writing and deleting nothing', async () => {
  const pair = await knowledgePair(createNotesTodosSyncAdapters);
  const { a, b } = pair;
  try {
    const { note } = await a.projectContextRuntime.createNote({ body: 'Written before the store was global' });
    const { item, revision } = await a.adapter('notes').read(`knowledge/${note.id}`);
    const legacy = `${projectScope}/${note.id}`;
    expect(await b.adapter('notes').apply([{ type: 'put', scope: projectScope, key: legacy, item, expectedRevision: null }]))
      .toMatchObject([{ key: legacy, result: 'deferred' }]);
    expect((await b.projectContextRuntime.readContext()).notes).toEqual([]);

    // The note also reached B under the one scope; the older device's delete leaves it.
    await a.engine.syncNamespace('notes');
    await b.engine.syncNamespace('notes');
    expect(await b.adapter('notes').apply([{ type: 'delete', scope: projectScope, key: legacy, expectedRevision: revision }]))
      .toMatchObject([{ key: legacy, result: 'deferred' }]);
    expect((await b.projectContextRuntime.readContext()).notes).toEqual([note]);
  } finally {
    await pair.stop();
  }
});

it('applies notes on a machine without any project and keeps independent offline edits', async () => {
  const pair = await knowledgePair(createNotesTodosSyncAdapters, false);
  const { a, b } = pair;
  try {
    const first = (await a.projectContextRuntime.createNote({ body: 'One', origin: { sessionId: 'original_session' } })).note;
    const second = (await a.projectContextRuntime.createNote({ body: 'Two' })).note;
    await a.engine.syncNamespace('notes');
    await b.engine.syncNamespace('notes');
    expect(b.engine.status().namespaces.notes?.deferred).toEqual([]);
    expect((await b.projectContextRuntime.readContext()).notes).toContainEqual(first);
    await a.projectContextRuntime.updateNote(first.id, { body: 'One edited on A' });
    await b.projectContextRuntime.updateNote(second.id, { body: 'Two edited on B' });
    await a.engine.syncNamespace('notes');
    await b.engine.syncNamespace('notes');
    await a.engine.syncNamespace('notes');
    for (const machine of [a, b]) {
      expect((await machine.projectContextRuntime.readContext()).notes.map(({ body }) => body).sort())
        .toEqual(['One edited on A', 'Two edited on B']);
    }
  } finally {
    await pair.stop();
  }
});
