import { describe, expect, it, vi } from 'vitest';
import { createOpenChamberControlService } from './service.js';
import { OpenChamberControlError } from './error.js';

const setup = (overrides = {}) => {
  const context = { notes: [{ id: 'note-1', body: 'Note' }], todos: [{ id: 'todo-1', text: 'Task', completed: false }], plans: [{ id: 'plan-1', title: 'Plan', file: 'plan.md', createdAt: 1 }] };
  const runtime = {
    readContext: vi.fn(async () => context),
    createNote: vi.fn(async (note) => ({ note: { id: 'note-2', ...note }, context })),
    updateNote: vi.fn(async () => ({ note: context.notes[0], context })),
    deleteNote: vi.fn(async () => ({ deleted: true, context })),
    createTodo: vi.fn(async () => ({ todo: context.todos[0], context })),
    updateTodo: vi.fn(async () => context),
    deleteTodo: vi.fn(async () => context),
    readPlan: vi.fn(async () => ({ ...context.plans[0], raw: '# Plan\n', path: '/data/plans/plan.md' })),
    createPlan: vi.fn(async () => ({ plan: context.plans[0], context })),
    updatePlan: vi.fn(async () => ({ plan: context.plans[0], context })),
    deletePlan: vi.fn(async () => ({ deleted: true, context })),
    setPlanSession: vi.fn(async (planId, { sessionId }) => ({
      plan: sessionId === null ? context.plans[0] : { ...context.plans[0], session: { sessionId, linkedAt: 5 } },
      context,
    })),
    plansDir: '/data/plans',
  };
  const service = createOpenChamberControlService({ projectContextRuntime: runtime, ...overrides });
  return { service, runtime, context };
};

