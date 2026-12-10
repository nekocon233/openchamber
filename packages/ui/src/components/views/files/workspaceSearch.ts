import type { FileContentSearchMatch, FileContentSearchStop, FilesAPI } from '@/lib/api/types';
import { buildWorkspaceSymbolQueryRegex, parseWorkspaceSymbolMatches, type WorkspaceSymbolItem } from '@/lib/codemirror/symbolNavigation';
import { getRelativeFilePath, isFilePathWithinDirectory, normalizeFilePath } from '@/lib/path-utils';
import { rankBySubsequence } from '@/lib/search/subsequenceSearch';

const RESULT_LIMIT = 40;
const FILE_PATH_OPTIONS = { preserveWhitespace: true };

export const WORKSPACE_SEARCH_KINDS = ['files', 'symbols', 'text'] as const;
export type WorkspaceSearchKind = typeof WORKSPACE_SEARCH_KINDS[number];

type FileResult = {
  kind: 'files';
  path: string;
  relativePath: string;
  line?: number;
  column?: number;
};

export type WorkspaceSearchResult = FileResult
  | ({ kind: 'symbols' } & Pick<WorkspaceSymbolItem, 'path' | 'relativePath' | 'name' | 'line' | 'column'>)
  | ({ kind: 'text' } & FileContentSearchMatch);

export type WorkspaceSearchScope = {
  directory: string;
  nestedWorktrees: readonly string[];
  includeHidden: boolean;
  respectGitignore: boolean;
  files: Pick<FilesAPI, 'search' | 'searchContents'>;
};

export type WorkspaceSearchAnswer =
  | { status: 'results'; results: WorkspaceSearchResult[]; stopped: FileContentSearchStop | null }
  | { status: 'failed' | 'unavailable' };

export function getNestedSearchWorktrees(directory: string, paths: readonly string[]): string[] {
  return paths.map((path) => normalizeFilePath(path))
    .filter((path) => isFilePathWithinDirectory(path, directory) && getRelativeFilePath(path, directory) !== '.');
}

function workspaceSearchRelativePath(scope: WorkspaceSearchScope, path: string): string | null {
  if (!isFilePathWithinDirectory(path, scope.directory, FILE_PATH_OPTIONS)
    || scope.nestedWorktrees.some((worktree) => isFilePathWithinDirectory(path, worktree, FILE_PATH_OPTIONS))) return null;
  const relativePath = getRelativeFilePath(path, scope.directory, FILE_PATH_OPTIONS);
  return relativePath === '.' ? null : relativePath;
}

export function getOpenWorkspaceFiles(scope: WorkspaceSearchScope, paths: readonly string[]): WorkspaceSearchResult[] {
  const results: FileResult[] = [];
  for (const path of new Set(paths)) {
    const relativePath = workspaceSearchRelativePath(scope, path);
    if (relativePath) results.push({ kind: 'files', path, relativePath });
    if (results.length === RESULT_LIMIT) break;
  }
  return results;
}

function parseFileQuery(query: string) {
  const location = /^(.+?):(\d+)(?::(\d+))?$/.exec(query);
  if (location) {
    const line = Number(location[2]);
    const column = Number(location[3] ?? 1);
    if (Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0) {
      return { path: location[1], line, column };
    }
  }
  return { path: query };
}

export async function searchWorkspace(kind: WorkspaceSearchKind, scope: WorkspaceSearchScope, query: string, signal: AbortSignal): Promise<WorkspaceSearchAnswer> {
  const { directory, nestedWorktrees, files, includeHidden, respectGitignore } = scope;
  const options = { directory, includeHidden, respectGitignore, signal };
  const limit = nestedWorktrees.length > 0 ? 120 : RESULT_LIMIT + 1;

  if (kind === 'files') {
    const target = parseFileQuery(query);
    const nameQuery = getRelativeFilePath(target.path, directory);
    const hits = await files.search({ ...options, query: nameQuery, maxResults: limit });
    const candidates = hits.flatMap((hit) => {
      const path = normalizeFilePath(hit.path, FILE_PATH_OPTIONS);
      const relativePath = workspaceSearchRelativePath(scope, path);
      return relativePath ? [{ kind: 'files' as const, path, relativePath, line: target.line, column: target.column }] : [];
    });
    const results = rankBySubsequence(candidates, nameQuery, (file) => file.relativePath, { limit: RESULT_LIMIT + 1, paths: true }).map(({ item }) => item);
    return {
      status: 'results',
      results: results.slice(0, RESULT_LIMIT),
      stopped: hits.length === limit || results.length > RESULT_LIMIT ? 'limit' : null,
    };
  }

  if (!files.searchContents) return { status: 'unavailable' };
  const regex = kind === 'symbols';
  const answer = await files.searchContents({ ...options, regex, query: regex ? buildWorkspaceSymbolQueryRegex(query) : query, limit });
  if (answer.status === 'unavailable') return answer;
  if (answer.status === 'invalid-pattern') return { status: 'failed' };

  const matches = answer.matches.filter((hit) => workspaceSearchRelativePath(scope, hit.path) !== null);
  const results = regex
    ? parseWorkspaceSymbolMatches(matches).map((symbol) => ({ ...symbol, kind: 'symbols' as const }))
    : matches.map((match) => ({ ...match, kind: 'text' as const }));
  return {
    status: 'results',
    results: results.slice(0, RESULT_LIMIT),
    stopped: answer.stopped ?? (results.length > RESULT_LIMIT ? 'limit' : null),
  };
}
