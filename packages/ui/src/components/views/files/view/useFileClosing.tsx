import React from 'react';
import { type FileNode, type FileOpenRequest, type FilesViewProps } from './fileViewTypes';
import { registerCloseTabTarget } from '@/lib/closeTabTarget';
import { closeFilesKeepingDrafts, discardFileDrafts, readFileDraft, settlePendingDraftClose, useFileDraftsStore } from '@/lib/fileDrafts';
import { type useFileSaving, type useFileDraft } from './useFileSaving';
import { type useFileOpening } from './useFileOpening';
import { type useFileCanvasState } from './useFileCanvas';
import { type useFileDocument } from './useFileDocument';
import { type useFileLayout } from './useFileLayout';
import { type useFileScope } from './useFileScope';
import { type useFileTabs } from './useFileTabs';

export function useFileCloseState() {
  const [confirmDiscardOpen, setConfirmDiscardOpen] = React.useState(false);
  const pendingSelectFileRef = React.useRef<FileNode | null>(null);
  const pendingClosePathRef = React.useRef<string | null>(null);
  const skipDirtyOnceRef = React.useRef(false);

  return { confirmDiscardOpen, setConfirmDiscardOpen, pendingSelectFileRef, pendingClosePathRef, skipDirtyOnceRef };
}

