import { asNonEmptyString } from '../shared/guards.js';
import { createPlanSummaryCache } from './plan-progress.js';
import { PLAN_FILE_MAX_BYTES, readPlanFile, writePlanFile } from './plan-file.js';
import { createContextImports } from './imports.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { withJsonTargets, writeJsonAtomic } from '../shared/atomic-json.js';
import { z } from 'zod';
import type { KnowledgeContext, NoteInput, PlanInput, ProjectContextDependencies, ProjectNote, ProjectTodo, PublicPlan, ReadPlan, StoredContext, StoredContextInput, TodoInput } from './contracts.js';
import {
  isContextInput, isTodoInput, isText, isBoolean, hasErrorCode, isNoteSource, hasRandomUuid, PROJECT_CONTEXT_VERSION,
  PROJECT_NOTE_BODY_MAX_LENGTH, PROJECT_NOTE_MAX_ITEMS, PROJECT_TODO_TEXT_MAX_LENGTH, PROJECT_PLAN_BODY_MAX_LENGTH, PROJECT_TODO_MAX_ITEMS, PROJECT_PLAN_MAX_ITEMS,
} from './contracts.js';
import { withLinks, withoutKey, parsePlanMarkdown, optionalTextInput, completedInput, planIdInput, dependsOnInput, clampLength, noteOriginInput, notesInput, todosInput, planTitleInput, formatPlanMarkdown, slugifyPlanTitle, planLinksInput, planSessionsInput, withoutRemovedDependencies, withPlanUnlinked } from './stored-inputs.js';

const createEmptyContext = (): StoredContext => ({
  version: PROJECT_CONTEXT_VERSION,
  notes: [],
  todos: [],
  plans: [],
  planSessions: {},
});

const mutationError = (message: string, status: number) => Object.assign(new Error(message), { status });
const writeOrigin = new AsyncLocalStorage<{ origin: 'user' }>();
export const withProjectContextUserOrigin = (run: () => void) => writeOrigin.run({ origin: 'user' }, run);

const insertTodoBeforeCompleted = (items: ProjectTodo[], item: ProjectTodo) => {
  const firstCompletedIndex = items.findIndex((todo) => todo.completed);
  if (firstCompletedIndex === -1) return [...items, item];
  return [...items.slice(0, firstCompletedIndex), item, ...items.slice(firstCompletedIndex)];
};

const todoTextInput = z.unknown().transform((value) => {
  const text = asNonEmptyString(value);
  if (!text) throw mutationError('text is required', 400);
  if (text.length > PROJECT_TODO_TEXT_MAX_LENGTH) {
    throw mutationError(`text must be at most ${PROJECT_TODO_TEXT_MAX_LENGTH} characters`, 400);
  }
  return text;
});

const planIdPatch = z.unknown().transform((value) => {
  const planId = planIdInput.safeParse(value);
  if (!planId.success) throw mutationError('planId must be a non-empty string or null', 400);
  return planId.data;
});

const dependsOnPatch = z.unknown().transform((value) => {
  const dependsOn = dependsOnInput.safeParse(value);
  if (!dependsOn.success) throw mutationError('dependsOn must be an array of todo ids', 400);
  return dependsOn.data && [...new Set(dependsOn.data)];
});

const assertTodoGraph = (previous: ProjectTodo[], next: ProjectTodo[]) => {
  const nextById = new Map(next.map((todo) => [todo.id, todo]));
  const previousById = new Map(previous.map((todo) => [todo.id, todo]));
  for (const todo of next) {
    for (const dependencyId of todo.dependsOn ?? []) {
      if (dependencyId === todo.id) throw mutationError('A todo cannot depend on itself', 400);
      const dependency = nextById.get(dependencyId);
      const before = previousById.get(todo.id);
      if (!dependency && !before?.dependsOn?.includes(dependencyId)) {
        throw mutationError(`Dependency ${dependencyId} not found`, 400);
      }
      const dependencyPlanId = dependency ? dependency.planId : before?.planId;
      if (!todo.planId || dependencyPlanId !== todo.planId) {
        throw mutationError('A dependency must link two todos of the same plan', 400);
      }
    }
  }
  const visited = new Map<string, 'done' | 'visiting'>();
  const visit = (todo: ProjectTodo) => {
    const id = todo.id;
    if (visited.get(id) === 'done') return;
    if (visited.get(id) === 'visiting') throw mutationError('Dependencies cannot form a cycle', 400);
    visited.set(id, 'visiting');
    for (const dependencyId of todo.dependsOn ?? []) {
      const dependency = nextById.get(dependencyId);
      if (dependency) visit(dependency);
    }
    visited.set(id, 'done');
  };
  for (const todo of next) visit(todo);
};

