import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { NativeAgentError } from '../errors.js';
import { isRelayRunningStatus, relayRunSchema } from './types.js';
import type { RelayRun } from './types.js';

const MAX_STORED_RUNS = 200;

const storeFileSchema = z.object({
  version: z.literal(1),
  runs: z.array(z.unknown()),
});

const hasErrorCode = (value: unknown): value is { code?: unknown } => value !== null && typeof value === 'object';

const storageError = (message = 'Multi-model relay storage is unavailable. Reload and retry.'): NativeAgentError => (
  new NativeAgentError(message, { status: 500, code: 'NATIVE_RELAY_STORAGE_UNAVAILABLE' })
);

export interface NativeRelayStoreOptions {
  filePath: string;
  now?: (() => number) | undefined;
}

export interface NativeRelayStore {
  load: () => Promise<void>;
  get: (conversationId: string) => RelayRun | undefined;
  list: () => RelayRun[];
  set: (run: RelayRun) => Promise<RelayRun>;
  remove: (conversationId: string) => Promise<boolean>;
  drain: () => Promise<void>;
}

export const createNativeRelayStore = ({ filePath, now = Date.now }: NativeRelayStoreOptions): NativeRelayStore => {
  const runs = new Map<string, RelayRun>();
  let loading: Promise<void> | undefined;
  let loaded = false;
  let loadFailed = false;
  let writes: Promise<void> = Promise.resolve();

  const trimRuns = (map: Map<string, RelayRun>): void => {
    if (map.size <= MAX_STORED_RUNS) return;
    const finished = [...map.values()]
      .filter((run) => !isRelayRunningStatus(run.status))
      .sort((left, right) => left.updatedAt - right.updatedAt);
    while (map.size > MAX_STORED_RUNS && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) map.delete(oldest.conversationId);
    }
  };

  const writeSnapshot = async (snapshot: Map<string, RelayRun>): Promise<void> => {
    if (loadFailed) throw storageError();
    trimRuns(snapshot);
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    const body = JSON.stringify({ version: 1, runs: [...snapshot.values()] }, null, 2);
    try {
      await fs.writeFile(temporary, body, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, filePath);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  };

  const quarantineCorrupt = async (): Promise<void> => {
    const backup = `${filePath}.corrupt-${now()}`;
    await fs.rename(filePath, backup).catch(() => undefined);
  };

  const load = (): Promise<void> => {
    if (loaded) return Promise.resolve();
    loading ??= (async () => {
      let raw: string;
      try {
        raw = await fs.readFile(filePath, 'utf8');
      } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') {
          loaded = true;
          return;
        }
        loadFailed = true;
        throw storageError();
      }
      let parsed: z.infer<typeof storeFileSchema>;
      try {
        parsed = storeFileSchema.parse(JSON.parse(raw));
      } catch {
        await quarantineCorrupt();
        loaded = true;
        return;
      }
      let recoveredAny = false;
      const timestamp = now();
      const loadedRuns = new Map<string, RelayRun>();
      for (const entry of parsed.runs) {
        const result = relayRunSchema.safeParse(entry);
        if (!result.success) continue;
        let run = result.data;
        if (isRelayRunningStatus(run.status)) {
          run = {
            ...run,
            status: 'stopped',
            resumeStatus: run.status,
            pauseReason: 'interrupted_restart',
            updatedAt: timestamp,
            endedAt: timestamp,
            revision: run.revision + 1,
          };
          delete run.awaitingMessageId;
          recoveredAny = true;
        }
        loadedRuns.set(run.conversationId, run);
      }
      if (recoveredAny) {
        await writeSnapshot(new Map(loadedRuns));
      }
      runs.clear();
      for (const [id, entry] of loadedRuns) runs.set(id, entry);
      loaded = true;
    })().catch((error) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };

  const serialized = <Result>(work: () => Promise<Result>): Promise<Result> => {
    const next = writes.then(async () => {
      await load();
      return work();
    });
    writes = next.then(() => undefined, () => undefined);
    return next;
  };

  return {
    load,
    get: (conversationId) => runs.get(conversationId),
    list: () => [...runs.values()],
    set: (run) => serialized(async () => {
      const parsed = relayRunSchema.parse(run);
      const next = new Map(runs);
      next.set(parsed.conversationId, parsed);
      await writeSnapshot(next);
      runs.clear();
      for (const [id, entry] of next) runs.set(id, entry);
      return parsed;
    }),
    remove: (conversationId) => serialized(async () => {
      if (!runs.has(conversationId)) return false;
      const next = new Map(runs);
      next.delete(conversationId);
      await writeSnapshot(next);
      runs.delete(conversationId);
      return true;
    }),
    drain: async () => { await writes; },
  };
};