describe('knowledge control actions', () => {
  it('warns when a saved plan has no Steps checklist, so the agent adds one', async () => {
    const { service } = setup();
    const bare = await service.execute('knowledge.save', { kind: 'plan', body: '# Release\n\nShip it' }, '/repo');
    expect(bare.warning).toContain('## Steps');
    const stepped = await service.execute('knowledge.save', { kind: 'plan', id: 'plan-1', body: '# Release\n\n## Steps\n- [ ] ship' }, '/repo');
    expect(stepped).not.toHaveProperty('warning');
  });

  it('lists a plan with its progress', async () => {
    const { service, context } = setup();
    context.plans[0].progress = { done: 1, total: 3 };
    expect((await service.execute('knowledge.list', {}, '/repo')).plans[0].progress).toEqual({ done: 1, total: 3 });
  });

  it.each([
    [{}, '/worktree'],
    [{}, '/chats/2026-10-08/ses_1'],
    [{}, undefined],
    [{ projectId: 'missing' }, '/repo'],
    [{ projectId: 'configured-repo', directory: '/repo' }, '/repo'],
    [{ directory: 'relative' }, '/other'],
  ])('lists the one store whole, plans with their file path, for %j called from %s', async (input, callingDirectory) => {
    // An older plugin still sends the project it used to scope by; it reads the same entries.
    const { service, context } = setup();
    expect(await service.execute('knowledge.list', input, callingDirectory)).toEqual({
      notes: context.notes,
      todos: context.todos,
      plans: [{ id: 'plan-1', title: 'Plan', createdAt: 1, path: '/data/plans/plan.md' }],
    });
  });

  it.each([
    [{ projectId: '' }],
    [{ projectId: 3 }],
    [{ directory: ' ' }],
    [{ directory: 3 }],
  ])('rejects a malformed scope %j before storage access', async (input) => {
    const { service, runtime } = setup();
    await expect(service.execute('knowledge.list', input, '/repo')).rejects.toMatchObject({ statusCode: 400 });
    expect(runtime.readContext).not.toHaveBeenCalled();
  });

  it('reports knowledge as unavailable on a server without the store', async () => {
    await expect(setup({ projectContextRuntime: null }).service.execute('knowledge.list', {}, '/repo'))
      .rejects.toMatchObject({ statusCode: 503, message: 'Knowledge is not available on this server' });
  });

  it('refuses every action once the tool is switched off, before storage access', async () => {
    const { service, runtime } = setup({ isKnowledgeToolEnabled: async () => false });
    await expect(service.execute('knowledge.save', { kind: 'note', body: 'Note' }, '/repo', { contextSessionId: 'ses_1' }))
      .rejects.toMatchObject({ statusCode: 403 });
    await expect(service.execute('knowledge.list', {}, '/repo')).rejects.toMatchObject({ statusCode: 403 });
    expect(runtime.createNote).not.toHaveBeenCalled();
    expect(runtime.readContext).not.toHaveBeenCalled();
  });

  it('lists only the kind it is asked for, so todos are not pushed out by long notes', async () => {
    const { service, context } = setup();
    const list = (kind) => service.execute('knowledge.list', { kind }, '/repo');
    expect(await list('todo')).toMatchObject({ notes: [], todos: context.todos, plans: [] });
    expect(await list('note')).toMatchObject({ notes: context.notes, todos: [], plans: [] });
    expect(await list('plan')).toMatchObject({ notes: [], todos: [], plans: [{ id: 'plan-1', path: '/data/plans/plan.md' }] });
    await expect(list('task')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('dispatches every kind through save and delete', async () => {
    const { service, runtime, context } = setup();
    const call = (action, input = {}) => service.execute(action, input, '/repo', { contextSessionId: 'ses_caller' });

    await call('knowledge.save', { kind: 'note', body: 'New', source: 'manual', origin: { sessionId: 'spoof' } });
    expect(runtime.createNote).toHaveBeenCalledWith({ body: 'New', source: 'agent', origin: { sessionId: 'ses_caller' } });
    await call('knowledge.save', { kind: 'note', id: 'note-1', body: 'Edit', expected: 'Note' });
    expect(runtime.updateNote).toHaveBeenCalledWith('note-1', { body: 'Edit' }, { expectedBody: 'Note' });

    expect((await call('knowledge.save', { kind: 'todo', body: 'New', completed: true })).todo).toEqual(context.todos[0]);
    expect(runtime.createTodo).toHaveBeenCalledWith({ text: 'New', completed: true });
    await call('knowledge.save', { kind: 'todo', id: 'todo-1', completed: true });
    expect(runtime.updateTodo).toHaveBeenLastCalledWith('todo-1', { completed: true });
    await call('knowledge.save', { kind: 'todo', id: 'todo-1', body: 'Edited' });
    expect(runtime.updateTodo).toHaveBeenLastCalledWith('todo-1', { text: 'Edited' });

    expect((await call('knowledge.save', { kind: 'plan', body: '# Release\n\nShip it' })).plan)
      .toEqual({ id: 'plan-1', title: 'Plan', createdAt: 1, path: '/data/plans/plan.md' });
    expect(runtime.createPlan).toHaveBeenCalledWith({ title: 'Release', body: 'Ship it' });
    await call('knowledge.save', { kind: 'plan', id: 'plan-1', body: '# Edited\r\n', expected: '# Plan\n' });
    expect(runtime.updatePlan).toHaveBeenCalledWith('plan-1', { raw: '# Edited\r\n' }, { expectedRaw: '# Plan\n' });

    for (const [kind, method] of [['note', 'deleteNote'], ['todo', 'deleteTodo'], ['plan', 'deletePlan']]) {
      expect(await call('knowledge.delete', { kind, id: 'x' })).toEqual({ deleted: true });
      expect(runtime[method]).toHaveBeenCalledWith('x');
    }
  });

  it('forwards plan links and dependencies, null and [] included, and allows link-only updates', async () => {
    const { service, runtime } = setup();
    const call = (input) => service.execute('knowledge.save', input, '/repo', { contextSessionId: 'ses_caller' });

    await call({ kind: 'note', body: 'New', planId: 'plan-1' });
    expect(runtime.createNote).toHaveBeenCalledWith({ body: 'New', source: 'agent', origin: { sessionId: 'ses_caller' }, planId: 'plan-1' });
    await call({ kind: 'note', id: 'note-1', planId: null, expected: 'Note' });
    expect(runtime.updateNote).toHaveBeenLastCalledWith('note-1', { planId: null }, { expectedBody: 'Note' });

    await call({ kind: 'todo', body: 'Step', planId: 'plan-1', dependsOn: ['todo-1'] });
    expect(runtime.createTodo).toHaveBeenCalledWith({ text: 'Step', completed: false, planId: 'plan-1', dependsOn: ['todo-1'] });
    await call({ kind: 'todo', id: 'todo-1', dependsOn: [] });
    expect(runtime.updateTodo).toHaveBeenLastCalledWith('todo-1', { dependsOn: [] });
    await call({ kind: 'todo', id: 'todo-1', planId: null });
    expect(runtime.updateTodo).toHaveBeenLastCalledWith('todo-1', { planId: null });
  });

  it('lists one plan with its notes and todos, and the todos ready to start', async () => {
    const { service, runtime, context } = setup();
    const todo = (id, completed, planId, dependsOn) => ({ id, text: id, completed, createdAt: 1, planId, dependsOn });
    const todos = [
      todo('a', true, 'plan-1'), todo('b', false, 'plan-1', ['a']), todo('c', false, 'plan-1', ['b']),
      todo('d', false, 'plan-1', ['gone']), todo('e', false, 'plan-2'), todo('f', false),
    ];
    runtime.readContext.mockImplementation(async () => ({
      ...context,
      notes: [{ id: 'n1', body: 'In plan', planId: 'plan-1' }, { id: 'n2', body: 'Standalone' }],
      todos,
      plans: [{ ...context.plans[0], session: { sessionId: 'ses_w', linkedAt: 5 } }, { id: 'plan-2', title: 'Other', file: 'other.md', createdAt: 2 }],
    }));
    const list = async (input) => {
      const result = await service.execute('knowledge.list', input, '/repo');
      return { notes: result.notes.map((note) => note.id), todos: result.todos.map((entry) => entry.id), plans: result.plans.map((plan) => plan.id) };
    };

    expect(await list({ ready: true })).toEqual({ notes: ['n1', 'n2'], todos: ['b', 'e', 'f'], plans: ['plan-1', 'plan-2'] });
    expect(await list({ ready: false })).toEqual(await list({}));
    expect(await list({ planId: 'plan-1' })).toEqual({ notes: ['n1'], todos: ['a', 'b', 'c', 'd'], plans: ['plan-1'] });
    expect(await list({ planId: 'plan-1', ready: true })).toEqual({ notes: ['n1'], todos: ['b'], plans: ['plan-1'] });
    expect((await service.execute('knowledge.list', { planId: 'plan-1' }, '/repo')).plans[0].session).toEqual({ sessionId: 'ses_w', linkedAt: 5 });
    // Readiness follows the stored state: reopening a holds b back, completing a and b frees c.
    todos[0].completed = false;
    expect(await list({ planId: 'plan-1', ready: true })).toMatchObject({ todos: ['a'] });
    todos[0].completed = true;
    todos[1].completed = true;
    expect(await list({ planId: 'plan-1', ready: true })).toMatchObject({ todos: ['c'] });
  });

  it('sets, replaces and clears a plan session in a call of its own', async () => {
    const { service, runtime } = setup();
    const call = (input) => service.execute('knowledge.save', { kind: 'plan', ...input }, '/repo', { contextSessionId: 'ses_caller' });

    const linked = await call({ id: 'plan-1', sessionId: 'ses_worker' });
    expect(runtime.setPlanSession).toHaveBeenLastCalledWith('plan-1', { sessionId: 'ses_worker' });
    expect(linked).toEqual({ plan: { id: 'plan-1', title: 'Plan', createdAt: 1, path: '/data/plans/plan.md', session: { sessionId: 'ses_worker', linkedAt: 5 } } });
    expect(await call({ id: 'plan-1', sessionId: null })).not.toHaveProperty('plan.session');
    expect(runtime.setPlanSession).toHaveBeenLastCalledWith('plan-1', { sessionId: null });
    expect(runtime.updatePlan).not.toHaveBeenCalled();

    runtime.setPlanSession.mockResolvedValue(null);
    await expect(call({ id: 'gone', sessionId: 'ses_worker' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it.each([
    [{ id: 'plan-1', sessionId: 'ses_worker', body: '# Plan\n' }],
    [{ id: 'plan-1', sessionId: null, expected: '# Plan\n' }],
    [{ sessionId: 'ses_worker', body: '# New\n' }],
    [{ id: 'plan-1', sessionId: '' }],
    [{ id: 'plan-1', sessionId: 3 }],
  ])('refuses a plan session save %j before any write', async (input) => {
    const { service, runtime } = setup();
    await expect(service.execute('knowledge.save', { kind: 'plan', ...input }, '/repo')).rejects.toMatchObject({ statusCode: 400 });
    for (const method of ['setPlanSession', 'updatePlan', 'createPlan']) expect(runtime[method]).not.toHaveBeenCalled();
  });

  it.each([
    ['note', { body: 'New', sessionId: 'ses_target' }],
    ['note', { id: 'note-1', dependsOn: [] }],
    ['todo', { id: 'todo-1', sessionId: 'ses_target' }],
    ['plan', { id: 'plan-1', planId: 'plan-2' }],
    ['plan', { body: '# New\n', dependsOn: [] }],
  ])('refuses a field that does not apply to a %s before any write', async (kind, input) => {
    const { service, runtime } = setup();
    await expect(service.execute('knowledge.save', { kind, ...input }, '/repo', { contextSessionId: 'ses_caller' }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('does not apply') });
    for (const method of ['createNote', 'updateNote', 'updateTodo', 'createPlan', 'updatePlan', 'setPlanSession']) {
      expect(runtime[method]).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['note', { kind: 'note', body: 'New note', expected: 'Old note' }, 'createNote'],
    ['plan', { kind: 'plan', body: '# Release\n\nShip it', expected: '# Release\n' }, 'createPlan'],
  ])('refuses expected on a %s create before any storage access', async (kind, input, createMethod) => {
    const { service, runtime } = setup();
    await expect(service.execute('knowledge.save', input, '/repo', { contextSessionId: 'ses_1' }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('requires an id') });
    expect(runtime[createMethod]).not.toHaveBeenCalled();
    expect(runtime.updateNote).not.toHaveBeenCalled();
    expect(runtime.updatePlan).not.toHaveBeenCalled();
    expect(runtime.readContext).not.toHaveBeenCalled();
  });

  it.each([
    ['knowledge.delete', { kind: 'memo', id: 'x' }],
    ['knowledge.save', { body: 'No kind' }], ['knowledge.save', { kind: 'note', body: '' }],
    ['knowledge.save', { kind: 'note', body: 'a'.repeat(3001) }],
    ['knowledge.save', { kind: 'note', id: 'note-1', body: 'New', expected: false }],
    ['knowledge.save', { kind: 'todo', body: 'a'.repeat(1001) }], ['knowledge.save', { kind: 'todo', id: 'todo-1' }],
    ['knowledge.save', { kind: 'todo', id: 'todo-1', completed: 'false' }],
    ['knowledge.save', { kind: 'todo', id: 'todo-1', completed: true, expected: 'x' }],
    ['knowledge.save', { kind: 'plan', body: 'a'.repeat(200001) }], ['knowledge.save', { kind: 'plan', body: 'Release\n\nShip it' }],
    ['knowledge.save', { kind: 'todo', body: 'Done', completed: 'yes' }], ['knowledge.delete', { kind: 'note' }],
    ['knowledge.show', { kind: 'note', id: 'note-1' }], ['knowledge.show', { kind: 'plan' }],
    ['knowledge.save', { kind: 'note', id: 'note-1' }],
    ['knowledge.list', { planId: '' }], ['knowledge.list', { planId: null }], ['knowledge.list', { ready: 'yes' }],
  ])('returns validation errors for %s %j', async (action, input) => {
    await expect(setup().service.execute(action, input, '/repo', { contextSessionId: 'ses_1' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('requires callback provenance to create notes', async () => {
    const { service, runtime } = setup();
    await expect(service.execute('knowledge.save', { kind: 'note', body: 'Note' }, '/repo')).rejects.toMatchObject({ statusCode: 400 });
    expect(runtime.createNote).not.toHaveBeenCalled();
  });

  it('shows an existing plan to every connected window and says when nobody is there', async () => {
    const showPlan = vi.fn(() => 2);
    const { service, runtime } = setup({ showPlan });
    // The window opens the plan beside a folder, so it needs an absolute one.
    for (const [input, callingDirectory] of [[{}, undefined], [{ directory: 'relative' }, '/repo']]) {
      await expect(service.execute('knowledge.show', { kind: 'plan', id: 'plan-1', ...input }, callingDirectory))
        .rejects.toMatchObject({ statusCode: 400 });
    }
    expect(runtime.readPlan).not.toHaveBeenCalled();
    expect(await service.execute('knowledge.show', { kind: 'plan', id: 'plan-1' }, '/repo/sub', { contextSessionId: 'ses_1' }))
      .toEqual({ planId: 'plan-1', shown: true });
    expect(showPlan).toHaveBeenCalledWith({ projectId: 'knowledge', planId: 'plan-1', title: 'Plan', directory: '/repo/sub', sessionId: 'ses_1' });
    await service.execute('knowledge.show', { kind: 'plan', id: 'plan-1', directory: '/other' }, '/repo/sub');
    expect(showPlan).toHaveBeenLastCalledWith(expect.objectContaining({ directory: '/other', sessionId: null }));
    showPlan.mockReturnValue(0);
    await expect(service.execute('knowledge.show', { kind: 'plan', id: 'plan-1' }, '/repo')).rejects.toMatchObject({ statusCode: 503 });
    runtime.readPlan.mockResolvedValue(null);
    await expect(service.execute('knowledge.show', { kind: 'plan', id: 'gone' }, '/repo')).rejects.toMatchObject({ statusCode: 404 });
    await expect(setup().service.execute('knowledge.show', { kind: 'plan', id: 'plan-1' }, '/repo')).rejects.toMatchObject({ statusCode: 503 });
  });

  it('reports missing entries and passes conflicts through', async () => {
    const { service, runtime } = setup();
    runtime.updateNote.mockResolvedValue(null);
    runtime.readPlan.mockResolvedValue(null);
    runtime.deleteNote.mockResolvedValue({ deleted: false });
    runtime.deletePlan.mockResolvedValue({ deleted: false });
    runtime.updateTodo.mockRejectedValue(Object.assign(new Error('Todo not found'), { status: 404 }));
    runtime.deleteTodo.mockRejectedValue(Object.assign(new Error('Todo not found'), { status: 404 }));
    for (const [action, input] of [
      ['knowledge.save', { kind: 'note', id: 'missing', body: 'New' }],
      ['knowledge.delete', { kind: 'note', id: 'missing' }], ['knowledge.delete', { kind: 'plan', id: 'missing' }],
      ['knowledge.save', { kind: 'todo', id: 'missing', completed: true }], ['knowledge.delete', { kind: 'todo', id: 'missing' }],
    ]) await expect(service.execute(action, input, '/repo')).rejects.toMatchObject({ statusCode: 404 });
    runtime.updatePlan.mockRejectedValue(new OpenChamberControlError('Plan changed', 409));
    await expect(service.execute('knowledge.save', { kind: 'plan', id: 'plan-1', body: '# P', expected: '' }, '/repo')).rejects.toMatchObject({ statusCode: 409 });
    runtime.updateNote.mockRejectedValue(Object.assign(new Error('Note changed'), { status: 409 }));
    await expect(service.execute('knowledge.save', { kind: 'note', id: 'note-1', body: 'New', expected: 'Note' }, '/repo')).rejects.toMatchObject({ statusCode: 409 });
    runtime.deleteTodo.mockRejectedValue(Object.assign(new Error('Dependencies cannot form a cycle'), { status: 409 }));
    await expect(service.execute('knowledge.delete', { kind: 'todo', id: 'todo-1' }, '/repo')).rejects.toMatchObject({ statusCode: 409 });
    runtime.readContext.mockRejectedValue(new Error('Stored knowledge is malformed'));
    await expect(service.execute('knowledge.list', {}, '/repo')).rejects.toMatchObject({ statusCode: 500, message: 'Stored knowledge is malformed' });
  });
});
