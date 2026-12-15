import { afterEach, describe, expect, test } from 'bun:test';
import { createSessionOwnershipIndex } from '@/components/session/sidebar/sessions/sessionOwnership';
import { buildKnownSessionDirectories } from '@/components/session/sidebar/list/sessionListDirectories';
import { findIntegrateCheckout, publishIntegrateCheckouts } from './worktrees/integrateCheckouts';
import { isManagedWorktreePath, resolveProjectForSessionDirectory } from './projectResolution';
import { getSafeStorage } from '@/stores/utils/safeStorage';

const projects = [
  { id: 'openchamber', path: '/workspace/openchamber', label: 'OpenChamber' },
];

// Managed worktrees are created under the OpenCode data directory, which lives
// inside the user's home. A home-directory project therefore matches every one
// of them by ancestry.
const HOME_PROJECT = { id: 'home', path: '/home/dev', label: 'Home' };
const MANAGED_WORKTREE = '/home/dev/.local/share/opencode/worktree/8d0a4f25c1047e2bcc01775a8df69c80642ef52d/chatgpt';

describe('isManagedWorktreePath', () => {
  test('matches a managed checkout and its subdirectories', () => {
    expect(isManagedWorktreePath(MANAGED_WORKTREE)).toBe(true);
    expect(isManagedWorktreePath(`${MANAGED_WORKTREE}/packages/ui`)).toBe(true);
    expect(isManagedWorktreePath('/home/dev/.local/share/opencode/worktree/8d0a4f25')).toBe(true);
  });

  test('does not match the registry root, unrelated paths, or empty input', () => {
    expect(isManagedWorktreePath('/home/dev/.local/share/opencode/worktree')).toBe(false);
    expect(isManagedWorktreePath('/home/dev/.local/share/opencode')).toBe(false);
    expect(isManagedWorktreePath('/home/dev/Documents/app')).toBe(false);
    expect(isManagedWorktreePath(null)).toBe(false);
  });

  test('normalizes Windows separators and trailing slashes', () => {
    expect(isManagedWorktreePath('C:\\Users\\dev\\AppData\\opencode\\worktree\\abc\\feature')).toBe(true);
    expect(isManagedWorktreePath('/home/dev/.local/share/opencode/worktree/')).toBe(false);
  });
});

describe('resolveProjectForSessionDirectory', () => {
  test('resolves descendants of Unix and Windows drive root projects', () => {
    const roots = [{ id: 'unix', path: '/' }, { id: 'drive', path: 'C:/' }];
    expect(resolveProjectForSessionDirectory(roots, new Map(), '/workspace/project')?.id).toBe('unix');
    expect(resolveProjectForSessionDirectory(roots, new Map(), 'c:\\Users\\Developer\\Project')?.id).toBe('drive');
    expect(resolveProjectForSessionDirectory(roots, new Map(), 'D:/Project')).toBeNull();
  });

  test('matches a project or worktree only at a path segment boundary', () => {
    const worktrees = new Map([
      ['/workspace/openchamber', [{ path: '/worktrees/feature', projectDirectory: '/workspace/openchamber', branch: 'feature', label: 'feature' }]],
    ]);
    expect(resolveProjectForSessionDirectory(projects, worktrees, '/workspace/openchamber')).toEqual(projects[0]);
    expect(resolveProjectForSessionDirectory(projects, worktrees, '/workspace/openchamber/packages/ui')).toEqual(projects[0]);
    expect(resolveProjectForSessionDirectory(projects, worktrees, '/workspace/openchamber-other')).toBeNull();
    expect(resolveProjectForSessionDirectory(projects, worktrees, '/worktrees/feature/src')).toEqual(projects[0]);
    expect(resolveProjectForSessionDirectory(projects, worktrees, '/worktrees/feature-2')).toBeNull();
  });

  test('resolves a sibling worktree to its registered project', () => {
    const worktrees = new Map([
      ['/workspace/openchamber', [{
        path: '/workspace/openchamber-feature',
        projectDirectory: '/workspace/openchamber',
        branch: 'feature',
        label: 'feature',
      }]],
    ]);

    expect(resolveProjectForSessionDirectory(projects, worktrees, '/workspace/openchamber-feature')).toEqual(projects[0]);
  });

  test('resolves a registered managed worktree to its project, not the ancestor home project', () => {
    const worktrees = new Map([
      ['/workspace/openchamber', [{
        path: MANAGED_WORKTREE,
        projectDirectory: '/workspace/openchamber',
        branch: 'chatgpt',
        label: 'chatgpt',
      }]],
    ]);

    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], worktrees, MANAGED_WORKTREE))
      .toEqual(projects[0]);
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], worktrees, `${MANAGED_WORKTREE}/packages/ui`))
      .toEqual(projects[0]);
  });

  test('gives a managed worktree missing from the registry to a project registered at exactly its directory', () => {
    const worktreeProject = { id: 'worktree', path: MANAGED_WORKTREE, label: 'Worktree' };
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT, worktreeProject], new Map(), MANAGED_WORKTREE))
      .toEqual(worktreeProject);
    // Only the exact directory: a subdirectory still waits for the registry.
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT, worktreeProject], new Map(), `${MANAGED_WORKTREE}/packages/ui`))
      .toBeNull();
  });

  test('leaves a managed worktree missing from the registry unresolved', () => {
    // Discovery has not published the freshly created worktree yet. Attributing
    // it to the home project would switch the sidebar to that project when the
    // session is selected.
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], new Map(), MANAGED_WORKTREE)).toBeNull();
  });

  test('prefers the worktree registry over an ancestor project', () => {
    const worktrees = new Map([
      ['/workspace/openchamber', [{
        path: '/home/dev/checkouts/openchamber-feature',
        projectDirectory: '/workspace/openchamber',
        branch: 'feature',
        label: 'feature',
      }]],
    ]);

    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], worktrees, '/home/dev/checkouts/openchamber-feature'))
      .toEqual(projects[0]);
  });

  test('prefers a project registered at the exact directory over the registry', () => {
    const nested = { id: 'nested', path: '/home/dev/checkouts/openchamber-feature', label: 'Nested' };
    const worktrees = new Map([
      ['/workspace/openchamber', [{
        path: '/home/dev/checkouts/openchamber-feature',
        projectDirectory: '/workspace/openchamber',
        branch: 'feature',
        label: 'feature',
      }]],
    ]);

    expect(resolveProjectForSessionDirectory([...projects, nested], worktrees, '/home/dev/checkouts/openchamber-feature'))
      .toEqual(nested);
  });

  test('still resolves an ordinary directory to its nearest ancestor project', () => {
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], new Map(), '/workspace/openchamber/packages/ui'))
      .toEqual(projects[0]);
    expect(resolveProjectForSessionDirectory([...projects, HOME_PROJECT], new Map(), '/home/dev/Documents/notes'))
      .toEqual(HOME_PROJECT);
  });

  test('prefers registered worktree ownership over a containing project', () => {
    const configuredProjects = [
      { id: 'home', path: '/Users/elfy', label: 'Home' },
      { id: 'infoscan', path: '/Users/elfy/GitRepos/infoscan', label: 'InfoScan' },
    ];
    const worktreePath = '/Users/elfy/.local/share/opencode/worktree/refactor-self-hosted-runners';
    const worktrees = new Map([
      ['/Users/elfy/GitRepos/infoscan', [{
        path: worktreePath,
        projectDirectory: '/Users/elfy/GitRepos/infoscan',
        branch: 'refactor/self-hosted-runners',
        label: 'refactor/self-hosted-runners',
      }]],
    ]);

    expect(resolveProjectForSessionDirectory(configuredProjects, worktrees, worktreePath)).toEqual(configuredProjects[1]);
  });
});

