import React from 'react';

import { toast } from '@/components/ui';
import { SimpleMarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { Icon } from '@/components/icon/Icon';
import { KnowledgeCard } from './KnowledgeCard';
import { KnowledgeComposer } from './KnowledgeComposer';
import { KnowledgeEntryView } from './KnowledgeEntryView';
import { KnowledgeMenu, KnowledgePinToggle } from './KnowledgeActions';
import { formatKnowledgeDate, splitNoteTitle } from './knowledgeFormat';
import { noteDeleteKey, scheduleKnowledgeDelete, usePendingKnowledgeDeletes } from './pendingKnowledgeDeletes';
import { useI18n } from '@/lib/i18n';
import { PROJECT_NOTE_BODY_MAX_LENGTH, type ProjectNote } from '@/lib/projectContextApi';
import { openSession } from '@/lib/router/openSessionFromRoute';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { WorkspaceViewScope, useWorkspaceChildKey } from '@/hooks/useWorkspaceViewState';
import { useWorkspaceDraft } from '@/hooks/useWorkspaceDraft';
import { DraftRecoveryNotice } from '@/components/ui/draft-recovery-notice';
import { useWorkspaceDraftStore } from '@/stores/useWorkspaceDraftStore';
import { Textarea } from '@/components/ui/textarea';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';

const NOTE_SAVE_DEBOUNCE_MS = 400;

const NoteEditor = lazyWithChunkRecovery(() => import('./NoteEditor').then((module) => ({ default: module.NoteEditor })));

const PREVIEW_FADE_MIN_CHARS = 180;
const PREVIEW_FADE_MIN_LINES = 4;
const PREVIEW_FADE_MASK = 'linear-gradient(to bottom, black 55%, transparent)';
const PREVIEW_FADE_STYLE: React.CSSProperties = { maskImage: PREVIEW_FADE_MASK, WebkitMaskImage: PREVIEW_FADE_MASK };

const NoteMeta: React.FC<{ note: ProjectNote; pinned: boolean; onNavigatedToChat?: () => void }> = ({ note, pinned, onNavigatedToChat }) => {
  const { t } = useI18n();
  const sourceLabel = note.source === 'selection'
    ? t('rightSidebar.contextNotesTodo.notes.source.selection')
    : note.source === 'agent'
      ? t('rightSidebar.contextNotesTodo.notes.source.agent')
      : null;
  const origin = note.origin;

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 typography-micro text-muted-foreground">
      {sourceLabel && origin ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            void openSession(origin.sessionId, {
              messageId: origin.messageId,
              showHiddenMessage: true,
              onArrive: onNavigatedToChat,
            });
          }}
          className="text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('rightSidebar.contextNotesTodo.notes.source.open')}
          data-row-tooltip={t('rightSidebar.contextNotesTodo.notes.source.open')}
        >
          {sourceLabel}
        </button>
      ) : sourceLabel ? (
        <span>{sourceLabel}</span>
      ) : null}
      {sourceLabel ? <span aria-hidden="true">·</span> : null}
      <span>{formatKnowledgeDate(note.updatedAt || note.createdAt)}</span>
      {pinned ? (
        <>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-0.5">
            <Icon name="pushpin-2-fill" className="size-3" />
            {t('rightSidebar.contextNotesTodo.pin.attached')}
          </span>
        </>
      ) : null}
    </span>
  );
};

const NoteCard: React.FC<{
  note: ProjectNote;
  pinned: boolean;
  onOpen: () => void;
  onTogglePinned: () => void;
  onDelete: () => void;
  onNavigatedToChat?: () => void;
}> = ({ note, pinned, onOpen, onTogglePinned, onDelete, onNavigatedToChat }) => {
  const { t } = useI18n();
  const { title, rest } = React.useMemo(() => splitNoteTitle(note.body), [note.body]);
  const fadePreview = rest.length > PREVIEW_FADE_MIN_CHARS || rest.split('\n').length > PREVIEW_FADE_MIN_LINES;
  const menuItems = [{
    id: 'delete',
    label: t('rightSidebar.contextNotesTodo.notes.actions.delete'),
    destructive: true,
    onSelect: onDelete,
  }];

  return (
    <KnowledgeCard
      entryId={note.id}
      onOpen={onOpen}
      label={title || t('rightSidebar.contextNotesTodo.notes.actions.expand')}
      header={(
        <span className="min-w-0 flex-1 truncate typography-ui-label font-medium text-foreground" dir="auto" title={title}>
          {title}
        </span>
      )}
      actions={(
        <>
          <KnowledgePinToggle pinned={pinned} onToggle={onTogglePinned} />
          <KnowledgeMenu items={menuItems} />
        </>
      )}
      menuItems={menuItems}
      footer={<NoteMeta note={note} pinned={pinned} onNavigatedToChat={onNavigatedToChat} />}
    >
      {rest ? (
        <div
          className="max-h-[4.5lh] overflow-hidden typography-meta text-muted-foreground"
          style={fadePreview ? PREVIEW_FADE_STYLE : undefined}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('a')) event.stopPropagation();
          }}
        >
          <SimpleMarkdownRenderer content={rest} className="typography-meta" enableFileReferences={false} />
        </div>
      ) : null}
    </KnowledgeCard>
  );
};

