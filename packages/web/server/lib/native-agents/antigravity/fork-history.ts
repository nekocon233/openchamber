import path from 'node:path';

import { encodeAntigravitySessionId } from '../ids.js';
import type { RegistrySessionEntry } from '../registry.js';
import type { AgyParsedTranscript, AgyTranscriptStep } from './protocol.js';

export type AgyForkSource = NonNullable<RegistrySessionEntry['antigravityFork']>;

interface ForkHistory {
  entries: AgyTranscriptStep[];
  complete: boolean;
  taskOwners?: Map<number, string>;
}
type ForkTraversal = { visited: Set<string>; taskOwners: Map<number, string> };

export const createAgyForkHistory = ({ getSession, readOwnedTranscript }: {
  getSession: (id: string) => Promise<RegistrySessionEntry | null>;
  readOwnedTranscript: (nativeId: string) => AgyParsedTranscript | null;
}) => {
  const readSource = async (source: AgyForkSource | undefined, directory: string, traversal: ForkTraversal, before: number): Promise<ForkHistory> => {
    if (!source || source.throughStep < 0 || before <= 0) return { entries: [], complete: true };
    const { visited, taskOwners } = traversal;
    if (visited.has(source.nativeId) || visited.size >= 64) return { entries: [], complete: false };
    visited.add(source.nativeId);
    const entry = await getSession(encodeAntigravitySessionId(source.nativeId));
    if (entry && (entry.backend !== 'antigravity' || path.resolve(entry.directory) !== path.resolve(directory))) {
      return { entries: [], complete: false };
    }
    let transcript: AgyParsedTranscript | null = null;
    let readable = true;
    try { transcript = readOwnedTranscript(source.nativeId); }
    catch { readable = false; }
    const own = transcript?.entries.filter(({ step_index }) => step_index <= source.throughStep && step_index < before) ?? [];
    const inherited = await readSource(entry?.antigravityFork, directory, traversal, Math.min(before, source.throughStep + 1, own[0]?.step_index ?? Infinity));
    for (const item of own) {
      if (item.type === 'GENERIC' || item.type === 'SYSTEM_MESSAGE') taskOwners.set(item.step_index, source.nativeId);
    }
    const entries = [...inherited.entries, ...own];
    return {
      entries,
      complete: readable && inherited.complete && (!transcript || transcript.malformed === 0 && transcript.unknownTypes.length === 0)
        && (source.throughStep >= before || entries.at(-1)?.step_index === source.throughStep),
    };
  };
  return async (entry: RegistrySessionEntry | null, directory: string, own: AgyParsedTranscript | null): Promise<ForkHistory> => {
    if (!entry?.antigravityFork) return { entries: own?.entries ?? [], complete: true };
    const before = own?.entries[0]?.step_index ?? Infinity;
    const taskOwners = new Map<number, string>();
    const inherited = await readSource(entry.antigravityFork, directory, { visited: new Set([entry.nativeId]), taskOwners }, before);
    return { entries: [...inherited.entries, ...(own?.entries ?? [])], complete: inherited.complete, taskOwners };
  };
};
