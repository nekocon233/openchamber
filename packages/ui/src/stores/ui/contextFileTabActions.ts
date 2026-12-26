import { readFileDraft } from '@/lib/fileDrafts';
import { getZoneView, zoneOfMode, getDefaultContextZone } from '@/lib/workspace/zones';
import { useFilesViewTabsStore } from '../useFilesViewTabsStore';
import type { UIStore, UIStoreSlice } from './types';
import { normalizeDirectoryPath, normalizeContextTargetPath } from './contextTabs';
import { usesResidentEditor } from './contextPanelState';

const openFileTab = (state: UIStore, directory: string, filePath: string, preview: boolean) => {
  const tabs = state.contextPanelByDirectory[directory]?.tabs ?? [];
  const previewTab = preview ? tabs.find((tab) => tab.preview && tab.targetPath !== filePath) : undefined;
  if (previewTab?.targetPath && readFileDraft(previewTab.targetPath)) {
    state.pinContextPanelTab(directory, previewTab.id);
  }
  const replacedPreviewPath = previewTab?.targetPath && !readFileDraft(previewTab.targetPath) ? previewTab.targetPath : null;
  const alreadyOpen = tabs.some((tab) => tab.mode === 'file' && tab.targetPath === filePath);
  state.openContextPanelTab(directory, { mode: 'file', targetPath: filePath, preview });
  if (replacedPreviewPath && !alreadyOpen) {
    useFilesViewTabsStore.getState().removeOpenPath(directory, replacedPreviewPath);
  }
};

export const createContextFileTabActions: UIStoreSlice<'openContextFile' | 'openContextFileAtLine'> = (set, get) => ({
  openContextFile: (directory, filePath, options) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    const normalizedFilePath = normalizeContextTargetPath(filePath);
    if (!normalizedDirectory || !normalizedFilePath) {
      return;
    }

    openFileTab(get(), normalizedDirectory, normalizedFilePath, options?.preview === true);
    get().setPendingFileFocusPath(normalizedFilePath);
    get().setPendingFileNavigation(null);
    const state = get();
    if (options?.expanded && !usesResidentEditor(state)) {
      const zone = zoneOfMode(state.contextSurfaceZones, 'file', getDefaultContextZone(state.workspaceLayout));
      const panel = state.contextPanelByDirectory[normalizedDirectory];
      if (panel && (state.workspaceLayout === 'classic' ? state.expandedContextZone !== zone : !getZoneView(panel, zone).expanded)) {
        state.toggleContextPanelExpanded(normalizedDirectory, zone);
      }
    }
  },

  openContextFileAtLine: (directory, filePath, line, column, options) => {
    const normalizedDirectory = normalizeDirectoryPath((directory || '').trim());
    const normalizedFilePath = normalizeContextTargetPath(filePath);
    const normalizedLine = Number.isFinite(line) ? Math.max(1, Math.trunc(line)) : 1;
    const normalizedColumn = Number.isFinite(column) ? Math.max(1, Math.trunc(column as number)) : 1;
    if (!normalizedDirectory || !normalizedFilePath) {
      return;
    }

    openFileTab(get(), normalizedDirectory, normalizedFilePath, options?.preview === true);
    get().setPendingFileFocusPath(null);
    get().setPendingFileNavigation({
      path: normalizedFilePath,
      line: normalizedLine,
      column: normalizedColumn,
    });
  },
});
