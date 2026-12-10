import React from 'react';

import {
  searchWorkspace,
  type WorkspaceSearchAnswer,
  type WorkspaceSearchKind,
  type WorkspaceSearchResult,
  type WorkspaceSearchScope,
} from '@/components/views/files/workspaceSearch';
import type { FilesAPI } from '@/lib/api/types';
import { toastContextFileOpenFailure, validateContextFileOpen } from '@/lib/contextFileOpenGuard';
import { getRuntimeEndpointGeneration } from '@/lib/runtime-switch';
import { shortcutRegistry } from '@/lib/shortcuts';

import { useDebouncedValue } from './useDebouncedValue';

export type WorkspaceSearchState = WorkspaceSearchAnswer | { status: 'idle' | 'loading' };

export function useWorkspaceSearchGroup(kind: WorkspaceSearchKind, scope: WorkspaceSearchScope, query: string): WorkspaceSearchState {
  const request = React.useMemo(() => query ? { kind, scope, query } : null, [kind, scope, query]);
  const debounced = useDebouncedValue(request, 200);
  const [response, setResponse] = React.useState<{ request: NonNullable<typeof request>; answer: WorkspaceSearchAnswer }>();

  React.useEffect(() => {
    if (!request || request !== debounced) return;
    const generation = getRuntimeEndpointGeneration();
    const abort = new AbortController();
    const finish = (answer: WorkspaceSearchAnswer) => {
      if (!abort.signal.aborted && generation === getRuntimeEndpointGeneration()) {
        setResponse({ request, answer });
      }
    };
    void searchWorkspace(request.kind, request.scope, request.query, abort.signal)
      .then(finish, () => finish({ status: 'failed' }));
    return () => abort.abort();
  }, [debounced, request]);

  if (!request) return { status: 'idle' };
  return response && response.request === request ? response.answer : { status: 'loading' };
}

export function useWorkspaceSearchSelection(files: FilesAPI, scope: WorkspaceSearchScope, query: string, filter: string, onOpen: (result: WorkspaceSearchResult) => void) {
  const selection = React.useRef<symbol | null>(null);
  React.useEffect(() => shortcutRegistry.suspend(), []);
  React.useLayoutEffect(() => () => { selection.current = null; }, [query, filter, scope]);

  return async (result: WorkspaceSearchResult) => {
    if (selection.current) return;
    const request = Symbol();
    const generation = getRuntimeEndpointGeneration();
    selection.current = request;
    const validation = await validateContextFileOpen(files, result.path, { directory: scope.directory, requireExisting: true });
    if (selection.current !== request || generation !== getRuntimeEndpointGeneration()) return;
    selection.current = null;
    if (!validation.ok) {
      toastContextFileOpenFailure(result.path, validation);
      return;
    }
    onOpen(result);
  };
}
