import type { ProjectEntry } from "@/lib/api/types";
import type { WorktreeMetadata } from "@/types/worktree";

import { normalizePath } from "@/lib/pathNormalization";
import { findIntegrateCheckout } from "@/lib/worktrees/integrateCheckouts";
import { spaceProjectDirectoryOf } from "@/lib/spaces/spaces-store";
export const normalizeProjectPath = normalizePath;

/**
 * Managed worktree checkouts live at
 * `<XDG_DATA_HOME>/opencode/worktree/<project id>/<name>` (server side:
 * `getOpenCodeDataPath` in `packages/web/server/lib/git/service.js`). That data
 * directory defaults to `~/.local/share`, so every managed worktree is a
 * descendant of the user's home directory — and of any other directory they
 * happen to have registered as a project.
 *
 * Ancestor matching must therefore never claim these paths: the registry is the
 * only source that knows which project a worktree belongs to.
 */
const MANAGED_WORKTREE_SEGMENT = "/opencode/worktree/";

export const isManagedWorktreePath = (directory: string | null | undefined): boolean => {
  const nd = normalizeProjectPath(directory ?? null);
  if (!nd) return false;
  const index = nd.indexOf(MANAGED_WORKTREE_SEGMENT);
  // The registry root itself (`.../opencode/worktree`) is not a checkout, so a
  // match only counts when at least the project-id level follows it.
  return index >= 0 && nd.length > index + MANAGED_WORKTREE_SEGMENT.length;
};

type DirectoryAnswers<Answer> = Map<string, Answer>;
const MAX_REMEMBERED_DIRECTORIES = 5_000;

const remember = <Answer,>(answers: DirectoryAnswers<Answer>, directory: string, answer: Answer): Answer => {
  if (answers.size >= MAX_REMEMBERED_DIRECTORIES) answers.clear();
  answers.set(directory, answer);
  return answer;
};

const answersFor = <Key extends object, Answer>(store: WeakMap<Key, Answer>, key: Key, create: () => Answer): Answer => {
  const existing = store.get(key);
  if (existing) return existing;
  const created = create();
  store.set(key, created);
  return created;
};

type WorktreeMatch = { project: ProjectEntry; matchedWorktreePathLength: number } | null;

const projectAnswers = new WeakMap<ProjectEntry[], DirectoryAnswers<ProjectEntry | null>>();
const worktreeAnswers = new WeakMap<Map<string, WorktreeMetadata[]>, WeakMap<ProjectEntry[], DirectoryAnswers<WorktreeMatch>>>();

const isAtOrUnder = (path: string, base: string): boolean => (
  path === base || (path.startsWith(base) && (base.endsWith('/') || path.charCodeAt(base.length) === 47))
);

export const resolveProjectForDirectory = (
  projects: ProjectEntry[],
  directory: string | null,
): ProjectEntry | null => {
  const nd = normalizeProjectPath(directory);
  if (!nd) return null;
  const answers = answersFor(projectAnswers, projects, () => new Map());
  const known = answers.get(nd);
  if (known !== undefined) return known;
  let best: ProjectEntry | null = null;
  for (const p of projects) {
    const pp = normalizeProjectPath(p.path);
    if (!pp) continue;
    if (!isAtOrUnder(nd, pp)) continue;
    if (!best || pp.length > (normalizeProjectPath(best.path)?.length ?? 0)) best = p;
  }
  return remember(answers, nd, best);
};

