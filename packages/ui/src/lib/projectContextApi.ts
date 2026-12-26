
import { z } from 'zod';

import { locationOf } from './locations/location';
import { runtimeFetch } from './runtime-fetch';

export interface ProjectTodoItem {
  id: string;
  text: string;
  completed: boolean;
  createdAt: number;
  planId?: string;
  dependsOn?: string[];
}

export interface ProjectPlanLink {
  id: string;
  file: string;
  title: string;
  createdAt: number;
  pinned: boolean;
  progress?: ProjectPlanProgress;
  session?: ProjectPlanSession;
}

export interface ProjectPlanProgress {
  done: number;
  total: number;
}

export interface ProjectPlanSession {
  sessionId: string;
  linkedAt: number;
}

const planProgressSchema = z.object({ done: z.number().int().min(0), total: z.number().int().min(1) })
  .refine((value) => value.done <= value.total);
const planSessionSchema = z.object({ sessionId: z.string().min(1), linkedAt: z.number() });
const machinePlansSchema = z.object({
  plans: z.array(z.object({ session: planSessionSchema.optional() })),
  sharedPlansError: z.null().optional(),
});

const toPlanLink = (plan: ProjectPlanLink): ProjectPlanLink => {
  const { progress, session, ...link } = plan;
  const parsedProgress = planProgressSchema.safeParse(progress);
  const parsedSession = planSessionSchema.safeParse(session);
  const checked: ProjectPlanLink = link;
  if (parsedProgress.success) checked.progress = parsedProgress.data;
  if (parsedSession.success) checked.session = parsedSession.data;
  return checked;
};

export type ProjectNoteSource = 'manual' | 'selection' | 'agent';

export interface ProjectNote {
  id: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  source: ProjectNoteSource;
  pinned: boolean;
  origin?: { sessionId: string; messageId?: string };
  planId?: string;
}

interface ProjectContextData {
  sharedPlansError?: string | null;
  notes: ProjectNote[];
  todos: ProjectTodoItem[];
  plans: ProjectPlanLink[];
}

interface ProjectPlanContent extends ProjectPlanLink {
  body: string;
  raw: string;
  path?: string;
}

export interface ProjectRef {
  id: string;
  path: string;
}

export const resolveProjectContextId = (project: ProjectRef | null): string => project ? 'knowledge' : '';

export const PROJECT_NOTE_BODY_MAX_LENGTH = 3000;
export const PROJECT_TODO_TEXT_MAX_LENGTH = 1000;
export const PROJECT_PLAN_TITLE_MAX_LENGTH = 160;

export const parsePlanMarkdown = (raw: string, fallback: string): { title: string; body: string } => {
  const normalized = (typeof raw === 'string' ? raw : '').replace(/\r\n?/g, '\n');
  const heading = normalized.match(/^\s*#\s+(.+?)\s*(?:\n+|$)/);
  if (heading) {
    return {
      title: heading[1].trim() || fallback,
      body: normalized.slice(heading[0].length).replace(/^\n+/, ''),
    };
  }
  const firstLine = normalized.split('\n').map((line) => line.trim()).find(Boolean);
  return {
    title: firstLine ? firstLine.replace(/^#+\s*/, '').trim() || fallback : fallback,
    body: normalized.trim(),
  };
};

const KNOWLEDGE_PATH = '/api/knowledge';
const todoPath = (todoId: string): string => `${KNOWLEDGE_PATH}/todos/${encodeURIComponent(todoId)}`;
const notePath = (noteId: string): string => `${KNOWLEDGE_PATH}/notes/${encodeURIComponent(noteId)}`;
const planPath = (planId: string): string => `${KNOWLEDGE_PATH}/plans/${encodeURIComponent(planId)}`;

const PLAN_FILE_TOO_LARGE = 'plan_file_too_large';

export class ProjectPlanTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectPlanTooLargeError';
  }
}

const readError = async (response: Response, fallback: string): Promise<{ message: string; code: string | null }> => {
  try {
    const payload = await response.json() as { error?: unknown; code?: unknown } | null;
    const code = payload && typeof payload.code === 'string' ? payload.code : null;
    if (payload && typeof payload.error === 'string' && payload.error.trim()) {
      return { message: payload.error, code };
    }
    return { message: `${fallback} (${response.status})`, code };
  } catch {
    return { message: `${fallback} (${response.status})`, code: null };
  }
};

const readErrorMessage = async (response: Response, fallback: string): Promise<string> => (
  (await readError(response, fallback)).message
);

const parseContext = (payload: unknown): ProjectContextData => {
  const record = payload as Partial<ProjectContextData> | null;
  if (!record || typeof record !== 'object') {
    throw new Error('Malformed knowledge response');
  }
  return {
    notes: Array.isArray(record.notes) ? record.notes : [],
    todos: Array.isArray(record.todos) ? record.todos : [],
    ...(typeof record.sharedPlansError === 'string' && { sharedPlansError: record.sharedPlansError }),
    plans: Array.isArray(record.plans) ? record.plans.map(toPlanLink) : [],
  };
};

