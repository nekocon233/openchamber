import { OpenCode } from '@opencode/client';
import { createArchivedSessionShellStop } from '../../web/server/lib/openchamber-sessions/archived-session-shells.js';
import { asSessionMetadata, parseJson, type SessionArchiveOnOpenCode, type SessionMetadataOnOpenCode } from './openchamberSessionState';
import type { OpenCodeManager } from './opencode';

const isSessionNotFound = (error: Error): boolean => error.name === 'SessionNotFoundError';

const openCodeClientFor = (manager: OpenCodeManager | undefined, directory?: string) => {
  const apiUrl = manager?.getApiUrl();
  if (!manager || !apiUrl) throw new Error('OpenCode is not available');
  const auth = manager.getOpenCodeAuthHeaders();
  const headers = directory ? { ...auth, 'x-opencode-directory': encodeURIComponent(directory) } : auth;
  return OpenCode.make({ baseUrl: apiUrl.replace(/\/+$/, ''), headers });
};

const archivedShellStops = new WeakMap<OpenCodeManager, ReturnType<typeof createArchivedSessionShellStop>>();
const archivedShellStopFor = (manager: OpenCodeManager) => {
  const stop = archivedShellStops.get(manager) ?? createArchivedSessionShellStop((directory) => openCodeClientFor(manager, directory));
  archivedShellStops.set(manager, stop);
  return stop;
};

export const sessionArchiveOnOpenCode = (manager: OpenCodeManager | undefined): SessionArchiveOnOpenCode => {
  const client = openCodeClientFor(manager);
  return {
    setArchived: (sessionID, archived) => client.session.update({ sessionID, archived }),
    stopShells: (sessionID) => { if (manager) void archivedShellStopFor(manager).stop(sessionID); },
    readArchivedAt: async (sessionID) => {
      try {
        return (await client.session.get({ sessionID })).time?.archived ?? null;
      } catch (error) {
        if (error instanceof Error && isSessionNotFound(error)) return undefined;
        throw error;
      }
    },
    remove: async (sessionID, directory) => {
      try {
        await openCodeClientFor(manager, directory).session.remove({ sessionID });
        return 'removed';
      } catch (error) {
        if (error instanceof Error && isSessionNotFound(error)) return 'missing';
        throw error;
      }
    },
  };
};

export const sessionMetadataOnOpenCode = (manager: OpenCodeManager | undefined): SessionMetadataOnOpenCode => {
  const client = openCodeClientFor(manager);
  return {
    read: async (sessionID) => {
      try {
        const session = await client.session.get({ sessionID });
        return asSessionMetadata(parseJson(JSON.stringify(session.metadata ?? {})) ?? undefined) ?? {};
      } catch (error) {
        if (error instanceof Error && isSessionNotFound(error)) return null;
        throw error;
      }
    },
    write: (sessionID, metadata) => client.session.update({ sessionID, metadata }),
  };
};