const findProjectOfWorktree = (
  projects: ProjectEntry[],
  availableWorktreesByProject: Map<string, WorktreeMetadata[]>,
  nd: string,
): WorktreeMatch => {
  let matchedWorktree: WorktreeMetadata | null = null;
  let matchedProjectPath: string | null = null;
  let bestLen = -1;
  for (const [projectPath, worktrees] of availableWorktreesByProject.entries()) {
    for (const wt of worktrees) {
      const wp = normalizeProjectPath(wt.path);
      if (!wp) continue;
      if (!isAtOrUnder(nd, wp)) continue;
      if (wp.length > bestLen) {
        bestLen = wp.length;
        matchedWorktree = wt;
        matchedProjectPath = normalizeProjectPath(projectPath);
      }
    }
  }
  if (!matchedWorktree) return null;
  const candidates = [normalizeProjectPath(matchedWorktree.projectDirectory), matchedProjectPath]
    .filter((v): v is string => Boolean(v));
  for (const c of candidates) {
    const exact = projects.find((p) => normalizeProjectPath(p.path) === c) ?? null;
    if (exact) return { project: exact, matchedWorktreePathLength: bestLen };
    const nested = resolveProjectForDirectory(projects, c);
    if (nested) return { project: nested, matchedWorktreePathLength: bestLen };
  }
  return null;
};

const resolveExactProjectForDirectory = (
  projects: ProjectEntry[],
  directory: string | null,
): ProjectEntry | null => {
  const nd = normalizeProjectPath(directory);
  if (!nd) return null;
  return projects.find((p) => normalizeProjectPath(p.path) === nd) ?? null;
};

/**
 * Resolve the project a session's directory belongs to, in decreasing order of
 * authority:
 *
 * 1. a project registered at exactly this directory;
 * 2. the worktree registry, which knows the owning project of a checkout;
 * 3. the nearest ancestor project.
 *
 * The registry outranks ancestor matching because a worktree living inside an
 * unrelated registered directory still belongs to the repository it was cut
 * from. A managed worktree missing from the registry — one created moments ago,
 * before discovery caught up — resolves to no project at all rather than to an
 * ancestor, unless a project is registered at exactly its directory:
 * attributing it to, say, a project registered at the home directory makes
 * selecting that session switch the sidebar to a different project.
 */
const resolveProjectFromWorktreeDirectory = (
  projects: ProjectEntry[],
  availableWorktreesByProject: Map<string, WorktreeMetadata[]>,
  directory: string | null,
): WorktreeMatch => {
  const nd = normalizeProjectPath(directory);
  if (!nd) return null;
  const answers = answersFor(answersFor(worktreeAnswers, availableWorktreesByProject, () => new WeakMap()), projects, () => new Map());
  const known = answers.get(nd);
  return known === undefined ? remember(answers, nd, findProjectOfWorktree(projects, availableWorktreesByProject, nd)) : known;
};

export const resolveProjectForSessionDirectory = (
  projects: ProjectEntry[],
  availableWorktreesByProject: Map<string, WorktreeMetadata[]>,
  directory: string | null,
  spaceProjectDirectory: string | null = spaceProjectDirectoryOf(directory),
): ProjectEntry | null => {
  if (spaceProjectDirectory) return resolveProjectForDirectory(projects, spaceProjectDirectory);
  const exactProject = resolveExactProjectForDirectory(projects, directory);
  if (exactProject) return exactProject;

  for (const projectPath of findIntegrateCheckout(directory)?.projectPaths ?? []) {
    const project = resolveProjectForDirectory(projects, projectPath);
    if (project) return project;
  }
  const directProject = resolveProjectForDirectory(projects, directory);
  const worktreeResolution = resolveProjectFromWorktreeDirectory(projects, availableWorktreesByProject, directory);

  // A managed worktree is owned by whichever project the registry says cut
  // it, never by an ancestor directory. Discovery may not have published it
  // yet; handing it to a containing project (the home directory, typically)
  // would switch the sidebar there when the session is selected.
  if (!worktreeResolution && isManagedWorktreePath(directory)) return null;

  if (!directProject) return worktreeResolution?.project ?? null;
  if (!worktreeResolution) return directProject;

  const directPathLength = normalizeProjectPath(directProject.path)?.length ?? 0;
  return worktreeResolution.matchedWorktreePathLength > directPathLength
    ? worktreeResolution.project
    : directProject;
};
