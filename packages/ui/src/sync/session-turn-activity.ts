import { create } from 'zustand';
import type { SessionStatus } from '@/lib/opencode/model';

type ActiveStatusType = 'busy' | 'retry';

export type ResolvedStatusType = ActiveStatusType | 'idle';

export type GlobalSessionStatusEntry = {
  status: SessionStatus;
  directory: string;
  optimisticUntil?: number;
};

export type ObservedOutcome = { directory: string; outcome: 'completed' | 'failed' | null };

type GlobalSessionStatusState = {
  /** Last explicitly observed activity/outcome. Bounded memory, never persisted. */
  observedById: ReadonlyMap<string, ObservedOutcome>;
  statusById: Map<string, GlobalSessionStatusEntry>;
  activeSessionIds: ReadonlySet<string>;
  resolvedStatusById: Map<string, ResolvedStatusType>;
  statusSnapshotAtByDirectory: Map<string, number>;
  revision: number;
  revisionById: Map<string, number>;
  revisionFloor: number;
};

export const EMPTY_ACTIVE_SESSION_IDS: ReadonlySet<string> = new Set();

export const useGlobalSessionStatusStore = create<GlobalSessionStatusState>(() => ({
  observedById: new Map(),
  statusById: new Map(),
  activeSessionIds: EMPTY_ACTIVE_SESSION_IDS,
  resolvedStatusById: new Map(),
  statusSnapshotAtByDirectory: new Map(),
  revision: 0,
  revisionById: new Map(),
  revisionFloor: 0,
}));

// A parent session goes idle while a background subagent keeps working in a
// child session; OpenCode then hands the result back and the parent runs
// again. For everything the user reads as "this session is working" (the row's
// status dot and turn timer), that pause is still the same turn. The parent
// lookup is injected by the sync provider: the sessions store sits above this
// module in the import graph.
export type SessionParentResolver = (sessionId: string) => string | undefined;

export let resolveSessionParentId: SessionParentResolver = () => undefined;

export const setSessionParentResolver = (resolver: SessionParentResolver): void => {
  resolveSessionParentId = resolver;
};

/** Subagents nest; a deeper chain than this is treated as unrelated. */
const MAX_SUBAGENT_DEPTH = 8;

export const forEachAncestorId = (sessionId: string, visit: (ancestorId: string) => void, resolveParentId: SessionParentResolver = resolveSessionParentId): void => {
  let current = resolveParentId(sessionId);
  for (let depth = 0; current && depth < MAX_SUBAGENT_DEPTH; depth += 1) {
    visit(current);
    current = resolveParentId(current);
  }
};

/** True when a subagent anywhere below the session is running. */
export const hasActiveSubagent = (sessionId: string, activeSessionIds: ReadonlySet<string>, resolveParentId: SessionParentResolver = resolveSessionParentId): boolean => {
  for (const activeId of activeSessionIds) {
    if (activeId === sessionId) continue;
    let found = false;
    forEachAncestorId(activeId, (ancestorId) => {
      if (ancestorId === sessionId) found = true;
    }, resolveParentId);
    if (found) return true;
  }
  return false;
};

/**
 * What keeps the session's turn open, or null when nothing does: the session
 * runs itself, or it idles while a subagent below it runs, while a command it
 * started in the background runs, or while tasks a native CLI keeps running
 * will wake it. The session's own run wins; a pause with both kinds of
 * background work reports the subagent.
 */
export type SessionTurnActivity = 'running' | 'workflow' | 'subagent' | 'shell' | 'tasks' | 'video' | 'image' | 'pullRequest' | 'extensionWait';
