import { z } from 'zod';
import { REPOSITORY_CONTEXT_PANEL_MODES, type RepositoryContextPanelMode } from '@/lib/surfaces/modes';
import type { AppRouteState } from './serializeRoute';

const BACK_GUARD_KEY = '__openchamberBackGuard';
const WORKSPACE_TAB_KEY = '__openchamberWorkspaceTab';
const workspaceTabSchema = z.enum(REPOSITORY_CONTEXT_PANEL_MODES);
const ROUTE_POSITION_KEY = '__openchamberRoutePosition';

export function routeHistoryPosition(): number | undefined {
  const position: unknown = window.history.state?.[ROUTE_POSITION_KEY];
  return typeof position === 'number' ? position : undefined;
}

export function initializeRouteHistoryPosition(): void {
  if (routeHistoryPosition() === undefined) {
    window.history.replaceState({ ...window.history.state, [ROUTE_POSITION_KEY]: 0 }, '');
  }
}

function nextRoutePosition(): number {
  initializeRouteHistoryPosition();
  return (routeHistoryPosition() ?? 0) + 1;
}

type BackGuardState = { [BACK_GUARD_KEY]?: boolean; [WORKSPACE_TAB_KEY]?: unknown };

export function isBackGuardEntry(): boolean {
  const state: BackGuardState | null = window.history.state;
  return state?.[BACK_GUARD_KEY] === true;
}

export function readBackGuardWorkspaceTab(): RepositoryContextPanelMode | null {
  const state: BackGuardState | null = window.history.state;
  const tab = state?.[WORKSPACE_TAB_KEY];
  if (state?.[BACK_GUARD_KEY] !== true || tab == null) return null;
  return workspaceTabSchema.safeParse(tab).data ?? null;
}

export function replaceBackGuardWorkspaceTab(tab: RepositoryContextPanelMode | null): void {
  if (!isBackGuardEntry() || readBackGuardWorkspaceTab() === tab) return;
  try {
    window.history.replaceState({ ...window.history.state, [WORKSPACE_TAB_KEY]: tab }, '');
  } catch {
    return;
  }
}

export function pushBackGuard(workspaceTab: RepositoryContextPanelMode | null = null): void {
  window.history.pushState(workspaceTab === null
    ? { [BACK_GUARD_KEY]: true }
    : { [BACK_GUARD_KEY]: true, [WORKSPACE_TAB_KEY]: workspaceTab }, '');
}

const PREVIEW_FRAME_KEY = '__openchamberPreviewFrame';

type PreviewFrameState = { [PREVIEW_FRAME_KEY]?: string };

export function pushPreviewFrameGuard(id: string): void {
  window.history.pushState({ [BACK_GUARD_KEY]: true, [PREVIEW_FRAME_KEY]: id, [ROUTE_POSITION_KEY]: nextRoutePosition() }, '');
}

export function isPreviewFrameGuard(id: string): boolean {
  const state: PreviewFrameState | null = window.history.state;
  return state?.[PREVIEW_FRAME_KEY] === id;
}

export function pushRouteEntry(state: { route?: AppRouteState }, url: string): void {
  if (!isBackGuardEntry()) {
    window.history.pushState({ ...state, [ROUTE_POSITION_KEY]: nextRoutePosition() }, '', url);
    return;
  }
  const workspaceTab = readBackGuardWorkspaceTab();
  window.history.replaceState({ ...state, [ROUTE_POSITION_KEY]: routeHistoryPosition() }, '', url);
  pushBackGuard(workspaceTab);
}
