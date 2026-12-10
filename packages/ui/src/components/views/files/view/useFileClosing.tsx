import React from 'react';
import { type FileNode, type FileOpenRequest, type FilesViewOptions } from './fileViewTypes';
import { registerCloseTabTarget } from '@/lib/closeTabTarget';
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
  canvasState: Pick<ReturnType<typeof useFileCanvasState>, 'setCanvasDirty' | 'setCanvasRemountNonce'>;
  closeState: Pick<ReturnType<typeof useFileCloseState>, 'pendingClosePathRef' | 'pendingSelectFileRef' | 'setConfirmDiscardOpen' | 'skipDirtyOnceRef'>;
  draft: Pick<ReturnType<typeof useFileDraft>, 'setDraftContent'>;
  fileDocument: Pick<ReturnType<typeof useFileDocument>, 'fileContent' | 'setDesktopImageSrc' | 'setFileContent' | 'setFileError' | 'setLoadedFilePath'>;
  fileOpening: Pick<ReturnType<typeof useFileOpening>, 'getNextOpenFile' | 'handleSelectFile'>;
  fileSaving: Pick<ReturnType<typeof useFileSaving>, 'isDirty' | 'saveDraft'>;
  layout: Pick<ReturnType<typeof useFileLayout>, 'setShowMobilePageContent'>;
  scope: Pick<ReturnType<typeof useFileScope>, 'root'>;
  tabs: Pick<ReturnType<typeof useFileTabs>, 'openFiles' | 'removeOpenPath' | 'selectedFile' | 'setSelectedPath'>;
  isMobile: boolean;
  onCloseFile: FilesViewOptions['onCloseFile'];
  editorRef?: FilesViewOptions['editorRef'];
  visible: boolean;
}) {
  const { setCanvasDirty, setCanvasRemountNonce } = canvasState;
  const { pendingClosePathRef, pendingSelectFileRef, setConfirmDiscardOpen, skipDirtyOnceRef } = closeState;
  const { setDraftContent } = draft;
  const { fileContent, setDesktopImageSrc, setFileContent, setFileError, setLoadedFilePath } = fileDocument;
  const { getNextOpenFile, handleSelectFile } = fileOpening;
  const { isDirty, saveDraft } = fileSaving;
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
      for (const closedPath of paths) onCloseFile(closedPath);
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

  }, [cancelPendingOpen, closeOpenFile, fileContent, handleSelectFile, pendingOpen]);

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

    if (isActive && isDirty) {
      setConfirmDiscardOpen(true);
      pendingSelectFileRef.current = nextFile;
      pendingClosePathRef.current = path;
      return;
    }

    closeOpenFile(path, nextFile);
  }, [closeOpenFile, getNextOpenFile, isDirty, openFiles, selectedFile?.path]);

  React.useImperativeHandle(editorRef, () => ({
    requestCloseFiles: (paths) => {
      pendingClosePathsRef.current = null;
      if (selectedFile && paths.includes(selectedFile.path) && isDirty) {
        pendingClosePathsRef.current = paths;
        handleCloseFile(selectedFile.path);
        return;
      }
      for (const path of paths) handleCloseFile(path);
    },
    requestOpenFile: (request) => {
      if (!request.isCurrent()) return;
      if (!selectedFile || request.path === selectedFile.path || !isDirty) {
        request.open();
        return;
      }
      pendingClosePathsRef.current = null;
      pendingClosePathRef.current = null;
      pendingSelectFileRef.current = null;
      setPendingOpen({ ...request, sourcePath: selectedFile.path, root });
      setConfirmDiscardOpen(true);
    },
  }), [handleCloseFile, isDirty, root, selectedFile, setConfirmDiscardOpen]);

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
  };
}
