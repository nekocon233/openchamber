import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProjectContextDependencies, ProjectNote, ProjectTodo, StoredContext, StoredContextInput, StoredPlan } from './contracts.js';
import {
  hasErrorCode, isContextInput, isPlanInput, isTimestamp, PLAN_FILE_PATTERN, PROJECT_CONTEXT_VERSION,
  PROJECT_NOTE_MAX_ITEMS, PROJECT_PLAN_MAX_ITEMS, PROJECT_TODO_MAX_ITEMS,
} from './contracts.js';
import { PLAN_FILE_TOO_LARGE, readPlanFile } from './plan-file.js';
import { notesInput, parsePlanMarkdown, planLinksInput, planSessionsInput, todosInput } from './stored-inputs.js';
import { asNonEmptyString } from '../shared/guards.js';

type MigrationDependencies = Pick<ProjectContextDependencies, 'fsPromises' | 'path'> & {
  projectsDirPath: string;
  knowledgeDirPath: string;
  projectIdsOf: (storageId: string) => string[];
  resolveNotesTodosFile: (projectId: string) => Promise<string | null>;
  resolveSharedPlansDir: (projectId: string) => Promise<string | null>;
  warn: (message: string) => void;
};

type PlanSource = StoredPlan & { from: string };
type Source = {
  id: string;
  notes: ProjectNote[];
  todos: ProjectTodo[];
  plans: PlanSource[];
  planSessions: StoredContext['planSessions'];
  retire: () => Promise<void>;
};

