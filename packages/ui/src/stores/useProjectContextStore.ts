import { create } from 'zustand';
import { getRuntimeKey } from '@/lib/runtime-switch';

import {
  createProjectNote,
  createProjectPlan,
  deleteProjectNote,
  deleteProjectPlan,
  fetchProjectContext,
  linkProjectPlanSession,
  saveProjectTodos,
  setProjectPlanPinned,
  updateProjectNote,
  updateProjectPlan,
  writeProjectTodo,
  type ProjectNote,
  type ProjectNoteSource,
  type ProjectPlanLink,
  type ProjectTodoChange,
  type ProjectTodoItem,
} from '@/lib/projectContextApi';

interface ProjectContextEntry {
  notes: ProjectNote[];
  todos: ProjectTodoItem[];
  plans: ProjectPlanLink[];
  loaded: boolean;
  plansLoaded: boolean;
  loading: boolean;
  error: string | null;
}

interface MutationFlags {
  notes: boolean;
  todos: boolean;
  plans: boolean;
  revisions: { notes: number; todos: number; plans: number };
}

interface ProjectContextState {
  entry: ProjectContextEntry;
}

interface ProjectContextActions {
  load: (options?: { force?: boolean }) => Promise<void>;
  saveTodos: (todos: ProjectTodoItem[], change?: ProjectTodoChange) => Promise<boolean>;
  createNote: (
    value: { body: string; source?: ProjectNoteSource; origin?: { sessionId: string; messageId?: string } },
    expectedRuntimeKey?: string,
  ) => Promise<ProjectNote | null>;
  saveNoteBody: (noteId: string, body: string, expectedRuntimeKey?: string) => Promise<boolean>;
  setNotePinned: (noteId: string, pinned: boolean) => Promise<boolean>;
  deleteNote: (noteId: string) => Promise<boolean>;
  createPlan: (value: { title: string; body: string }, expectedRuntimeKey?: string) => Promise<ProjectPlanLink | null>;
  savePlan: (planId: string, raw: string, expectedRuntimeKey?: string) => Promise<boolean>;
  setPlanPinned: (planId: string, pinned: boolean) => Promise<boolean>;
  deletePlan: (planId: string) => Promise<boolean>;
  linkPlanSession: (planId: string, sessionId: string) => Promise<boolean>;
  reset: () => void;
}

type ProjectContextStore = ProjectContextState & ProjectContextActions;

export const EMPTY_PROJECT_CONTEXT_ENTRY: ProjectContextEntry = {
  notes: [],
  todos: [],
  plans: [],
  loaded: false,
  plansLoaded: false,
  loading: false,
  error: null,
};

const createMutationFlags = (): MutationFlags => ({
  notes: false, todos: false, plans: false, revisions: { notes: 0, todos: 0, plans: 0 },
});

let writeTail: Promise<unknown> | undefined;
let mutationFlags = createMutationFlags();

const enqueueWrite = <T>(field: 'notes' | 'todos' | 'plans', operation: () => Promise<T>): Promise<T> => {
  const flags = mutationFlags;
  const next = (writeTail ?? Promise.resolve()).then(operation, operation).then((result) => {
    flags.revisions[field] += 1;
    return result;
  });
  writeTail = next.catch(() => undefined);
  return next;
};

const errorMessage = (error: unknown, fallback: string): string => (
  error instanceof Error && error.message ? error.message : fallback
);

