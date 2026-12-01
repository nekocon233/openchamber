import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { chooseAutoNestedRepo, discoversNestedRepos } from '@/lib/nestedRepositories';
import { normalizePath } from '@/lib/pathNormalization';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore } from '@/stores/useGitStore';
import { useProjectsStore } from '@/stores/useProjectsStore';

const NO_DIRECTORIES: readonly string[] = [];

export function useProjectPullDirectories(directory: string, enabled: boolean, active: boolean) {
  const { git } = useRuntimeAPIs();
  const home = useDirectoryStore(state => state.homeDirectory);
  const paths = useProjectsStore(useShallow(state => enabled ? state.projects.flatMap(project => normalizePath(project.path) ?? []) : NO_DIRECTORIES));
  const selected = useGitStore(useShallow(state => paths.map(path => state.nestedRepoSelection.get(path) ?? path)));
  const [discovered, setDiscovered] = React.useState<{ directory: string; selected: readonly string[]; directories: readonly string[] }>();
  const matchesScope = discovered?.directory === directory && discovered.selected === selected;
  React.useEffect(() => {
    if (!enabled || !active || matchesScope) return;
    let current = true;
    const isCurrentRuntime = captureRuntimeInstance();
    const gitStore = useGitStore.getState();
    void Promise.all(selected.map(async (checkout, index) => {
      if (checkout === directory || checkout !== paths[index] || !discoversNestedRepos(checkout, home)) return checkout;
      try {
        const isRepo = gitStore.directories.get(checkout)?.isGitRepo ?? await git.checkIsGitRepository(checkout);
        if (isRepo || !current || !isCurrentRuntime()) return checkout;
        await gitStore.ensureNestedRepos(checkout);
        const repos = useGitStore.getState().nestedReposByRoot.get(checkout);
        return chooseAutoNestedRepo(checkout, Array.isArray(repos) ? repos : null) ?? checkout;
      } catch {
        return checkout;
      }
    })).then(directories => {
      if (current && isCurrentRuntime()) setDiscovered({ directory, selected, directories: [...new Set([directory, ...directories])] });
    });
    return () => { current = false; };
  }, [active, directory, enabled, git, home, matchesScope, paths, selected]);
  return enabled ? matchesScope ? discovered.directories : NO_DIRECTORIES : null;
}
