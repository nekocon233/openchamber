
export type FileNode = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  extension?: string;
  relativePath?: string;
};

export type SelectedLineRange = {
  start: number;
  end: number;
};

export interface FileEditorHandle {
  requestCloseFiles: (paths: readonly string[]) => void;
  requestOpenFile: (request: FileOpenRequest) => void;
}

export type FileOpenRequest = { path: string; open: () => void; isCurrent: () => boolean };

export interface FilesViewProps {
  mode?: 'full' | 'editor-only';
  editorRef?: React.Ref<FileEditorHandle>;
  visible?: boolean;
  /** The folder this view belongs to. Without it the view follows the chat on screen. */
  place?: { panelDirectory: string; contentDirectory: string };
  /** The view waits hidden for its chat to come back: it takes no keys and writes nothing by itself. */
  parked?: boolean;
  slotId?: number;
  onLiveEditorChange?: (slotId: number, live: boolean) => void;
  onCloseFile?: (path: string) => void;
  onFileDeleted?: () => void;
}

export type TextViewMode = 'view' | 'edit';
export type PreviewViewMode = 'preview' | 'edit';