export const useProjectContextStore = create<ProjectContextStore>((set, get) => {
  let generation = 0;
  const currentScope = () => {
    const epoch = generation;
    const runtime = getRuntimeKey();
    return () => epoch === generation && runtime === getRuntimeKey();
  };
  let pendingLoad: { promise: Promise<void>; refresh: () => void } | null = null;
  const bodySaves = new Map<string, { stored: string; open: number }>();
  const patchEntry = (patch: Partial<ProjectContextEntry>) => {
    set((state) => ({ entry: { ...state.entry, ...patch } }));
  };
  const currentEntry = (): ProjectContextEntry => get().entry;

  return {
    entry: EMPTY_PROJECT_CONTEXT_ENTRY,

    load: (options = {}) => {
      if (pendingLoad) {
        if (options.force) pendingLoad.refresh();
        return pendingLoad.promise;
      }
      if (currentEntry().loaded && !options.force) return Promise.resolve();

      const startedGeneration = generation;
      const runtimeKey = getRuntimeKey();
      const current = () => startedGeneration === generation && runtimeKey === getRuntimeKey();
      let refreshAgain = options.force === true;
      const promise = Promise.resolve().then(async () => {
        do {
          const forced = refreshAgain;
          refreshAgain = false;
          if (forced) {
            while (current()) {
              const writes = writeTail;
              if (writes) await writes;
              if (writes === writeTail) break;
            }
          }
          if (!current()) return;
          const revisions = { ...mutationFlags.revisions };

          try {
            const data = await fetchProjectContext();
            if (!current()) return;
            if (refreshAgain) continue;
            const flags = mutationFlags;
            if (forced && (flags.notes || flags.todos || flags.plans)) {
              refreshAgain = true;
              continue;
            }
            const committed = currentEntry();
            patchEntry({
              notes: flags.notes || flags.revisions.notes !== revisions.notes ? committed.notes : data.notes,
              todos: flags.todos || flags.revisions.todos !== revisions.todos ? committed.todos : data.todos,
              plans: data.sharedPlansError || flags.plans || flags.revisions.plans !== revisions.plans ? committed.plans : data.plans,
              loaded: true,
              plansLoaded: committed.plansLoaded || (!data.sharedPlansError && !flags.plans && flags.revisions.plans === revisions.plans),
              error: null,
            });
          } catch (error) {
            if (!current()) return;
            patchEntry({ error: errorMessage(error, 'Failed to load knowledge') });
          }
        } while (refreshAgain && current());
      }).finally(() => {
        if (pendingLoad?.promise === promise) pendingLoad = null;
        if (current()) patchEntry({ loading: false });
      });
      pendingLoad = {
        promise,
        refresh: () => { refreshAgain = true; },
      };
      patchEntry({ loading: true });
      return promise;
    },

    saveTodos: async (todos, change) => {
      const requestGeneration = generation;
      const runtime = getRuntimeKey();
      const isCurrent = () => requestGeneration === generation && runtime === getRuntimeKey();

      const previous = currentEntry().todos;
      patchEntry({ todos, error: null });

      const flags = mutationFlags;
      flags.todos = true;
      let refreshAfterWrite = false;

      try {
        const committed = await enqueueWrite('todos', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return change ? writeProjectTodo(change) : saveProjectTodos(todos);
        });
        if (!isCurrent()) return false;
        if (committed) {
          patchEntry({ todos: committed.todos, loaded: true });
        } else {
          refreshAfterWrite = true;
          if (change?.kind === 'edit') return false;
        }
        return true;
      } catch (error) {
        if (!isCurrent()) return false;
        patchEntry({
          todos: previous,
          error: errorMessage(error, 'Failed to save todos'),
        });
        if (!change) refreshAfterWrite = true;
        return false;
      } finally {
        flags.todos = false;
        if (refreshAfterWrite && isCurrent()) void get().load({ force: true });
      }
    },

    createNote: async (value, expectedRuntimeKey = getRuntimeKey()) => {
      const epoch = generation;
      const isCurrent = () => epoch === generation && expectedRuntimeKey === getRuntimeKey();
      if (!isCurrent()) return null;
      const body = value.body.trim();
      if (!body) return null;

      const flags = mutationFlags;
      flags.notes = true;

      try {
        const { note, context } = await enqueueWrite('notes', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return createProjectNote({ ...value, body });
        });
        if (isCurrent()) patchEntry({ notes: context.notes, loaded: true, error: null });
        return note;
      } catch (error) {
        if (isCurrent()) patchEntry({ error: errorMessage(error, 'Failed to create note') });
        return null;
      } finally {
        flags.notes = false;
      }
    },

    saveNoteBody: async (noteId, body, expectedRuntimeKey = getRuntimeKey()) => {
      const epoch = generation;
      const isCurrent = () => epoch === generation && expectedRuntimeKey === getRuntimeKey();
      if (!isCurrent()) return false;
      const trimmed = body.trim();
      if (!trimmed) return false;

      const notes = currentEntry().notes;
      const save = bodySaves.get(noteId) ?? { stored: notes.find((note) => note.id === noteId)?.body ?? trimmed, open: 0 };
      save.open += 1;
      bodySaves.set(noteId, save);
      patchEntry({
        notes: notes.map((note) => (note.id === noteId ? { ...note, body: trimmed } : note)),
        error: null,
      });

      const flags = mutationFlags;
      flags.notes = true;

      try {
        const saved = await enqueueWrite('notes', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return updateProjectNote(noteId, { body: trimmed });
        });
        if (!isCurrent()) return Boolean(saved);
        if (!saved) {
          patchEntry({ notes: currentEntry().notes.filter((note) => note.id !== noteId) });
          return false;
        }
        save.stored = saved.body;
        patchEntry({
          notes: currentEntry().notes.map((note) => (note.id === noteId ? saved : note)),
        });
        return true;
      } catch (error) {
        if (isCurrent()) {
          const current = currentEntry().notes;
          patchEntry({
            notes: save.open > 1 ? current : current.map((note) => (note.id === noteId ? { ...note, body: save.stored } : note)),
            error: errorMessage(error, 'Failed to save note'),
          });
        }
        return false;
      } finally {
        flags.notes = false;
        save.open -= 1;
        if (save.open === 0 && bodySaves.get(noteId) === save) bodySaves.delete(noteId);
      }
    },

    setNotePinned: async (noteId, pinned) => {
      const isCurrent = currentScope();
      const previous = currentEntry().notes;
      patchEntry({
        notes: previous.map((note) => (note.id === noteId ? { ...note, pinned } : note)),
        error: null,
      });

      const flags = mutationFlags;
      flags.notes = true;

      try {
        const saved = await enqueueWrite('notes', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return updateProjectNote(noteId, { pinned });
        });
        if (!isCurrent()) return Boolean(saved);
        if (!saved) {
          patchEntry({ notes: currentEntry().notes.filter((note) => note.id !== noteId) });
          return false;
        }
        patchEntry({
          notes: currentEntry().notes.map((note) => (note.id === noteId ? saved : note)),
        });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ notes: previous, error: errorMessage(error, 'Failed to save note') });
        return false;
      } finally {
        flags.notes = false;
      }
    },

    deleteNote: async (noteId) => {
      const isCurrent = currentScope();
      const previous = currentEntry().notes;
      patchEntry({ notes: previous.filter((note) => note.id !== noteId), error: null });

      const flags = mutationFlags;
      flags.notes = true;

      try {
        const context = await enqueueWrite('notes', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return deleteProjectNote(noteId);
        });
        if (isCurrent()) patchEntry({ notes: context.notes });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ notes: previous, error: errorMessage(error, 'Failed to delete note') });
        return false;
      } finally {
        flags.notes = false;
      }
    },

    createPlan: async (value, expectedRuntimeKey = getRuntimeKey()) => {
      const epoch = generation;
      const isCurrent = () => epoch === generation && expectedRuntimeKey === getRuntimeKey();
      if (!isCurrent()) return null;

      const flags = mutationFlags;
      flags.plans = true;

      try {
        const { plan, context } = await enqueueWrite('plans', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return createProjectPlan(value);
        });
        if (isCurrent()) patchEntry({ plans: context.plans, loaded: true, error: null });
        return plan;
      } catch (error) {
        if (isCurrent()) patchEntry({ error: errorMessage(error, 'Failed to create plan') });
        return null;
      } finally {
        flags.plans = false;
      }
    },

    savePlan: async (planId, raw, expectedRuntimeKey = getRuntimeKey()) => {
      const epoch = generation;
      const isCurrent = () => epoch === generation && expectedRuntimeKey === getRuntimeKey();
      if (!isCurrent()) return false;

      const flags = mutationFlags;
      flags.plans = true;

      try {
        const result = await enqueueWrite('plans', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return updateProjectPlan(planId, raw);
        });
        if (!isCurrent()) return Boolean(result);
        if (!result) {
          patchEntry({ plans: currentEntry().plans.filter((plan) => plan.id !== planId) });
          return false;
        }
        patchEntry({
          plans: currentEntry().plans.map((plan) => (plan.id === planId ? result.plan : plan)),
          error: null,
        });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ error: errorMessage(error, 'Failed to save plan') });
        return false;
      } finally {
        flags.plans = false;
      }
    },

    setPlanPinned: async (planId, pinned) => {
      const isCurrent = currentScope();
      const previous = currentEntry().plans;
      patchEntry({
        plans: previous.map((plan) => (plan.id === planId ? { ...plan, pinned } : plan)),
        error: null,
      });

      const flags = mutationFlags;
      flags.plans = true;

      try {
        const saved = await enqueueWrite('plans', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return setProjectPlanPinned(planId, pinned);
        });
        if (!isCurrent()) return Boolean(saved);
        if (!saved) {
          patchEntry({ plans: currentEntry().plans.filter((plan) => plan.id !== planId) });
          return false;
        }
        patchEntry({
          plans: currentEntry().plans.map((plan) => (plan.id === planId ? saved : plan)),
        });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ plans: previous, error: errorMessage(error, 'Failed to update plan') });
        return false;
      } finally {
        flags.plans = false;
      }
    },

    linkPlanSession: async (planId, sessionId) => {
      const isCurrent = currentScope();
      const flags = mutationFlags;
      flags.plans = true;

      try {
        const result = await enqueueWrite('plans', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return linkProjectPlanSession(planId, sessionId);
        });
        if (!result) return false;
        if (isCurrent()) patchEntry({ plans: result.context.plans, error: null });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ error: errorMessage(error, 'Failed to link plan to session') });
        return false;
      } finally {
        flags.plans = false;
      }
    },

    deletePlan: async (planId) => {
      const isCurrent = currentScope();
      const previous = currentEntry().plans;
      patchEntry({ plans: previous.filter((plan) => plan.id !== planId), error: null });

      const flags = mutationFlags;
      flags.plans = true;

      try {
        const context = await enqueueWrite('plans', () => {
          if (!isCurrent()) throw new Error('Knowledge runtime changed');
          return deleteProjectPlan(planId);
        });
        if (isCurrent()) patchEntry({ plans: context.plans });
        return true;
      } catch (error) {
        if (isCurrent()) patchEntry({ plans: previous, error: errorMessage(error, 'Failed to delete plan') });
        return false;
      } finally {
        flags.plans = false;
      }
    },

    reset: () => {
      generation += 1;
      pendingLoad = null;
      bodySaves.clear();
      writeTail = undefined;
      mutationFlags = createMutationFlags();
      set({ entry: EMPTY_PROJECT_CONTEXT_ENTRY });
    },
  };
});
