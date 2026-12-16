import path from 'node:path';

import type { ProjectContextDependencies, ProjectNote, ProjectTodo, StoredContext, StoredPlan } from './contracts.js';
import { PROJECT_NOTE_MAX_ITEMS, PROJECT_PLAN_MAX_ITEMS, PROJECT_TODO_MAX_ITEMS } from './contracts.js';
import { readPlanFile } from './plan-file.js';
import { notesInput, planLinksInput, todosInput, withPlanUnlinked, withoutKey } from './stored-inputs.js';

type PersonalPlan = { plan: StoredPlan; raw: string };
type ContextEntry = ProjectNote | ProjectTodo;
type ContextKind = 'notes' | 'todos';
type ImportResult = 'changed' | 'applied' | 'invalid' | 'missing-dependency';
type Condition<Entry> = (entry: Entry | null) => boolean;

type Dependencies = {
  fsPromises: ProjectContextDependencies['fsPromises'];
  plansDir: string;
  readStoredContext(): Promise<StoredContext>;
  withWriteLock<T>(run: () => Promise<T>): Promise<T>;
  writePersonalContext(context: StoredContext): Promise<void>;
  planExists(context: StoredContext, planId: string): boolean;
  assertTodoGraph(previous: ProjectTodo[], next: ProjectTodo[]): void;
};

const replace = <Entry extends { id: string }>(entries: Entry[], id: string, value: Entry | null) => {
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) return value ? [...entries, value] : entries;
  return value ? entries.map((entry) => entry.id === id ? value : entry) : entries.filter((entry) => entry.id !== id);
};

export const createContextImports = (deps: Dependencies) => {
  const atomicPlanWrite = async (file: string, raw: string) => {
    await deps.fsPromises.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp-${crypto.randomUUID()}`;
    try {
      await deps.fsPromises.writeFile(temporary, raw, { flag: 'wx' });
      await deps.fsPromises.rename(temporary, file);
    } finally {
      await deps.fsPromises.rm(temporary, { force: true });
    }
  };
  const loadPlan = async (plan: StoredPlan): Promise<PersonalPlan> => {
    const raw = await readPlanFile(deps.fsPromises, path.join(deps.plansDir, plan.file));
    if (raw === null) throw new Error('Personal plan file is unavailable');
    return { plan, raw };
  };
  const readPersonalEntries = (kind: ContextKind) => deps.withWriteLock(async () => (await deps.readStoredContext())[kind]);
  const listPersonalPlans = () => deps.withWriteLock(async () => {
    const { plans } = await deps.readStoredContext();
    return Promise.all(plans.map(async (plan) => {
      try {
        const stat = await deps.fsPromises.lstat(path.join(deps.plansDir, plan.file), { bigint: true });
        const stamp = stat.isFile() ? `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}` : null;
        return { plan, stamp };
      } catch {
        return { plan, stamp: null };
      }
    }));
  });
  const readPersonalPlan = (id: string) => deps.withWriteLock(async () => {
    const { plans } = await deps.readStoredContext();
    const plan = plans.find((entry) => entry.id === id);
    return plan ? loadPlan(plan) : null;
  });
  const importPersonalEntry = (kind: ContextKind, id: string, value: ContextEntry | null,
    matches: Condition<ContextEntry>): Promise<ImportResult> => deps.withWriteLock(async () => {
    const current = await deps.readStoredContext();
    const entries: ContextEntry[] = current[kind];
    if (!matches(entries.find((entry) => entry.id === id) ?? null)) return 'changed';
    if (value && value.id !== id) return 'invalid';
    const input = replace(entries, id, value);
    if (kind === 'notes') {
      const notes = notesInput.parse([input, 0]);
      if (input.length > PROJECT_NOTE_MAX_ITEMS || notes.length !== input.length) return 'invalid';
      await deps.writePersonalContext({ ...current, notes });
    } else {
      const todos = todosInput.parse([input, 0]);
      if (input.length > PROJECT_TODO_MAX_ITEMS || todos.length !== input.length) return 'invalid';
      const entry = todos.find((todo) => todo.id === id);
      if (entry?.planId && !deps.planExists(current, entry.planId)) return 'missing-dependency';
      if (entry?.dependsOn?.some((target) => !todos.some((todo) => todo.id === target))) return 'missing-dependency';
      if (!entry && todos.some((todo) => todo.dependsOn?.includes(id))) return 'missing-dependency';
      try {
        deps.assertTodoGraph(current.todos, todos);
      } catch {
        return 'invalid';
      }
      await deps.writePersonalContext({ ...current, todos });
    }
    return 'applied';
  });
  const importPersonalPlan = (id: string, value: PersonalPlan | null,
    matches: Condition<PersonalPlan>): Promise<ImportResult> => deps.withWriteLock(async () => {
    const current = await deps.readStoredContext();
    const existing = current.plans.find((entry) => entry.id === id);
    const previous = existing ? await loadPlan(existing) : null;
    if (!matches(previous)) return 'changed';
    if (value && value.plan.id !== id) return 'invalid';
    const input = replace(current.plans, id, value?.plan ?? null);
    const plans = planLinksInput.parse([input, 0]);
    if (input.length > PROJECT_PLAN_MAX_ITEMS || plans.length !== input.length) return 'invalid';
    if (!value) {
      if (!existing) return 'applied';
      await deps.writePersonalContext({ ...withPlanUnlinked(current, id), plans, planSessions: withoutKey(current.planSessions, id) });
      await deps.fsPromises.rm(path.join(deps.plansDir, existing.file), { force: true });
      return 'applied';
    }

    const file = path.join(deps.plansDir, value.plan.file);
    const content = await readPlanFile(deps.fsPromises, file);
    if (existing?.file === value.plan.file && content !== previous?.raw) return 'changed';
    if (existing?.file !== value.plan.file && content !== value.raw) {
      const taken = await deps.fsPromises.lstat(file).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return false;
      });
      if (taken) return 'invalid';
    }
    if (content !== value.raw) await atomicPlanWrite(file, value.raw);
    try {
      await deps.writePersonalContext({ ...current, plans });
    } catch (error) {
      if (content !== value.raw && await readPlanFile(deps.fsPromises, file) === value.raw) {
        if (content === null) await deps.fsPromises.rm(file, { force: true });
        else await atomicPlanWrite(file, content);
      }
      throw error;
    }
    return 'applied';
  });
  return { readPersonalEntries, listPersonalPlans, readPersonalPlan, importPersonalEntry, importPersonalPlan };
};
