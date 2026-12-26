import { getSessionActivityTime } from '@/sync/session-ordering';
import React from 'react';
import type { Session } from '@/lib/opencode/model';
import { getChatsRoot, getChatsRootsVersion, isChatDirectoryPath, subscribeChatsRoot } from '@/lib/chatDirectories';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { memoizeSessionListProjection } from '@/stores/sessionListProjection';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';

import { normalizePath } from './mobilePaths';


export const getSessionDirectory = (session: Session): string => {
  const sessionWithDirectory = session as Session & {
    directory?: string | null;
    project?: { worktree?: string | null } | null;
  };
  return normalizePath(sessionWithDirectory.directory ?? sessionWithDirectory.project?.worktree ?? null);
};

const hasChats = memoizeSessionListProjection((sessions: Session[], showOtherMachines: boolean, _root: string | null, _runtime: string, _rootsVersion: number) =>
  sessions.some((session) => {
    const directory = getSessionDirectory(session);
    return isChatDirectoryPath(directory) && (showOtherMachines || nodeIdOfLocation(directory) === null);
  }));

export const useHasChats = (): boolean => {
  const showOtherMachines = useSessionDisplayStore((state) => state.showOtherMachines);
  const rootsVersion = React.useSyncExternalStore(subscribeChatsRoot, getChatsRootsVersion, getChatsRootsVersion);
  return useGlobalSessionsStore((state) => hasChats(state.activeSessions, showOtherMachines, getChatsRoot(), getRuntimeKey(), rootsVersion));
};

export const getSessionTimestamp = (session: Session): number => getSessionActivityTime(session);

export const formatRelativeShort = (timestamp: number): string => {
  if (timestamp <= 0) return '';
  const diffMs = Date.now() - timestamp;
  if (diffMs < 60_000) return 'now';
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(timestamp));
};
