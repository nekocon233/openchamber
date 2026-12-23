import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AgyAcpTrace } from './acp-turn.js';
import type { AgyTranscriptStep } from './protocol.js';

const runActivityRow = z.object({
  status: z.enum(['CASCADE_RUN_STATUS_IDLE', 'CASCADE_RUN_STATUS_RUNNING']),
  not_fully_idle: z.union([z.literal(0), z.literal(1)]),
});
export const nativeStepIndexSchema = z.number().int().nonnegative().nullish();

export const agyFileVersion = ({ dev, ino, size, mtimeNs, ctimeNs }: fs.BigIntStats): string => (
  `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`
);

export const agyTaskLogPath = (root: string, nativeId: string, stepIndex: number): string => path.join(
  root,
  'brain',
  nativeId,
  '.system_generated',
  'tasks',
  `task-${stepIndex}.log`,
);

export const agyTranscriptVersion = (files: readonly string[]): string => files.map((file) => {
  try {
    const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    return stat ? agyFileVersion(stat) : '';
  } catch {
    return '';
  }
}).join('|');

export const readAgyLastSqliteStep = (root: string, nativeId: string): number => {
  const file = path.join(root, 'conversations', `${nativeId}.db`);
  if (!fs.existsSync(file)) return -1;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const idx = db.prepare('SELECT MAX(idx) AS idx FROM steps').get()?.idx;
    return nativeStepIndexSchema.parse(idx) ?? -1;
  } catch {
    return -1;
  } finally {
    db?.close();
  }
};

export const readAgyRunActivity = (summariesPath: string, nativeId: string): 'running' | 'idle' | 'unknown' => {
  if (!fs.existsSync(summariesPath)) return 'unknown';
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(summariesPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 0');
    const raw = db.prepare('select status, not_fully_idle from conversation_summaries where conversation_id = ? limit 1').get(nativeId);
    const parsed = runActivityRow.safeParse(raw);
    if (!parsed.success) return 'unknown';
    return parsed.data.status === 'CASCADE_RUN_STATUS_RUNNING' || parsed.data.not_fully_idle === 1 ? 'running' : 'idle';
  } catch {
    return 'unknown';
  } finally {
    db?.close();
  }
};

export const createAgyAcpTrace = ({
  root,
  nativeId,
  savedEntries,
  finalResponse,
}: {
  root: string;
  nativeId: string;
  savedEntries: () => AgyTranscriptStep[];
  finalResponse: (userStepIndex: number) => AgyTranscriptStep | null;
}): AgyAcpTrace => {
  const file = path.join(root, 'conversations', `${nativeId}.db`);
  let db: DatabaseSync | null = null;
  const database = (): DatabaseSync | null => {
    if (!db && fs.existsSync(file)) db = new DatabaseSync(file, { readOnly: true });
    return db;
  };
  const offsetAfter = (entries: readonly AgyTranscriptStep[], after: number): number => {
    let start = 0;
    let end = entries.length;
    while (start < end) {
      const index = Math.floor((start + end) / 2);
      const step = entries[index];
      if (!step || step.step_index > after) end = index;
      else start = index + 1;
    }
    return start;
  };
  return {
    lastIndex() {
      const idx = database()?.prepare('SELECT MAX(idx) AS idx FROM steps').get()?.idx;
      const lastSaved = savedEntries().at(-1)?.step_index;
      return Math.max(nativeStepIndexSchema.parse(idx) ?? -1, lastSaved ?? -1);
    },
    firstIndex(type, after) {
      const stepType = { user: 14, planner: 15, error: 17 }[type];
      const idx = database()?.prepare('SELECT idx FROM steps WHERE idx > ? AND step_type = ? ORDER BY idx LIMIT 1')
        .get(after, stepType)?.idx;
      const indexed = nativeStepIndexSchema.parse(idx) ?? null;
      const savedType = { user: 'USER_INPUT', planner: 'PLANNER_RESPONSE', error: 'ERROR_MESSAGE' }[type];
      const entries = savedEntries();
      for (let offset = offsetAfter(entries, after); offset < entries.length; offset += 1) {
        const entry = entries[offset];
        if (!entry || indexed !== null && entry.step_index >= indexed) break;
        if (entry.type === savedType) return entry.step_index;
      }
      return indexed;
    },
    savedAfter(after) {
      const entries = savedEntries();
      return entries.slice(offsetAfter(entries, after));
    },
    finalResponse,
    close() {
      db?.close();
      db = null;
    },
  };
};