export const fetchProjectContext = async (options: { signal?: AbortSignal } = {}): Promise<ProjectContextData> => {
  const response = await runtimeFetch(KNOWLEDGE_PATH, {
    cache: 'no-store',
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to load knowledge'));
  }
  const payload: unknown = await response.json();
  machinePlansSchema.parse(payload);
  return parseContext(payload);
};

export const fetchMachineProjectPlanSessions = async (
  project: ProjectRef,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> => {
  const location = locationOf(project.path);
  if (location.kind !== 'node') throw new Error('Expected a machine project');
  const response = await runtimeFetch(KNOWLEDGE_PATH, {
    query: { directory: location.directory },
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('Failed to load machine project plans');
  const { plans } = machinePlansSchema.parse(await response.json());
  return new Set(plans.flatMap((plan) => plan.session ? [plan.session.sessionId] : []));
};

export const saveProjectTodos = async (todos: ProjectTodoItem[]): Promise<ProjectContextData> => {
  const response = await runtimeFetch(`${KNOWLEDGE_PATH}/todos`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ todos }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to save todos'));
  }
  return parseContext(await response.json());
};

export type ProjectTodoChange =
  | { kind: 'create'; id: string; text: string }
  | { kind: 'edit'; id: string; text: string }
  | { kind: 'complete'; id: string; completed: boolean }
  | { kind: 'delete'; id: string };

export const writeProjectTodo = async (change: ProjectTodoChange): Promise<ProjectContextData | null> => {
  const json = (method: 'POST' | 'PATCH', body: { id: string; text: string } | { text: string } | { completed: boolean }): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const [url, init] = change.kind === 'create'
    ? [`${KNOWLEDGE_PATH}/todos`, json('POST', { id: change.id, text: change.text })]
    : change.kind === 'complete'
      ? [todoPath(change.id), json('PATCH', { completed: change.completed })]
      : change.kind === 'edit'
        ? [todoPath(change.id), json('PATCH', { text: change.text })]
        : [todoPath(change.id), { method: 'DELETE' }];
  const response = await runtimeFetch(url, init);
  if (response.status === 404 && change.kind !== 'create') {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to save todos'));
  }
  return parseContext(await response.json());
};

export const createProjectNote = async (
  value: { body: string; source?: ProjectNoteSource; origin?: { sessionId: string; messageId?: string } },
): Promise<{ note: ProjectNote; context: ProjectContextData }> => {
  const response = await runtimeFetch(`${KNOWLEDGE_PATH}/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      body: value.body,
      ...(value.source ? { source: value.source } : {}),
      ...(value.origin ? { origin: value.origin } : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to create note'));
  }
  const payload = await response.json() as { note?: ProjectNote; context?: unknown };
  if (!payload?.note) {
    throw new Error('Malformed note create response');
  }
  return { note: payload.note, context: parseContext(payload.context) };
};

export const updateProjectNote = async (
  noteId: string,
  patch: { body?: string; pinned?: boolean },
): Promise<ProjectNote | null> => {
  const response = await runtimeFetch(notePath(noteId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to save note'));
  }
  const payload = await response.json() as { note?: ProjectNote };
  if (!payload?.note) {
    throw new Error('Malformed note save response');
  }
  return payload.note;
};

export const deleteProjectNote = async (noteId: string): Promise<ProjectContextData> => {
  const response = await runtimeFetch(notePath(noteId), { method: 'DELETE' });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to delete note'));
  }
  return parseContext(await response.json());
};

export const setProjectPlanPinned = async (planId: string, pinned: boolean): Promise<ProjectPlanLink | null> => {
  const response = await runtimeFetch(planPath(planId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pinned }),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to update plan'));
  }
  const payload = await response.json() as { plan?: ProjectPlanLink };
  return payload?.plan ? toPlanLink(payload.plan) : null;
};

export const createProjectPlan = async (
  value: { title: string; body: string },
): Promise<{ plan: ProjectPlanLink; context: ProjectContextData }> => {
  const response = await runtimeFetch(`${KNOWLEDGE_PATH}/plans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: value.title, body: value.body }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to create plan'));
  }
  return readPlanWithContext(response, 'Malformed plan create response');
};

export const fetchProjectPlan = async (
  planId: string,
  options: { signal?: AbortSignal } = {},
): Promise<ProjectPlanContent | null> => {
  const response = await runtimeFetch(planPath(planId), { cache: 'no-store', signal: options.signal });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const { message, code } = await readError(response, 'Failed to read plan');
    if (response.status === 413 && code === PLAN_FILE_TOO_LARGE) throw new ProjectPlanTooLargeError(message);
    throw new Error(message);
  }
  return await response.json() as ProjectPlanContent;
};

export const updateProjectPlan = async (
  planId: string,
  raw: string,
): Promise<{ plan: ProjectPlanLink; raw: string } | null> => {
  const response = await runtimeFetch(planPath(planId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to save plan'));
  }
  const payload = await response.json() as { plan?: ProjectPlanLink; raw?: string };
  if (!payload?.plan) {
    throw new Error('Malformed plan save response');
  }
  return { plan: toPlanLink(payload.plan), raw: typeof payload.raw === 'string' ? payload.raw : raw };
};

export const deleteProjectPlan = async (planId: string): Promise<ProjectContextData> => {
  const response = await runtimeFetch(planPath(planId), { method: 'DELETE' });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to delete plan'));
  }
  return parseContext(await response.json());
};

const readPlanWithContext = async (
  response: Response,
  malformedMessage: string,
): Promise<{ plan: ProjectPlanLink; context: ProjectContextData }> => {
  const payload = await response.json() as { plan?: ProjectPlanLink; context?: unknown };
  if (!payload?.plan) {
    throw new Error(malformedMessage);
  }
  return { plan: toPlanLink(payload.plan), context: parseContext(payload.context) };
};

export const linkProjectPlanSession = async (
  planId: string,
  sessionId: string,
): Promise<{ plan: ProjectPlanLink; context: ProjectContextData } | null> => {
  const response = await runtimeFetch(`${planPath(planId)}/session`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to link plan to session'));
  }
  return readPlanWithContext(response, 'Malformed plan session response');
};