const NoteView: React.FC<{
  note: ProjectNote;
  pinned: boolean;
  onSaveBody: (noteId: string, body: string) => Promise<boolean>;
  onTogglePinned: () => void;
  onDelete: () => void;
  onClose: () => void;
  onNavigatedToChat?: () => void;
}> = ({ note, pinned, onSaveBody, onTogglePinned, onDelete, onClose, onNavigatedToChat }) => {
  const { t } = useI18n();
  // The store trims a saved body. While the stored body is the saved text
  // trimmed, the editor keeps that text as typed; any other body is a change
  // made elsewhere. Set before the acknowledgement that re-renders the view.
  const savedTextRef = React.useRef<string | null>(null);
  const body = savedTextRef.current !== null && savedTextRef.current.trim() === note.body ? savedTextRef.current : note.body;
  const input = useWorkspaceDraft(useWorkspaceChildKey('note', note.id), body);
  const scrollKey = useWorkspaceChildKey('note-scroll', note.id);
  const { value: draft, setValue: setDraft, canSave, acknowledge } = input;
  const lastSavedRef = React.useRef(note.body);
  const debounceRef = React.useRef<number | null>(null);
  const savingRef = React.useRef<string | null>(null);
  const save = React.useCallback((value: string) => {
    if (!canSave || !value.trim() || savingRef.current === value) return;
    savingRef.current = value;
    void onSaveBody(note.id, value).then(ok => {
      if (ok) { lastSavedRef.current = value; savedTextRef.current = value; acknowledge(value); }
    }).finally(() => { if (savingRef.current === value) savingRef.current = null; });
  }, [acknowledge, canSave, note.id, onSaveBody]);

  const cancelDebounce = React.useCallback(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    if (!input.dirty) lastSavedRef.current = body;
  }, [input.dirty, body]);

  React.useEffect(() => {
    if (!input.canSave || draft === lastSavedRef.current) {
      return;
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      if (!draft.trim()) {
        return;
      }
      save(draft);
    }, NOTE_SAVE_DEBOUNCE_MS);

    return cancelDebounce;
  }, [cancelDebounce, draft, input.canSave, save]);

  const flushRef = React.useRef<() => void>(() => {});
  flushRef.current = () => {
    cancelDebounce();
    if (!input.canSave || draft === lastSavedRef.current) {
      return;
    }
    if (!draft.trim()) {
      setDraft(lastSavedRef.current);
      return;
    }
    save(draft);
  };
  React.useEffect(() => () => flushRef.current(), []);

  return (
    <KnowledgeEntryView
      onClose={onClose}
      meta={<NoteMeta note={note} pinned={pinned} onNavigatedToChat={onNavigatedToChat} />}
      actions={(
        <>
          <KnowledgePinToggle alwaysVisible pinned={pinned} onToggle={onTogglePinned} />
          <KnowledgeMenu
            alwaysVisible
            items={[{
              id: 'delete',
              label: t('rightSidebar.contextNotesTodo.notes.actions.delete'),
              destructive: true,
              onSelect: onDelete,
            }]}
          />
        </>
      )}
    >
      <React.Suspense fallback={null}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <DraftRecoveryNotice conflict={input.conflict} onResume={input.resume} onUseLatest={input.useLatest} />
          <div className="min-h-0 flex-1"><NoteEditor
          scrollKey={scrollKey}
          value={draft}
          onChange={setDraft}
          onBlur={() => flushRef.current()}
          ariaLabel={t('rightSidebar.contextNotesTodo.notes.editorLabel')}
          maxLength={PROJECT_NOTE_BODY_MAX_LENGTH}
        /></div>
        </div>
      </React.Suspense>
    </KnowledgeEntryView>
  );
};