export const createProjectContextRuntime = (deps: ProjectContextDependencies) => {
  const { fsPromises, path, knowledgeDirPath, createId, onChanged } = deps;
  const contextPath = path.join(knowledgeDirPath, 'context.json');
  const plansDir = path.join(knowledgeDirPath, 'plans');

  const planSummaries = createPlanSummaryCache({ fsPromises, parseTitle: (raw) => parsePlanMarkdown(raw).title });

  const idFactory = createId ?? (() => (hasRandomUuid(globalThis.crypto)
    ? crypto.randomUUID()
    : `plan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`));

  const listeners = new Set<(hint?: { origin: 'user' }) => void>();
  const subscribe = (listener: (hint?: { origin: 'user' }) => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const notify = () => {
    onChanged?.();
    for (const listener of listeners) listener(writeOrigin.getStore());
  };

  let queue: Promise<void> = Promise.resolve();
  const withWriteLock = <T>(mutate: () => Promise<T>): Promise<T> => {
    const run = queue.then(() => withJsonTargets(fsPromises, [contextPath], mutate));
    queue = run.then(() => {}, () => {});
    return run;
  };

  const readJson = async (filePath: string): Promise<{ missing: true; value: null } | { missing: false; value: StoredContextInput | null }> => {
    let raw;
    try {
      raw = await fsPromises.readFile(filePath, 'utf8');
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') return { missing: true, value: null };
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return { missing: false, value: isContextInput(parsed) ? parsed : null };
    } catch {
      return { missing: false, value: null };
    }
  };

  const readContextJson = async (filePath: string) => {
    const stored = await readJson(filePath);
    if (stored.value && ('entries' in stored.value || 'lastRunAt' in stored.value)) {
      throw mutationError('Project context points to an agent memory file', 409);
    }
    return stored;
  };
  const writeContextJson = (filePath: string, value: StoredContextInput, links: 'follow' | 'replace' = 'follow') => writeJsonAtomic(fsPromises, filePath, JSON.stringify(value, null, 2), links);

  const readStoredContext = async (strict = false): Promise<StoredContext> => {
    const stored = await readContextJson(contextPath);
    if (stored.missing) return createEmptyContext();
    if (!stored.value) throw new Error('Stored knowledge is malformed');
    const storedAt = strict ? 0 : Date.now();
    const notes = notesInput.parse([stored.value.notes, storedAt]);
    const todos = todosInput.parse([stored.value.todos, storedAt]);
    const plans = planLinksInput.parse([stored.value.plans, storedAt]);
    const rawNotes = isText(stored.value.notes) ? undefined : stored.value.notes;
    const lists = [[rawNotes, notes.length], [stored.value.todos, todos.length], [stored.value.plans, plans.length]] as const;
    if (strict && lists.some(([raw, length]) => raw !== undefined && (!Array.isArray(raw) || raw.length !== length))) {
      throw new Error('Stored knowledge has incomplete lists');
    }
    return { version: PROJECT_CONTEXT_VERSION, notes, todos, plans, planSessions: planSessionsInput.parse(stored.value.planSessions) };
  };

  const readContext = async (): Promise<KnowledgeContext> => {
    const { planSessions, ...stored } = await readStoredContext();
    const plans = await Promise.all(stored.plans.map(async (plan): Promise<PublicPlan> => {
      const progress = await planSummaries.summaryOf(path.join(plansDir, plan.file)).then((summary) => summary?.progress ?? null, () => null);
      const session = planSessions[plan.id];
      const publicPlan: PublicPlan = { ...plan };
      if (progress) publicPlan.progress = progress;
      if (session) publicPlan.session = session;
      return publicPlan;
    }));
    return { ...stored, plans };
  };

  const publicPlanOf = async (planId: string) => {
    const context = await readContext();
    return { plan: context.plans.find((entry) => entry.id === planId) ?? null, context };
  };

  const writeContext = async (context: StoredContext) => {
    await writeContextJson(contextPath, {
      version: PROJECT_CONTEXT_VERSION,
      notes: context.notes,
      todos: context.todos,
      plans: context.plans,
      planSessions: context.planSessions ?? {},
    });
    notify();
  };

  const planExists = (current: StoredContext, planId: string) => current.plans.some((entry) => entry.id === planId);

  const assertNewPlanLinksExist = (current: StoredContext, previous: { id: string; planId?: string }[], next: { id: string; planId?: string }[]) => {
    const previousById = new Map(previous.map((entry) => [entry.id, entry]));
    for (const { id, planId } of next) {
      if (!planId || planId === previousById.get(id)?.planId) continue;
      if (!planExists(current, planId)) throw mutationError(`Plan ${planId} not found`, 400);
    }
  };

  const assertTodosWrite = (current: StoredContext, todos: ProjectTodo[]) => {
    assertTodoGraph(current.todos, todos);
    assertNewPlanLinksExist(current, current.todos, todos);
  };

  const saveTodos = async (todos: TodoInput[]) => {
    const entries = Array.isArray(todos) ? todos : [];
    for (const entry of entries) {
      planIdPatch.parse(entry?.planId);
      dependsOnPatch.parse(entry?.dependsOn);
    }
    return withWriteLock(async () => {
      const now = Date.now();
      const current = await readStoredContext();
      const stored = new Map(current.todos.map((todo) => [todo.id, todo]));
      const merged = entries.map((entry) => {
        const entryId = isTodoInput(entry) ? asNonEmptyString(entry.id) : null;
        const existing = entryId ? stored.get(entryId) : undefined;
        if (!existing) return entry;
        return {
          ...entry,
          planId: entry.planId === undefined ? existing.planId : entry.planId,
          dependsOn: entry.dependsOn === undefined ? existing.dependsOn : entry.dependsOn,
        };
      });
      const next = { ...current, todos: withoutRemovedDependencies(current.todos, todosInput.parse([merged, now])) };
      assertTodosWrite(current, next.todos);
      await writeContext(next);
      return next;
    });
  };

  const createTodo = async (value: TodoInput) => {
    const text = todoTextInput.parse(value?.text);
    const requestedId = asNonEmptyString(value?.id);
    const links = { planId: planIdPatch.parse(value?.planId), dependsOn: dependsOnPatch.parse(value?.dependsOn) };
    return withWriteLock(async () => {
      const current = await readStoredContext();
      if (current.todos.length >= PROJECT_TODO_MAX_ITEMS) {
        throw mutationError(`Knowledge can hold at most ${PROJECT_TODO_MAX_ITEMS} todos`, 400);
      }
      const id = requestedId && !current.todos.some((todo) => todo.id === requestedId) ? requestedId : idFactory();
      const todo = withLinks({ id, text, completed: value?.completed === true, createdAt: Date.now() }, links);
      const next = { ...current, todos: todo.completed ? [...current.todos, todo] : insertTodoBeforeCompleted(current.todos, todo) };
      assertTodosWrite(current, next.todos);
      await writeContext(next);
      return { todo, context: next };
    });
  };

  const updateTodo = async (todoId: string, patch: TodoInput) => {
    const id = asNonEmptyString(todoId);
    if (!id) throw mutationError('todoId is required', 400);
    const hasText = patch?.text !== undefined;
    const hasCompleted = patch?.completed !== undefined;
    const links = { planId: planIdPatch.parse(patch?.planId), dependsOn: dependsOnPatch.parse(patch?.dependsOn) };
    if (!hasText && !hasCompleted && links.planId === undefined && links.dependsOn === undefined) {
      throw mutationError('text, completed, planId or dependsOn is required', 400);
    }
    const text = hasText ? todoTextInput.parse(patch.text) : null;
    const completed = completedInput.safeParse(patch?.completed);
    if (hasCompleted && !completed.success) {
      throw mutationError('completed must be a boolean', 400);
    }
    return withWriteLock(async () => {
      const current = await readStoredContext();
      const existing = current.todos.find((todo) => todo.id === id);
      if (!existing) throw mutationError('Todo not found', 404);
      const updated = withLinks({ ...existing }, links);
      if (text !== null) updated.text = text;
      if (hasCompleted && completed.success) updated.completed = completed.data;
      let todos;
      if (updated.completed !== existing.completed) {
        const remaining = current.todos.filter((todo) => todo.id !== id);
        todos = updated.completed ? [...remaining, updated] : insertTodoBeforeCompleted(remaining, updated);
      } else {
        todos = current.todos.map((todo) => todo.id === id ? updated : todo);
      }
      const next = { ...current, todos };
      assertTodosWrite(current, todos);
      await writeContext(next);
      return next;
    });
  };

  const deleteTodo = async (todoId: string) => {
    const id = asNonEmptyString(todoId);
    if (!id) throw mutationError('todoId is required', 400);
    return withWriteLock(async () => {
      const current = await readStoredContext();
      if (!current.todos.some((todo) => todo.id === id)) throw mutationError('Todo not found', 404);
      const next = { ...current, todos: withoutRemovedDependencies(current.todos, current.todos.filter((todo) => todo.id !== id)) };
      await writeContext(next);
      return next;
    });
  };

  const createNote = async (value: NoteInput) => {
    const body = clampLength(isText(value?.body) ? value.body : '', PROJECT_NOTE_BODY_MAX_LENGTH).trim();
    if (!body) {
      throw new Error('body is required');
    }
    const planId = planIdPatch.parse(value?.planId);

    return withWriteLock(async () => {
      const now = Date.now();
      const current = await readStoredContext();
      if (current.notes.length >= PROJECT_NOTE_MAX_ITEMS) {
        throw mutationError(`Knowledge can hold at most ${PROJECT_NOTE_MAX_ITEMS} notes`, 400);
      }

      const origin = noteOriginInput.parse(value?.origin);
      const noteValue: ProjectNote = {
        id: idFactory(),
        body,
        createdAt: now,
        updatedAt: now,
        source: isNoteSource(value?.source) ? value.source : 'manual',
        pinned: false,
      };
      if (origin) noteValue.origin = origin;
      const note = withLinks(noteValue, { planId });

      const next = { ...current, notes: [note, ...current.notes] };
      assertNewPlanLinksExist(current, current.notes, [note]);
      await writeContext(next);
      return { note, context: next };
    });
  };

  const updateNote = async (noteId: string, patch: NoteInput, options: { expectedBody?: unknown } = {}) => {
    const id = asNonEmptyString(noteId);
    if (!id) {
      throw new Error('noteId is required');
    }
    const patchBody = patch?.body;
    const patchPinned = patch?.pinned;
    const hasBody = isText(patchBody);
    const hasPinned = isBoolean(patchPinned);
    const planId = planIdPatch.parse(patch?.planId);
    if (!hasBody && !hasPinned && planId === undefined) {
      throw new Error('body, pinned or planId is required');
    }
    const body = hasBody ? clampLength(patchBody, PROJECT_NOTE_BODY_MAX_LENGTH).trim() : null;
    if (hasBody && !body) {
      throw new Error('body is required');
    }
    const expectedBody = optionalTextInput.safeParse(options.expectedBody);
    if (!expectedBody.success) {
      throw mutationError('expectedBody must be a string', 400);
    }

    return withWriteLock(async () => {
      const now = Date.now();
      const current = await readStoredContext();
      const existing = current.notes.find((note) => note.id === id);
      if (!existing) {
        return null;
      }
      if (expectedBody.data !== undefined && expectedBody.data !== existing.body) {
        throw mutationError('Note changed; reload before saving', 409);
      }

      const noteValue = { ...existing };
      if (body !== null) {
        noteValue.body = body;
        noteValue.updatedAt = now;
      }
      if (hasPinned) noteValue.pinned = patchPinned;
      const note = withLinks(noteValue, { planId });
      const next = { ...current, notes: current.notes.map((entry) => (entry.id === id ? note : entry)) };
      assertNewPlanLinksExist(current, current.notes, [note]);
      await writeContext(next);
      return { note, context: next };
    });
  };

  const deleteNote = async (noteId: string) => {
    const id = asNonEmptyString(noteId);
    if (!id) {
      throw new Error('noteId is required');
    }

    return withWriteLock(async () => {
      const current = await readStoredContext();
      if (!current.notes.some((note) => note.id === id)) {
        return { deleted: false, context: current };
      }
      const next = { ...current, notes: current.notes.filter((note) => note.id !== id) };
      await writeContext(next);
      return { deleted: true, context: next };
    });
  };

  const readPlan = async (planId: string): Promise<ReadPlan | null> => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }
    const link = (await readStoredContext()).plans.find((entry) => entry.id === id);
    if (!link) return null;
    const planPath = path.join(plansDir, link.file);
    const raw = await readPlanFile(fsPromises, planPath);
    if (raw === null) return null;
    const parsed = parsePlanMarkdown(raw);
    return { id: link.id, file: link.file, path: planPath, createdAt: link.createdAt, title: parsed.title, body: parsed.body, raw };
  };

  const updatePlan = async (planId: string, value: PlanInput, options: { expectedRaw?: unknown } = {}) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }
    if (!isText(value?.raw)) {
      throw new Error('raw is required');
    }
    const expectedRaw = optionalTextInput.safeParse(options.expectedRaw);
    if (!expectedRaw.success) {
      throw mutationError('expectedRaw must be a string', 400);
    }
    const raw = value.raw;
    if (Buffer.byteLength(raw, 'utf8') > PLAN_FILE_MAX_BYTES) throw mutationError('Plan markdown is too large', 400);

    return withWriteLock(async () => {
      const current = await readStoredContext();
      const link = current.plans.find((entry) => entry.id === id);
      if (!link) {
        return null;
      }
      const written = await writePlanFile(fsPromises, path.join(plansDir, link.file), raw, expectedRaw.data);
      if (written === 'changed') throw mutationError('Plan changed; reload before saving', 409);
      if (written === null) return null;

      const parsed = parsePlanMarkdown(raw);
      const nextLink = { ...link, title: parsed.title, updatedAt: Math.max(Date.now(), (link.updatedAt ?? 0) + 1) };
      await writeContext({ ...current, plans: current.plans.map((entry) => (entry.id === id ? nextLink : entry)) });
      const { plan, context } = await publicPlanOf(id);
      return { plan: plan ?? nextLink, context, title: parsed.title, body: parsed.body, raw };
    });
  };

  const createPlan = async (value: PlanInput) => {
    const title = planTitleInput.parse(value?.title) || 'Plan';
    const body = clampLength(isText(value?.body) ? value.body : '', PROJECT_PLAN_BODY_MAX_LENGTH);

    return withWriteLock(async () => {
      const current = await readStoredContext();
      if (current.plans.length >= PROJECT_PLAN_MAX_ITEMS) {
        throw mutationError(`Knowledge can hold at most ${PROJECT_PLAN_MAX_ITEMS} plans`, 400);
      }
      const createdAt = Date.now();
      await fsPromises.mkdir(plansDir, { recursive: true });

      const baseName = `${createdAt}-${slugifyPlanTitle(title)}`;
      let file = `${baseName}.md`;
      let attempt = 1;
      while (current.plans.some((entry) => entry.file === file)) {
        file = `${baseName}-${attempt}.md`;
        attempt += 1;
      }

      await fsPromises.writeFile(path.join(plansDir, file), formatPlanMarkdown(title, body), 'utf8');

      const link = { id: idFactory(), file, title, createdAt, pinned: false };
      await writeContext({ ...current, plans: [link, ...current.plans] });
      const { plan, context } = await publicPlanOf(link.id);
      return { plan: plan ?? link, context };
    });
  };

  const setPlanPinned = async (planId: string, pinned: boolean) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }

    return withWriteLock(async () => {
      const current = await readStoredContext();
      const existing = current.plans.find((entry) => entry.id === id);
      if (!existing) {
        return null;
      }
      const plan = { ...existing, pinned: pinned === true };
      await writeContext({ ...current, plans: current.plans.map((entry) => (entry.id === id ? plan : entry)) });
      const committed = await publicPlanOf(id);
      return { plan: committed.plan ?? plan, context: committed.context };
    });
  };

  const deletePlan = async (planId: string) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }

    return withWriteLock(async () => {
      const current = await readStoredContext();
      const link = current.plans.find((entry) => entry.id === id);
      if (!link) {
        return { deleted: false, context: await readContext() };
      }
      await writeContext({
        ...withPlanUnlinked(current, id),
        plans: current.plans.filter((entry) => entry.id !== id),
        planSessions: withoutKey(current.planSessions, id),
      });
      await fsPromises.rm(path.join(plansDir, link.file), { force: true });
      return { deleted: true, context: await readContext() };
    });
  };

  const setPlanSession = async (planId: string, value: { sessionId?: unknown }) => {
    const id = asNonEmptyString(planId);
    if (!id) throw new Error('planId is required');
    const clear = value?.sessionId === null;
    const sessionId = asNonEmptyString(value?.sessionId);
    if (!clear && !sessionId) throw mutationError('sessionId is required', 400);

    return withWriteLock(async () => {
      const current = await readStoredContext();
      if (!planExists(current, id)) return null;
      if (clear && !current.planSessions[id]) return publicPlanOf(id);
      await writeContext({
        ...current,
        planSessions: clear || sessionId === null
          ? withoutKey(current.planSessions, id)
          : { ...current.planSessions, [id]: { sessionId, linkedAt: Date.now() } },
      });
      return publicPlanOf(id);
    });
  };

  const imports = createContextImports({
    fsPromises,
    plansDir,
    readStoredContext: () => readStoredContext(true),
    withWriteLock,
    planExists,
    assertTodoGraph,
    async writePersonalContext(context) {
      await writeContextJson(contextPath, context);
      notify();
    },
  });
  return {
    ...imports, knowledgeDirPath, subscribe,
    readContext, setPlanSession,
    saveTodos, createTodo, updateTodo, deleteTodo, createNote, updateNote, deleteNote,
    readPlan, updatePlan, createPlan, setPlanPinned, deletePlan, contextPath, plansDir,
  };
};