export function useFileClosing({ canvasState, closeState, draft, fileDocument, fileOpening, fileSaving, layout, scope, tabs, isMobile, onCloseFile, visible, editorRef }: {
  canvasState: Pick<ReturnType<typeof useFileCanvasState>, 'canvasDirty' | 'setCanvasDirty' | 'setCanvasRemountNonce'>;
  closeState: Pick<ReturnType<typeof useFileCloseState>, 'pendingClosePathRef' | 'pendingSelectFileRef' | 'setConfirmDiscardOpen' | 'skipDirtyOnceRef'>;
  draft: Pick<ReturnType<typeof useFileDraft>, 'setDraftContent'>;
  fileDocument: Pick<ReturnType<typeof useFileDocument>, 'fileContent' | 'setDesktopImageSrc' | 'setFileContent' | 'setFileError' | 'setLoadedFilePath'>;
  fileOpening: Pick<ReturnType<typeof useFileOpening>, 'getNextOpenFile' | 'handleSelectFile'>;
  fileSaving: Pick<ReturnType<typeof useFileSaving>, 'saveDraft' | 'saveKeptDraft'>;
  layout: Pick<ReturnType<typeof useFileLayout>, 'setShowMobilePageContent'>;
  scope: Pick<ReturnType<typeof useFileScope>, 'root'>;
  tabs: Pick<ReturnType<typeof useFileTabs>, 'openFiles' | 'removeOpenPath' | 'selectedFile' | 'setSelectedPath'>;
  isMobile: boolean;
  onCloseFile: FilesViewProps['onCloseFile'];
  editorRef?: FilesViewProps['editorRef'];
  visible: boolean;
}) {
  const { canvasDirty, setCanvasDirty, setCanvasRemountNonce } = canvasState;
  const { pendingClosePathRef, pendingSelectFileRef, setConfirmDiscardOpen, skipDirtyOnceRef } = closeState;
  const { setDraftContent } = draft;
  const { fileContent, setDesktopImageSrc, setFileContent, setFileError, setLoadedFilePath } = fileDocument;
  const { getNextOpenFile, handleSelectFile } = fileOpening;
  const { saveDraft, saveKeptDraft } = fileSaving;
  const { setShowMobilePageContent } = layout;
  const { root } = scope;
  const { openFiles, removeOpenPath, selectedFile, setSelectedPath } = tabs;
  const [pendingOpen, setPendingOpen] = React.useState<(FileOpenRequest & { sourcePath: string; root: string }) | null>(null);
  const cancelPendingOpen = React.useCallback(() => {
    setPendingOpen(null);
    setConfirmDiscardOpen(false);
  }, [setConfirmDiscardOpen]);

  if (pendingOpen && (pendingOpen.root !== root || pendingOpen.sourcePath !== selectedFile?.path)) {
    cancelPendingOpen();
  }

  const pendingClosePathsRef = React.useRef<readonly string[] | null>(null);
  const closeOpenFile = React.useCallback((path: string, nextFile: FileNode | null) => {
    if (onCloseFile) {
      const paths = pendingClosePathsRef.current ?? [path];
      pendingClosePathsRef.current = null;
      const closeAll = () => {
        for (const closedPath of paths) onCloseFile(closedPath);
      };
      if (paths.length > 1) closeFilesKeepingDrafts(paths, closeAll);
      else closeAll();
      return;
    }

    if (root) {
      removeOpenPath(root, path);
    }

    if (selectedFile?.path !== path) {
      return;
    }

    if (nextFile) {
      void handleSelectFile(nextFile);
      return;
    }

    if (root) {
      setSelectedPath(root, null);
    }
    setFileContent('');
    setFileError(null);
    setDesktopImageSrc('');
    setLoadedFilePath(null);
    if (isMobile) {
      setShowMobilePageContent(false);
    }
  }, [handleSelectFile, isMobile, onCloseFile, removeOpenPath, root, selectedFile?.path, setSelectedPath]);

  const discardAndContinue = React.useCallback(() => {
    if (pendingOpen && !pendingOpen.isCurrent()) {
      cancelPendingOpen();
      return;
    }
    const nextFile = pendingSelectFileRef.current;
    const closePath = pendingClosePathRef.current;

    pendingSelectFileRef.current = null;
    pendingClosePathRef.current = null;

    setConfirmDiscardOpen(false);

    setCanvasDirty(false);
    setCanvasRemountNonce((nonce) => nonce + 1);
    setDraftContent(fileContent);
    const discardedPath = closePath ?? selectedFile?.path;
    if (discardedPath) discardFileDrafts([discardedPath]);

    if (pendingOpen) {
      setPendingOpen(null);
      pendingOpen.open();
      return;
    }
    skipDirtyOnceRef.current = true;

    if (closePath) {
      closeOpenFile(closePath, nextFile);
      return;
    }

    if (nextFile) {
      void handleSelectFile(nextFile);
      return;
    }

  }, [cancelPendingOpen, closeOpenFile, fileContent, handleSelectFile, pendingOpen, selectedFile?.path]);

  const saveAndContinue = React.useCallback(async () => {
    if (pendingOpen && !pendingOpen.isCurrent()) {
      cancelPendingOpen();
      return;
    }
    const nextFile = pendingSelectFileRef.current;
    const closePath = pendingClosePathRef.current;

    const saved = await saveDraft();
    if (!saved) {
      skipDirtyOnceRef.current = false;
      return;
    }

    pendingSelectFileRef.current = null;
    pendingClosePathRef.current = null;

    setConfirmDiscardOpen(false);

    if (pendingOpen) {
      setPendingOpen(null);
      if (pendingOpen.isCurrent()) pendingOpen.open();
      return;
    }
    skipDirtyOnceRef.current = true;

    if (closePath) {
      closeOpenFile(closePath, nextFile);
      return;
    }

    if (nextFile) {
      await handleSelectFile(nextFile);
      return;
    }

  }, [cancelPendingOpen, closeOpenFile, handleSelectFile, pendingOpen, saveDraft]);

  const handleCloseFile = React.useCallback((path: string) => {
    const isActive = selectedFile?.path === path;
    const nextFile = getNextOpenFile(path, openFiles);

    if (isActive && canvasDirty) {
      setConfirmDiscardOpen(true);
      pendingSelectFileRef.current = nextFile;
      pendingClosePathRef.current = path;
      return;
    }

    closeFilesKeepingDrafts([path], () => closeOpenFile(path, nextFile));
  }, [canvasDirty, closeOpenFile, getNextOpenFile, openFiles, selectedFile?.path]);

  const askedDraftClose = useFileDraftsStore((state) => state.pendingClose);
  const [savingDrafts, setSavingDrafts] = React.useState(false);
  const discardDraftsAndClose = React.useCallback(() => {
    const pending = useFileDraftsStore.getState().pendingClose;
    if (!pending) return;
    settlePendingDraftClose();
    discardFileDrafts(pending.paths);
    pending.close();
  }, []);
  const saveDraftsAndClose = React.useCallback(async () => {
    const pending = useFileDraftsStore.getState().pendingClose;
    if (!pending) return;
    setSavingDrafts(true);
    const saved = await Promise.all(pending.paths.map(saveKeptDraft)).finally(() => setSavingDrafts(false));
    if (!saved.every(Boolean) || pending.paths.some(readFileDraft) || useFileDraftsStore.getState().pendingClose !== pending) return;
    settlePendingDraftClose();
    pending.close();
  }, [saveKeptDraft]);

  React.useImperativeHandle(editorRef, () => ({
    requestCloseFiles: (paths) => {
      pendingClosePathsRef.current = null;
      if (selectedFile && paths.includes(selectedFile.path) && canvasDirty) {
        pendingClosePathsRef.current = paths;
        handleCloseFile(selectedFile.path);
        return;
      }
      if (onCloseFile) {
        closeFilesKeepingDrafts(paths, () => {
          for (const path of paths) onCloseFile(path);
        });
        return;
      }
      closeFilesKeepingDrafts(paths, () => {
        for (const path of paths) closeOpenFile(path, getNextOpenFile(path, openFiles));
      });
    },
    requestOpenFile: (request) => {
      if (!request.isCurrent()) return;
      if (!selectedFile || request.path === selectedFile.path || !canvasDirty) {
        request.open();
        return;
      }
      pendingClosePathsRef.current = null;
      pendingClosePathRef.current = null;
      pendingSelectFileRef.current = null;
      setPendingOpen({ ...request, sourcePath: selectedFile.path, root });
      setConfirmDiscardOpen(true);
    },
  }), [canvasDirty, closeOpenFile, getNextOpenFile, handleCloseFile, onCloseFile, openFiles, root, selectedFile, setConfirmDiscardOpen]);

  const handleCloseFileRef = React.useRef(handleCloseFile);
  React.useEffect(() => {
    handleCloseFileRef.current = handleCloseFile;
  }, [handleCloseFile]);
  const closeTargetPath = selectedFile?.path ?? null;
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (!visible || !closeTargetPath) return;
    return registerCloseTabTarget(() => handleCloseFileRef.current(closeTargetPath), rootRef);
  }, [closeTargetPath, visible]);
  return {
  discardAndContinue, saveAndContinue, handleCloseFile, rootRef,
  cancelOpen: pendingOpen ? cancelPendingOpen : null,
  askedDraftClose, savingDrafts, discardDraftsAndClose, saveDraftsAndClose,
  };
}