export const NotesSection: React.FC<{
  legacyDraftProjectPath: string | null;
  notes: ProjectNote[];
  disabled: boolean;
  pinnedNoteIds: ReadonlySet<string>;
  onTogglePinned: (noteId: string, pinned: boolean) => Promise<boolean>;
  openNoteId: string | null;
  onOpenNote: (noteId: string | null) => void;
  loaded: boolean;
  onNavigatedToChat?: () => void;
}> = ({ legacyDraftProjectPath, notes, disabled, pinnedNoteIds, onTogglePinned, openNoteId, onOpenNote, loaded, onNavigatedToChat }) => {
  const { t } = useI18n();
  const viewOwner = React.useContext(WorkspaceViewScope);
  const runtimeKey = React.useRef(getRuntimeKey()).current;
  const createNote = useProjectContextStore((state) => state.createNote);
  const saveNoteBody = useProjectContextStore((state) => state.saveNoteBody);
  const deleteNote = useProjectContextStore((state) => state.deleteNote);
  const pendingDeletes = usePendingKnowledgeDeletes();
  const orphanKey = useWorkspaceChildKey('note', openNoteId);
  const orphan = useWorkspaceDraftStore(state => orphanKey ? state.drafts[orphanKey] : undefined);

  const visibleNotes = React.useMemo(
    () => notes.filter((note) => !pendingDeletes.has(noteDeleteKey(note.id))),
    [notes, pendingDeletes],
  );

  const openNote = React.useMemo(
    () => (openNoteId ? notes.find((note) => note.id === openNoteId) ?? null : null),
    [notes, openNoteId],
  );

  React.useEffect(() => {
    if (loaded && openNoteId && !openNote && !orphan) onOpenNote(null);
  }, [loaded, onOpenNote, openNote, openNoteId, orphan]);

  const reportFailure = React.useCallback((message: string) => {
    if (runtimeKey !== getRuntimeKey()) return;
    const detail = useProjectContextStore.getState().entry.error;
    toast.error(message, detail ? { description: detail } : undefined);
  }, [runtimeKey]);

  const handleAdd = React.useCallback(async (body: string) => {
    const created = await createNote({ body }, runtimeKey);
    if (!created) {
      reportFailure(t('rightSidebar.contextNotesTodo.toast.createNoteFailed'));
      return false;
    }
    return true;
  }, [createNote, reportFailure, runtimeKey, t]);

  const handleDelete = React.useCallback((noteId: string) => {
    if (openNoteId === noteId) onOpenNote(null);
    scheduleKnowledgeDelete({
      key: noteDeleteKey(noteId),
      message: t('rightSidebar.contextNotesTodo.deleted.note'),
      undoLabel: t('rightSidebar.contextNotesTodo.undo'),
      run: () => deleteNote(noteId),
      onFailure: () => reportFailure(t('rightSidebar.contextNotesTodo.toast.deleteNoteFailed')),
    });
  }, [deleteNote, onOpenNote, openNoteId, reportFailure, t]);

  const handleTogglePinned = React.useCallback(
    async (noteId: string, pinned: boolean) => {
      const ok = await onTogglePinned(noteId, pinned);
      if (!ok) {
        reportFailure(t('rightSidebar.contextNotesTodo.toast.saveNotesFailed'));
      }
    },
    [onTogglePinned, reportFailure, t]
  );

  const handleSaveBody = React.useCallback(
    async (noteId: string, body: string) => {
      return saveNoteBody(noteId, body, runtimeKey).then((ok: boolean) => {
        if (!ok) {
          reportFailure(t('rightSidebar.contextNotesTodo.toast.saveNotesFailed'));
        }
        return ok;
      });
    },
    [reportFailure, runtimeKey, saveNoteBody, t]
  );

  const openView = openNote ? (
    <NoteView
      key={`${viewOwner}:${openNote.id}`}
      note={openNote}
      pinned={pinnedNoteIds.has(openNote.id)}
      onSaveBody={handleSaveBody}
      onTogglePinned={() => void handleTogglePinned(openNote.id, !pinnedNoteIds.has(openNote.id))}
      onDelete={() => handleDelete(openNote.id)}
      onClose={() => onOpenNote(null)}
      onNavigatedToChat={onNavigatedToChat}
    />
  ) : orphan && loaded ? (
    <KnowledgeEntryView meta={t('workspaceRestore.itemMissing')} onClose={() => onOpenNote(null)}>
      <Textarea value={orphan.value} readOnly rows={12} className="h-full" aria-label={t('rightSidebar.contextNotesTodo.notes.editorLabel')} />
    </KnowledgeEntryView>
  ) : null;

  const list = (
    <div className="space-y-2">
      <KnowledgeComposer
        multiline
        placeholder={t('rightSidebar.contextNotesTodo.notes.placeholder')}
        addLabel={t('rightSidebar.contextNotesTodo.notes.addAria')}
        maxLength={PROJECT_NOTE_BODY_MAX_LENGTH}
        legacyDraftProjectPath={legacyDraftProjectPath}
        draftKind="note"
        disabled={disabled}
        onSubmit={handleAdd}
      />

      {visibleNotes.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {visibleNotes.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              pinned={pinnedNoteIds.has(note.id)}
              onOpen={() => onOpenNote(note.id)}
              onTogglePinned={() => void handleTogglePinned(note.id, !pinnedNoteIds.has(note.id))}
              onDelete={() => handleDelete(note.id)}
              onNavigatedToChat={onNavigatedToChat}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );

  return openView ?? list;
};
