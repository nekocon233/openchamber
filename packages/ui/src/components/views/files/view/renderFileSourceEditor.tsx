import { DocumentSymbolsPanel } from '../../DocumentSymbolsPanel';
import { EditorBreadcrumbs } from '../../EditorBreadcrumbs';
import { DetachableEditorMarker } from '@/components/layout/zoneInteractiveContext';
import { cn } from '@/lib/utils';
import { Icon } from '@/components/icon/Icon';
import { FilePositionEditor } from './FilePositionEditor';
import { type useFileComments } from './useFileComments';
import { type useFileKinds } from './useFileKinds';
import { type useFileEditorExtensions, type useFileEditor } from './useFileEditorExtensions';
import { type useFilePreviewRendering } from './useFilePreviewRendering';
import { type useFileDraft, type useFileSaving } from './useFileSaving';
import { type useFileDocument } from './useFileDocument';
import { type useFileMobileKeyboard } from './useFileMobileKeyboard';
import { type useFileNavigationMask } from './useFileNavigation';
import type { useFileTabs } from './useFileTabs';
import { useI18n } from '@/lib/i18n';

export function renderFileSourceEditor({ sourceMenu, recordEditorJump, tabs, draft, fileSaving, editor, fileComments, fileDocument, fileEditorExtensions, fileKinds, filePreviewRendering, mobileKeyboard, navigationMask, isMobile, t, visible }: {
  sourceMenu: ReturnType<typeof import('./useFileCodeNavigation').useFileCodeNavigation>['sourceMenu'];
  recordEditorJump: ReturnType<typeof import('./useFileCodeNavigation').useFileCodeNavigation>['recordEditorJump'];
  tabs: Pick<ReturnType<typeof useFileTabs>, 'selectedFile'>;
  draft: Pick<ReturnType<typeof useFileDraft>, 'draftContent'>;
  fileSaving: Pick<ReturnType<typeof useFileSaving>, 'editDraft'>;
  editor: Pick<ReturnType<typeof useFileEditor>, 'editorViewRef' | 'editorViewReadyNonce' | 'editorWrapperRef' | 'fileEditorKeymap' | 'isSearchOpen' | 'isSymbolsOpen' | 'setEditorViewReadyNonce' | 'setIsSearchOpen' | 'setIsSymbolsOpen'>;
  fileComments: Pick<ReturnType<typeof useFileComments>, 'lineNumbersConfig' | 'lineSelection'>;
  fileDocument: Pick<ReturnType<typeof useFileDocument>, 'filePositionKey'>;
  fileEditorExtensions: Pick<ReturnType<typeof useFileEditorExtensions>, 'applyGitBaseline' | 'editorExtensions'>;
  fileKinds: Pick<ReturnType<typeof useFileKinds>, 'canEdit' | 'displaySelectedPath'>;
  filePreviewRendering: Pick<ReturnType<typeof useFilePreviewRendering>, 'blockWidgets'>;
  mobileKeyboard: Pick<ReturnType<typeof useFileMobileKeyboard>, 'nudgeEditorSelectionAboveKeyboard'>;
  navigationMask: Pick<ReturnType<typeof useFileNavigationMask>, 'shouldMaskEditorForPendingNavigation'>;
  isMobile: boolean;
  t: ReturnType<typeof useI18n>['t'];
  visible: boolean;
}) {
  const { draftContent } = draft;
  const { editDraft } = fileSaving;
  const { editorViewRef, editorViewReadyNonce, editorWrapperRef, fileEditorKeymap, isSearchOpen, isSymbolsOpen, setEditorViewReadyNonce, setIsSearchOpen, setIsSymbolsOpen } = editor;
  const { lineNumbersConfig, lineSelection } = fileComments;
  const { filePositionKey } = fileDocument;
  const { applyGitBaseline, editorExtensions } = fileEditorExtensions;
  const { canEdit } = fileKinds;
  const { blockWidgets } = filePreviewRendering;
  const { nudgeEditorSelectionAboveKeyboard } = mobileKeyboard;
  const { shouldMaskEditorForPendingNavigation } = navigationMask;
  const { selectedFile } = tabs;
  return (
            <div
              className={cn('relative flex h-full flex-col', shouldMaskEditorForPendingNavigation && 'overflow-hidden')}
              ref={editorWrapperRef}
            >
              {!isMobile && selectedFile ? (
                <EditorBreadcrumbs
                  filePath={selectedFile.path}
                  relativePath={fileKinds.displaySelectedPath}
                  viewRef={editorViewRef}
                  viewReadyNonce={editorViewReadyNonce}
                  onSelectSymbol={(symbol) => recordEditorJump({ path: selectedFile.path, line: symbol.line })}
                />
              ) : null}
              <DocumentSymbolsPanel open={isSymbolsOpen} onOpenChange={setIsSymbolsOpen} viewRef={editorViewRef} />
              <div className={cn('min-h-0 flex-1', shouldMaskEditorForPendingNavigation && 'invisible')}>
                <DetachableEditorMarker />
                {sourceMenu(<FilePositionEditor
                  key={filePositionKey}
                  positionKey={filePositionKey}
                  detached={!visible}
                  value={draftContent}
                  onChange={editDraft}
                  readOnly={!canEdit}
                  vimMode={fileEditorKeymap === 'vim'}
                  extensions={editorExtensions}
                  className={cn('h-full', isMobile && 'oc-compact-search')}
                  blockWidgets={blockWidgets}
                  onViewReady={(view) => {
                    editorViewRef.current = view;
                    applyGitBaseline(view);
                    setEditorViewReadyNonce((value) => value + 1);
                    window.requestAnimationFrame(() => {
                      nudgeEditorSelectionAboveKeyboard(view);
                    });
                  }}
                  onViewDestroy={() => {
                    editorViewRef.current = null;
                    setEditorViewReadyNonce((value) => value + 1);
                  }}
                  enableSearch
                  searchOpen={isSearchOpen}
                  onSearchOpenChange={setIsSearchOpen}
                  highlightLines={lineSelection
                    ? {
                      start: Math.min(lineSelection.start, lineSelection.end),
                      end: Math.max(lineSelection.start, lineSelection.end),
                    }
                    : undefined}
                  lineNumbersConfig={lineNumbersConfig}
                />)}
              </div>
              {shouldMaskEditorForPendingNavigation && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background">
                  <div className="flex items-center gap-2 typography-ui text-muted-foreground">
                    <Icon name="loader-4" className="size-4 animate-spin" />
                    {t('filesView.state.openingFileAtChange')}
                  </div>
                </div>
              )}
            </div>
  );
}