const readJsonFile = async (fsPromises: MigrationDependencies['fsPromises'], file: string): Promise<StoredContextInput | null | 'missing'> => {
  let raw: string;
  try {
    raw = await fsPromises.readFile(file, 'utf8');
  } catch (error) {
    if (hasErrorCode(error) && error.code === 'ENOENT') return 'missing';
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  return isContextInput(parsed) ? parsed : null;
};

const sharedPlanIdsInput = z.unknown().transform((plans) => new Set((Array.isArray(plans) ? plans : []).flatMap((entry) => {
  if (!isPlanInput(entry) || entry.shared !== true) return [];
  const id = asNonEmptyString(entry.id);
  return id ? [id] : [];
})));

const ledgerInput = z.object({ sources: z.array(z.string()) }).catch({ sources: [] });
type MigrationLedger = { version: 1; sources: string[] };

export const migrateProjectKnowledge = async (deps: MigrationDependencies) => {
  const { fsPromises, path, projectsDirPath, knowledgeDirPath, warn } = deps;
  const contextPath = path.join(knowledgeDirPath, 'context.json');
  const plansDir = path.join(knowledgeDirPath, 'plans');
  const ledgerPath = path.join(knowledgeDirPath, 'migrated.json');

  const writeAtomic = async (file: string, value: StoredContext | MigrationLedger) => {
    const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
    await fsPromises.mkdir(path.dirname(file), { recursive: true });
    try {
      await fsPromises.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8');
      await fsPromises.rename(temporary, file);
    } catch (error) {
      await fsPromises.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };

  const readLedger = async () => {
    try {
      return ledgerInput.parse(JSON.parse(await fsPromises.readFile(ledgerPath, 'utf8')));
    } catch {
      return { sources: [] };
    }
  };
  const migrated = new Set((await readLedger()).sources);

  let entries: { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
  try {
    entries = await fsPromises.readdir(projectsDirPath, { withFileTypes: true });
  } catch (error) {
    if (hasErrorCode(error) && error.code === 'ENOENT') return;
    throw error;
  }
  const projectIdsOfStem = (stem: string) => [...new Set([stem, ...deps.projectIdsOf(stem)])];
  const now = Date.now();

  const storeSource = async (stem: string): Promise<Source | null> => {
    const storeDir = path.join(projectsDirPath, stem);
    const stored = await readJsonFile(fsPromises, path.join(storeDir, 'context.json'));
    if (stored === 'missing') return null;
    if (!stored) throw new Error(`${stem}/context.json is malformed`);
    const shared = sharedPlanIdsInput.parse(stored.plans);
    let sharedDir: string | null = null;
    if (shared.size > 0) {
      for (const projectId of projectIdsOfStem(stem)) {
        sharedDir = await deps.resolveSharedPlansDir(projectId).catch(() => null);
        if (sharedDir) break;
      }
    }
    const plans = planLinksInput.parse([stored.plans, now]).flatMap((plan) => {
      const folder = shared.has(plan.id) ? sharedDir : path.join(storeDir, 'plans');
      if (folder) return [{ ...plan, from: path.join(folder, plan.file) }];
      warn(`Plan ${plan.id} from store:${stem} is in a team plans folder that could not be found and was left out`);
      return [];
    });
    return {
      id: `store:${stem}`,
      notes: notesInput.parse([stored.notes, now]),
      todos: todosInput.parse([stored.todos, now]),
      plans,
      planSessions: planSessionsInput.parse(stored.planSessions),
      retire: async () => {
        await fsPromises.rename(path.join(storeDir, 'context.json'), path.join(storeDir, 'context.migrated.json'));
        await fsPromises.rename(path.join(storeDir, 'plans'), path.join(storeDir, 'plans.migrated')).catch((error) => {
          if (!hasErrorCode(error) || error.code !== 'ENOENT') throw error;
        });
      },
    };
  };

  const exists = (file: string) => fsPromises.access(file).then(() => true, () => false);
  const legacySource = async (stem: string): Promise<Source | null> => {
    const storeDir = path.join(projectsDirPath, stem);
    if (await exists(path.join(storeDir, 'context.json')) || await exists(path.join(storeDir, 'context.migrated.json'))) return null;
    const legacy = await readJsonFile(fsPromises, path.join(projectsDirPath, `${stem}.json`)).catch(() => null);
    if (!legacy || legacy === 'missing') return null;
    if (legacy.projectNotes === undefined && legacy.projectTodos === undefined && legacy.projectPlanFiles === undefined) return null;
    const plans: PlanSource[] = [];
    for (const entry of Array.isArray(legacy.projectPlanFiles) ? legacy.projectPlanFiles : []) {
      if (!isPlanInput(entry)) continue;
      const id = asNonEmptyString(entry.id);
      const absolutePath = asNonEmptyString(entry.path);
      if (!id || !absolutePath || !PLAN_FILE_PATTERN.test(path.basename(absolutePath))) continue;
      const file = path.basename(absolutePath);
      const inStore = path.join(projectsDirPath, stem, 'plans', file);
      const from = await readPlanFile(fsPromises, inStore) !== null ? inStore : absolutePath;
      plans.push({ id, file, title: 'Plan', createdAt: isTimestamp(entry.createdAt) ? entry.createdAt : now, pinned: false, from });
    }
    return {
      id: `legacy:${stem}`,
      notes: notesInput.parse([legacy.projectNotes, now]),
      todos: todosInput.parse([legacy.projectTodos, now]),
      plans,
      planSessions: {},
      retire: async () => {},
    };
  };

  const repositorySource = async (file: string): Promise<Source | null> => {
    const stored = await readJsonFile(fsPromises, file);
    if (stored === 'missing') return null;
    if (!stored) throw new Error(`${file} is malformed`);
    return {
      id: `repository:${file}`,
      notes: notesInput.parse([stored.notes, now]),
      todos: todosInput.parse([stored.todos, now]),
      plans: [],
      planSessions: {},
      retire: async () => {},
    };
  };

  const stems = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort();
  const configStems = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => entry.name.slice(0, -'.json'.length)).sort();
  const repositoryFiles = new Set<string>();
  for (const projectId of [...new Set([...stems.flatMap(projectIdsOfStem), ...configStems])]) {
    const file = await deps.resolveNotesTodosFile(projectId).catch(() => null);
    if (file) repositoryFiles.add(file);
  }
  const loaders: [string, () => Promise<Source | null>][] = [
    ...stems.map((stem): [string, () => Promise<Source | null>] => [`store:${stem}`, () => storeSource(stem)]),
    ...configStems.map((stem): [string, () => Promise<Source | null>] => [`legacy:${stem}`, () => legacySource(stem)]),
    ...[...repositoryFiles].sort().map((file): [string, () => Promise<Source | null>] => [`repository:${file}`, () => repositorySource(file)]),
  ];

  const mergeSource = async (source: Source) => {
    const target = await readJsonFile(fsPromises, contextPath);
    if (target === null) throw new Error('Stored knowledge is malformed');
    const current: StoredContext = target === 'missing'
      ? { version: PROJECT_CONTEXT_VERSION, notes: [], todos: [], plans: [], planSessions: {} }
      : {
        version: PROJECT_CONTEXT_VERSION,
        notes: notesInput.parse([target.notes, now]),
        todos: todosInput.parse([target.todos, now]),
        plans: planLinksInput.parse([target.plans, now]),
        planSessions: planSessionsInput.parse(target.planSessions),
      };

    const suffix = createHash('sha256').update(source.id).digest('hex').slice(0, 8);
    const renamedPlans = new Map<string, string>();
    const renamedTodos = new Map<string, string>();
    const sameJson = <Entry extends ProjectNote | ProjectTodo>(left: Entry, right: Entry) => JSON.stringify(left) === JSON.stringify(right);
    const plans: StoredPlan[] = [];
    for (const { from, ...plan } of source.plans) {
      const raw = await readPlanFile(fsPromises, from).catch((error) => {
        if (error instanceof Error && 'code' in error && error.code === PLAN_FILE_TOO_LARGE) return null;
        throw error;
      });
      if (raw === null) {
        warn(`Plan ${plan.id} from ${source.id} is missing or too large to open and was left out; its file stays at ${from}`);
        continue;
      }
      const existing = current.plans.find((entry) => entry.id === plan.id);
      if (existing && await readPlanFile(fsPromises, path.join(plansDir, existing.file)) === raw) continue;
      let file = plan.file;
      for (let attempt = 1; ; attempt += 1) {
        const there = await readPlanFile(fsPromises, path.join(plansDir, file));
        if (there === null || there === raw) break;
        file = plan.file.replace(/\.md$/, `-${attempt}.md`);
      }
      await fsPromises.mkdir(plansDir, { recursive: true });
      await fsPromises.writeFile(path.join(plansDir, file), raw, 'utf8');
      const id = existing ? `${plan.id}~${suffix}` : plan.id;
      if (id !== plan.id) renamedPlans.set(plan.id, id);
      plans.push({ ...plan, id, file, title: plan.title === 'Plan' ? parsePlanMarkdown(raw).title || 'Plan' : plan.title });
    }
    const relinkPlan = <T extends { planId?: string }>(entry: T): T => {
      const planId = entry.planId ? renamedPlans.get(entry.planId) : undefined;
      return planId ? { ...entry, planId } : entry;
    };
    const notes = source.notes.flatMap((note) => {
      const existing = current.notes.find((entry) => entry.id === note.id);
      if (existing && sameJson(existing, note)) return [];
      return [relinkPlan(existing ? { ...note, id: `${note.id}~${suffix}` } : note)];
    });
    for (const todo of source.todos) {
      const existing = current.todos.find((entry) => entry.id === todo.id);
      if (existing && !sameJson(existing, todo)) renamedTodos.set(todo.id, `${todo.id}~${suffix}`);
    }
    const todos = source.todos.flatMap((todo) => {
      const existing = current.todos.find((entry) => entry.id === todo.id);
      if (existing && sameJson(existing, todo)) return [];
      const moved: ProjectTodo = { ...todo, id: renamedTodos.get(todo.id) ?? todo.id };
      if (todo.dependsOn) moved.dependsOn = todo.dependsOn.map((dependency) => renamedTodos.get(dependency) ?? dependency);
      return [relinkPlan(moved)];
    });
    const planSessions = Object.fromEntries(Object.entries(source.planSessions).map(([planId, session]) => [renamedPlans.get(planId) ?? planId, session]));

    const next: StoredContext = {
      version: PROJECT_CONTEXT_VERSION,
      notes: [...current.notes, ...notes].sort((a, b) => b.createdAt - a.createdAt),
      todos: [
        ...current.todos.filter((todo) => !todo.completed), ...todos.filter((todo) => !todo.completed),
        ...current.todos.filter((todo) => todo.completed), ...todos.filter((todo) => todo.completed),
      ],
      plans: [...current.plans, ...plans],
      planSessions: { ...planSessions, ...current.planSessions },
    };
    if (next.notes.length > PROJECT_NOTE_MAX_ITEMS || next.todos.length > PROJECT_TODO_MAX_ITEMS || next.plans.length > PROJECT_PLAN_MAX_ITEMS) {
      warn(`Knowledge from ${source.id} was not migrated: together it would exceed ${PROJECT_NOTE_MAX_ITEMS} notes, ${PROJECT_TODO_MAX_ITEMS} todos or ${PROJECT_PLAN_MAX_ITEMS} plans`);
      return;
    }
    await writeAtomic(contextPath, next);
    migrated.add(source.id);
    await writeAtomic(ledgerPath, { version: 1, sources: [...migrated] });
    await source.retire();
  };

  for (const [id, load] of loaders) {
    if (migrated.has(id)) continue;
    try {
      const source = await load();
      if (source) await mergeSource(source);
    } catch (error) {
      warn(`Knowledge from ${id} was not migrated and will be retried: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
};