describe('a checkout integration opened', () => {
  const home = { id: 'home', path: '/Users/elfy' };
  const app = { id: 'app', path: '/Users/elfy/app' };
  const checkout = '/Users/elfy/.config/openchamber/tmp/oc-integrate-x';

  afterEach(() => {
    for (const projectPath of [app.path, '/Users/elfy/app/packages/ui']) publishIntegrateCheckouts(projectPath, app.path, []);
  });

  test('is remembered for the next load of this server only', () => {
    publishIntegrateCheckouts(app.path, app.path, [checkout]);
    const stored = JSON.parse(getSafeStorage().getItem('oc.integrateCheckouts.v1') ?? '{}');
    expect(Object.values(stored)).toEqual([{ [app.path]: { repositoryRoot: app.path, paths: [checkout] } }]);
    expect(findIntegrateCheckout(`${checkout}/src`)?.path).toBe(checkout);
    publishIntegrateCheckouts(app.path, app.path, []);
    expect(getSafeStorage().getItem('oc.integrateCheckouts.v1')).toBe('{}');
  });

  test('belongs to its repository\'s project and is not a listed worktree', () => {
    publishIntegrateCheckouts(app.path, app.path, [checkout]);

    expect(resolveProjectForSessionDirectory([home, app], new Map(), `${checkout}/src`)).toEqual(app);
    expect(buildKnownSessionDirectories([home, app], new Map()).has(checkout)).toBe(true);
    const ownership = createSessionOwnershipIndex(
      [{ id: 'resolver', directory: checkout, projectID: 'x', title: '', time: { created: 1, updated: 1 }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }],
      [home, app].map(({ id, path }) => ({ id, normalizedPath: path })), new Map(), false,
    );
    expect(ownership.bySessionId.get('resolver')).toMatchObject({ projectId: 'app', scopeDirectory: app.path, kind: 'project' });

    publishIntegrateCheckouts(app.path, app.path, []);
    expect(resolveProjectForSessionDirectory([home, app], new Map(), checkout)).toEqual(home);
  });

  test('is forgotten for every project of the repository once one listing leaves it out', () => {
    publishIntegrateCheckouts('/Users/elfy/app/packages/ui', app.path, [checkout]);
    publishIntegrateCheckouts(app.path, app.path, [checkout]);
    publishIntegrateCheckouts(app.path, app.path, []);
    expect(findIntegrateCheckout(checkout)).toBeNull();
  });

  test('keeps what another window stored for another project', () => {
    publishIntegrateCheckouts(app.path, app.path, [checkout]);
    const key = 'oc.integrateCheckouts.v1';
    const stored = JSON.parse(getSafeStorage().getItem(key) ?? '{}');
    const other = { repositoryRoot: '/Users/elfy/other', paths: ['/tmp/oc-integrate-y'] };
    for (const runtime of Object.keys(stored)) stored[runtime]['/Users/elfy/other'] = other;
    getSafeStorage().setItem(key, JSON.stringify(stored));
    publishIntegrateCheckouts(app.path, app.path, []);
    expect(Object.values(JSON.parse(getSafeStorage().getItem(key) ?? '{}'))).toEqual([{ '/Users/elfy/other': other }]);
    getSafeStorage().removeItem(key);
  });

  test('belongs to a project opened on a folder of the repository', () => {
    const folder = { id: 'folder', path: '/Users/elfy/app/packages/ui' };
    publishIntegrateCheckouts(folder.path, app.path, [checkout]);
    expect(resolveProjectForSessionDirectory([folder], new Map(), checkout)).toEqual(folder);
  });
});
