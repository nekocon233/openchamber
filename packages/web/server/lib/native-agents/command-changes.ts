import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import type { JsonObject } from '../shared/json-values.js';
import { claudeBashFileEntry, fileDiffMetadata } from './file-diff.js';
import type { ClaudeHunk } from './file-diff.js';
import { decodeNativeSessionId } from './ids.js';

const GIT_OUTPUT_BYTES = 32 * 1024 * 1024;
const GIT_TIMEOUT_MS = 5_000;
const MAX_PATHS_PER_COMMAND = 40;
const MAX_WORKTREES_PER_COMMAND = 4;
const MAX_HUNK_FILES = 5;
const MAX_FILE_CHANGED_LINES = 400;
const MAX_FILE_DIFF_CHARS = 64_000;
const MAX_NAMED_FILES = 200;
const WORKTREE_CACHE_MS = 5 * 60_000;
const WORKTREE_CACHE_ENTRIES = 1_000;
const ABANDONED_AFTER_MS = 2 * 60 * 60_000;
const LIVE_RECORDS = 500;
const ABSOLUTE_PATH = /(?:^|[\s'"=(:,])(\/(?!\/)[^\s'"`;|&<>(){}$\\,]+)/g;
const CD_TARGET = /(?:^|[\n;&|(])\s*cd\s+(['"]?)([^\s;&|)'"]+)\1/g;
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const commandHunkSchema = z.object({
  oldStart: z.number(),
  oldLines: z.number(),
  newStart: z.number(),
  newLines: z.number(),
  lines: z.array(z.string()),
});

export const bashEditDiffSchema = z.object({
  files: z.array(z.object({
    filePath: z.string().min(1),
    hunks: z.array(commandHunkSchema),
    created: z.literal(true).optional(),
    deleted: z.literal(true).optional(),
  })),
  moreFiles: z.number().int().nonnegative(),
  changedFiles: z.array(z.string().min(1)).optional(),
  unavailable: z.literal(true).optional(),
  skipped: z.literal(true).optional(),
  shared: z.literal(true).optional(),
});

export type BashEditDiffRecord = z.infer<typeof bashEditDiffSchema>;

type RecordedFileChanges = {
  withoutDiff: string[];
  unnamed: number;
  unavailable?: true;
  shared?: true;
};

export const recordsAChange = (record: BashEditDiffRecord): boolean => record.skipped !== true
  && (record.files.length > 0 || record.moreFiles > 0 || (record.changedFiles?.length ?? 0) > 0);

export const recordedNames = (record: BashEditDiffRecord): Set<string> => new Set([...record.files.map((file) => file.filePath), ...(record.changedFiles ?? [])]);

export const commandChangesMetadata = (record: BashEditDiffRecord): JsonObject | null => {
  if (!recordsAChange(record)) return null;
  const files = record.files.map(claudeBashFileEntry).filter((entry) => entry !== null);
  const shown = new Set(files.map((file) => file.filePath));
  const named = recordedNames(record);
  const recordedFileChanges: RecordedFileChanges = {
    withoutDiff: [...named].filter((filePath) => !shown.has(filePath)),
    unnamed: Math.max(0, record.files.length + record.moreFiles - named.size),
  };
  if (record.unavailable) recordedFileChanges.unavailable = true;
  if (record.shared) recordedFileChanges.shared = true;
  const metadata: JsonObject = files.length > 0 ? { ...fileDiffMetadata(files) } : {};
  metadata.recordedFileChanges = recordedFileChanges;
  return metadata;
};

export interface NativeCommandChangesOptions {
  dataDir: string;
  now?: (() => number) | undefined;
}

export interface NativeCommandStart {
  command: string;
  cwd: string;
  background: boolean;
  sessionWorktree: boolean;
}

export interface NativeCommandChanges {
  before: (sessionId: string, toolUseId: string, start: NativeCommandStart) => Promise<void>;
  after: (toolUseId: string) => Promise<void>;
  discard: (toolUseId: string) => Promise<void>;
  discardSession: (sessionId: string) => Promise<void>;
  recordFor: (toolUseId: string) => BashEditDiffRecord | null;
  sessionRecords: (sessionId: string) => Promise<ReadonlyMap<string, BashEditDiffRecord>>;
  fork: (sourceId: string, targetId: string) => Promise<void>;
  forget: (sessionId: string) => Promise<void>;
}

type GitEnv = Readonly<Record<string, string>>;

interface Worktree {
  root: string;
  gitDir: string;
  commonDir: string;
}

interface Snapshot {
  root: string;
  work: string;
  env: GitEnv;
  tree: string;
  shared: boolean;
}

interface OpenCommand {
  sessionId: string;
  openedAt: number;
  snapshots: Snapshot[];
}

interface RootChange {
  files: BashEditDiffRecord['files'];
  names: string[];
}

const savedRecord = z.object({ toolUseId: z.string().min(1), record: bashEditDiffSchema });
const missingFile = z.object({ code: z.literal('ENOENT') });

const git = (args: string[], cwd: string, env?: GitEnv): Promise<string> => new Promise((resolve, reject) => {
  execFile('git', args, {
    cwd,
    env: env ? { ...process.env, ...env } : undefined,
    maxBuffer: GIT_OUTPUT_BYTES,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  }, (error, stdout) => {
    if (error) reject(error);
    else resolve(stdout);
  });
});

const splitNul = (output: string): string[] => output.split('\0').filter((entry) => entry.length > 0);

const shortHash = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

const changedEntries = (output: string): Array<{ status: string; file: string }> => {
  const fields = splitNul(output);
  const entries: Array<{ status: string; file: string }> = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = fields[index];
    const file = fields[index + 1];
    if (status !== undefined && file !== undefined) entries.push({ status, file });
  }
  return entries;
};

const changedLineCounts = (output: string): Map<string, number | null> => {
  const counts = new Map<string, number | null>();
  for (const entry of splitNul(output)) {
    const [added, deleted, ...name] = entry.split('\t');
    counts.set(name.join('\t'), added === '-' || deleted === '-' ? null : Number(added) + Number(deleted));
  }
  return counts;
};

const parseHunks = (patch: string): ClaudeHunk[] => {
  const hunks: ClaudeHunk[] = [];
  let current: ClaudeHunk | null = null;
  for (const line of patch.split('\n')) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      };
      hunks.push(current);
    } else if (current && /^[ +-]/.test(line)) {
      current.lines.push(line);
    }
  }
  return hunks;
};

const hunkChars = (hunks: readonly ClaudeHunk[]): number => hunks.reduce((sum, hunk) => sum + hunk.lines.reduce((total, line) => total + line.length + 1, 0), 0);

const pathsNamedBy = (command: string, cwd: string): string[] => {
  const paths = new Set<string>();
  for (const match of command.matchAll(ABSOLUTE_PATH)) if (match[1]) paths.add(path.normalize(match[1]));
  for (const match of command.matchAll(CD_TARGET)) if (match[2]) paths.add(path.resolve(cwd, match[2]));
  return [...paths].slice(0, MAX_PATHS_PER_COMMAND);
};

const nearestDirectory = async (target: string): Promise<string | null> => {
  let current = target;
  while (true) {
    const stat = await fs.stat(current).catch(() => null);
    if (stat?.isDirectory()) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
};

export const createNativeCommandChanges = ({ dataDir, now = Date.now }: NativeCommandChangesOptions): NativeCommandChanges => {
  const snapshotRoot = path.join(dataDir, 'native-agents', 'command-snapshots');
  const recordRoot = path.join(dataDir, 'native-agents', 'command-changes');
  const worktrees = new Map<string, { worktree: Worktree | null; at: number }>();
  const open = new Map<string, OpenCommand>();
  const opening = new Map<string, string>();
  const running = new Map<string, Set<Snapshot>>();
  const recent = new Map<string, BashEditDiffRecord>();
  let swept: Promise<void> | null = null;

  const fileOf = (sessionId: string): string => {
    const decoded = decodeNativeSessionId(sessionId);
    if (!decoded || (decoded.backend === 'claude' && decoded.toolUseId !== null)) throw new Error('Command changes belong to a native root session');
    return path.join(recordRoot, `${sessionId}.jsonl`);
  };

  const sweepLeftovers = (): Promise<void> => {
    swept ??= (async () => {
      for (const entry of await fs.readdir(snapshotRoot).catch(() => [])) {
        const work = path.join(snapshotRoot, entry);
        const stat = await fs.stat(work).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > ABANDONED_AFTER_MS) await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      }
    })();
    return swept;
  };

  const worktreeOf = async (directory: string): Promise<Worktree | null> => {
    const cached = worktrees.get(directory);
    if (cached && now() - cached.at < WORKTREE_CACHE_MS) return cached.worktree;
    const worktree = await git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], directory).then((output) => {
      const [root, gitDir, commonDir] = output.trim().split('\n');
      return root && gitDir && commonDir ? { root, gitDir, commonDir } : null;
    }, () => null);
    if (worktrees.size >= WORKTREE_CACHE_ENTRIES) worktrees.clear();
    worktrees.set(directory, { worktree, at: now() });
    return worktree;
  };

  const worktreesFor = async ({ command, cwd, sessionWorktree }: NativeCommandStart): Promise<Worktree[]> => {
    const session = await worktreeOf(cwd);
    if (!session) return [];
    const found = new Map<string, Worktree>(sessionWorktree ? [[session.root, session]] : []);
    for (const target of pathsNamedBy(command, cwd)) {
      if (found.size >= MAX_WORKTREES_PER_COMMAND) break;
      const directory = await nearestDirectory(target);
      const worktree = directory ? await worktreeOf(directory) : null;
      if (worktree && worktree.commonDir === session.commonDir && worktree.root !== session.root) found.set(worktree.root, worktree);
    }
    return [...found.values()];
  };

  const captureTree = async (root: string, env: GitEnv): Promise<string> => {
    await git(['-c', 'core.fsmonitor=false', '-c', 'core.splitIndex=false', '--literal-pathspecs', 'add', '--all', '--', '.'], root, env);
    return (await git(['write-tree'], root, env)).trim();
  };

  const release = async (snapshot: Snapshot): Promise<void> => {
    const neighbours = running.get(snapshot.root);
    neighbours?.delete(snapshot);
    if (neighbours?.size === 0) running.delete(snapshot.root);
    await fs.rm(snapshot.work, { recursive: true, force: true }).catch(() => undefined);
  };

  const openSnapshot = async (toolUseId: string, { root, gitDir, commonDir }: Worktree): Promise<Snapshot | null> => {
    const work = path.join(snapshotRoot, `${shortHash(toolUseId)}-${shortHash(root)}`);
    try {
      await fs.mkdir(path.join(work, 'objects'), { recursive: true });
      const index = await fs.stat(path.join(gitDir, 'index')).catch(() => null);
      if (index) {
        await fs.copyFile(path.join(gitDir, 'index'), path.join(work, 'index'));
        await fs.utimes(path.join(work, 'index'), index.atime, index.mtime);
      }
      const env = {
        GIT_INDEX_FILE: path.join(work, 'index'),
        GIT_OBJECT_DIRECTORY: path.join(work, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(commonDir, 'objects'),
      };
      const snapshot: Snapshot = { root, work, env, tree: await captureTree(root, env), shared: false };
      const neighbours = running.get(root) ?? new Set<Snapshot>();
      for (const other of neighbours) other.shared = true;
      if (neighbours.size > 0) snapshot.shared = true;
      neighbours.add(snapshot);
      running.set(root, neighbours);
      return snapshot;
    } catch {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      return null;
    }
  };

  const describeChange = async ({ root, env, tree }: Snapshot, after: string, budget: number): Promise<RootChange> => {
    const changes = changedEntries(await git(['diff-tree', '-r', '--no-renames', '--name-status', '-z', tree, after], root, env));
    const sizes = changedLineCounts(await git(['diff-tree', '-r', '--no-renames', '--numstat', '-z', tree, after], root, env));
    const files: BashEditDiffRecord['files'] = [];
    for (const { status, file } of changes) {
      if (files.length >= budget) break;
      const size = sizes.get(file);
      if (size === null || size === undefined || size > MAX_FILE_CHANGED_LINES) continue;
      const hunks = parseHunks(await git(['--literal-pathspecs', 'diff-tree', '-p', '--no-renames', '--no-color', '-U3', tree, after, '--', file], root, env));
      if (hunks.length === 0 || hunkChars(hunks) > MAX_FILE_DIFF_CHARS) continue;
      const entry: BashEditDiffRecord['files'][number] = { filePath: path.join(root, file), hunks };
      if (status === 'A') entry.created = true;
      if (status === 'D') entry.deleted = true;
      files.push(entry);
    }
    return { files, names: changes.map(({ file }) => path.join(root, file)) };
  };

  const closeSnapshot = async (snapshot: Snapshot, budget: number): Promise<RootChange | null> => {
    try {
      const after = await captureTree(snapshot.root, snapshot.env);
      return after === snapshot.tree ? null : await describeChange(snapshot, after, budget);
    } catch {
      return null;
    } finally {
      await release(snapshot);
    }
  };

  const keep = async (sessionId: string, toolUseId: string, record: BashEditDiffRecord): Promise<void> => {
    recent.delete(toolUseId);
    recent.set(toolUseId, record);
    for (const oldest of recent.keys()) {
      if (recent.size <= LIVE_RECORDS) break;
      recent.delete(oldest);
    }
    const file = fileOf(sessionId);
    await fs.mkdir(recordRoot, { recursive: true });
    await fs.appendFile(file, `${JSON.stringify({ toolUseId, record })}\n`, { mode: 0o600 });
  };

  const drop = async (toolUseId: string): Promise<void> => {
    opening.delete(toolUseId);
    const command = open.get(toolUseId);
    if (!command) return;
    open.delete(toolUseId);
    await Promise.all(command.snapshots.map(release));
  };

  const dropAbandoned = async (): Promise<void> => {
    const abandoned = [...open].filter(([, command]) => now() - command.openedAt > ABANDONED_AFTER_MS).map(([toolUseId]) => toolUseId);
    await Promise.all(abandoned.map(drop));
  };

  const readSaved = async (sessionId: string): Promise<Array<{ toolUseId: string; record: BashEditDiffRecord }>> => {
    let text = '';
    try {
      text = await fs.readFile(fileOf(sessionId), 'utf8');
    } catch (error) {
      if (!missingFile.safeParse(error).success) console.warn('[native-agents] Command change records unreadable for session', sessionId);
      return [];
    }
    const saved: Array<{ toolUseId: string; record: BashEditDiffRecord }> = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry = savedRecord.safeParse(JSON.parse(line));
        if (entry.success) saved.push(entry.data);
      } catch {
        continue;
      }
    }
    return saved;
  };

  return {
    async before(sessionId, toolUseId, start) {
      if (start.background || open.has(toolUseId) || opening.has(toolUseId)) return;
      opening.set(toolUseId, sessionId);
      await sweepLeftovers();
      await dropAbandoned();
      const snapshots: Snapshot[] = [];
      for (const worktree of await worktreesFor(start)) {
        const snapshot = await openSnapshot(toolUseId, worktree);
        if (snapshot) snapshots.push(snapshot);
      }
      if (!opening.delete(toolUseId)) await Promise.all(snapshots.map(release));
      else if (snapshots.length > 0) open.set(toolUseId, { sessionId, openedAt: now(), snapshots });
    },

    async after(toolUseId) {
      const command = open.get(toolUseId);
      if (!command) return;
      open.delete(toolUseId);
      const files: BashEditDiffRecord['files'] = [];
      const names: string[] = [];
      let shared = false;
      for (const snapshot of command.snapshots) {
        const change = await closeSnapshot(snapshot, MAX_HUNK_FILES - files.length);
        if (!change) continue;
        files.push(...change.files);
        names.push(...change.names);
        if (snapshot.shared) shared = true;
      }
      if (names.length === 0) return;
      const record: BashEditDiffRecord = { files, moreFiles: names.length - files.length, changedFiles: names.slice(0, MAX_NAMED_FILES) };
      if (shared) record.shared = true;
      await keep(command.sessionId, toolUseId, record).catch(() => {
        console.warn('[native-agents] Command change record could not be saved for session', command.sessionId);
      });
    },

    discard: drop,

    async discardSession(sessionId) {
      for (const [toolUseId, owner] of opening) if (owner === sessionId) opening.delete(toolUseId);
      const owned = [...open].filter(([, command]) => command.sessionId === sessionId).map(([toolUseId]) => toolUseId);
      await Promise.all(owned.map(drop));
    },

    recordFor: (toolUseId) => recent.get(toolUseId) ?? null,

    async sessionRecords(sessionId) {
      return new Map((await readSaved(sessionId)).map(({ toolUseId, record }) => [toolUseId, record]));
    },

    async fork(sourceId, targetId) {
      const kept = await readSaved(sourceId);
      if (kept.length === 0) return;
      await fs.mkdir(recordRoot, { recursive: true });
      await fs.writeFile(fileOf(targetId), kept.map((entry) => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 });
    },

    async forget(sessionId) {
      await fs.rm(fileOf(sessionId), { force: true });
    },
  };
};
