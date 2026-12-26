import type { Session } from '@/lib/opencode/model';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { normalizePath } from '@/lib/pathNormalization';
import type { WorktreeMetadata } from '@/types/worktree';
import type { RowPlace, SessionNode } from '../types';
import { findPrefixWorktreeEntry, isInsideWorktreeCheckout } from '../worktreeIndex';
import type { SidebarSessionLocation } from './sessionLocation';

type SidebarActivityItem = {
  node: SessionNode;
  projectId: string | null;
  groupDirectory: string | null;
  secondaryMeta: { projectLabel?: string | null; branchLabel?: string | null; machineName?: string | null; place?: RowPlace | null } | null;
  getSecondaryMeta?: (sessionId: string) => SidebarActivityItem['secondaryMeta'];
};

export const RECENT_SESSION_MAX_AGE_MS = 48 * 60 * 60 * 1000;

const isSubtaskSession = (session: Session): boolean => {
  return Boolean((session as Session & { parentID?: string | null }).parentID);
};

const isArchivedSession = (session: Session): boolean => {
  return Boolean(session.time?.archived);
};

const getSessionUpdatedAt = (session: Session): number => {
  const updated = session.time?.updated;
  const created = session.time?.created;
  if (typeof updated === 'number' && Number.isFinite(updated)) {
    return updated;
  }
  if (typeof created === 'number' && Number.isFinite(created)) {
    return created;
  }
  return 0;
};

export const deriveRecentSessions = (
  sessions: Session[],
  activeSessionIds: ReadonlySet<string>,
  now = Date.now(),
): Session[] => {
  const minUpdatedAt = now - RECENT_SESSION_MAX_AGE_MS;
  return sessions.filter((session) => {
    if (isArchivedSession(session) || isSubtaskSession(session)) {
      return false;
    }
    return activeSessionIds.has(session.id) || getSessionUpdatedAt(session) >= minUpdatedAt;
  });
};

export const collectActiveZoneLocationSessions = (
  roots: readonly Session[],
  childrenMap: ReadonlyMap<string, readonly Session[]>,
): Session[] => {
  const result: Session[] = [];
  const seen = new Set<string>();
  const visit = (entry: Session): void => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    if (!isChatDirectoryPath(entry.directory)) result.push(entry);
    for (const child of childrenMap.get(entry.id) ?? []) {
      if (!child.time?.archived) visit(child);
    }
  };
  for (const root of roots) visit(root);
  return result;
};

export const resolveWorktreeFromIndex = (
  session: Session,
  worktreeMetadata: ReadonlyMap<string, WorktreeMetadata>,
  allWorktreeByPath: ReadonlyMap<string, { meta: WorktreeMetadata }>,
  ownerBySessionId: ReadonlyMap<string, { scopeDirectory: string }>,
): WorktreeMetadata | null => {
  const meta = worktreeMetadata.get(session.id);
  if (meta) return meta;
  const directory = normalizePath(session.directory ?? null);
  const worktree = directory ? findPrefixWorktreeEntry(directory, allWorktreeByPath)?.meta ?? null : null;
  return worktree && isInsideWorktreeCheckout(worktree, ownerBySessionId.get(session.id)?.scopeDirectory) ? worktree : null;
};

const toSecondaryMeta = (location: SidebarSessionLocation | null): SidebarActivityItem['secondaryMeta'] => ({
  projectLabel: location?.projectLabel ?? null,
  branchLabel: location?.branchLabel ?? null,
  machineName: location?.machineName ?? null,
  place: location?.place ?? null,
});

export const deriveTimelineActivityItems = ({
  sessions,
  getSessionLocation,
  getSessionNode,
}: {
  sessions: readonly Session[];
  getSessionLocation: (sessionId: string) => SidebarSessionLocation | null;
  getSessionNode: (session: Session) => SessionNode;
}): SidebarActivityItem[] => {
  const getSecondaryMeta = (sessionId: string): SidebarActivityItem['secondaryMeta'] => {
    const location = getSessionLocation(sessionId);
    return location ? toSecondaryMeta(location) : null;
  };
  return sessions.map((session) => {
    const location = getSessionLocation(session.id);
    return {
      node: getSessionNode(session),
      projectId: location?.projectId ?? null,
      groupDirectory: location?.groupDirectory ?? session.directory ?? null,
      secondaryMeta: toSecondaryMeta(location),
      getSecondaryMeta,
    };
  });
};
