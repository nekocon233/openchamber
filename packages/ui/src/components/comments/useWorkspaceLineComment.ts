import React from 'react';
import { toast } from '@/components/ui';
import type { useI18n } from '@/lib/i18n';
import { changeCommentFields, type FileCommentPlace, type UnfinishedComment, type UnfinishedCommentStore } from '@/lib/unfinishedComments';
import type { InlineCommentDraft, InlineCommentDraftTarget, InlineCommentSource } from '@/stores/useInlineCommentDraftStore';
import { readWorkspaceViewState, useWorkspaceViewStateStore, WORKSPACE_VIEW_DEFAULTS, type WorkspaceViewStates } from '@/stores/useWorkspaceViewStateStore';

type LineRange = { start: number; end: number };

type LineComment<Range extends LineRange> = {
  target: InlineCommentDraftTarget | null;
  targetKey: string | null;
  place: FileCommentPlace | undefined;
  drafts: InlineCommentDraft[];
  options: {
    fileLabel: string | null;
    language: string;
    source: InlineCommentSource;
    fromDraftRange: (draft: InlineCommentDraft) => Range;
    toStoreRange: (range: Range) => { startLine: number; endLine: number; side?: 'original' | 'modified' };
    getCodeForRange: (range: Range) => string;
  };
};

export function useWorkspaceLineComment<Range extends LineRange>({
  owner, legacyOwner, store, fieldsKey, originKey, currentSessionId, contentVersion, latestRef, t,
}: {
  owner: string | null;
  legacyOwner: string | null;
  store: UnfinishedCommentStore<Range>;
  fieldsKey: string;
  originKey: string;
  currentSessionId: string | null;
  contentVersion: unknown;
  latestRef: React.RefObject<LineComment<Range>>;
  t: ReturnType<typeof useI18n>['t'];
}) {
  const warned = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const { options, targetKey, target, place, drafts } = latestRef.current;
    if (!owner || !targetKey || !target || !options.fileLabel) return;
    const workspace = useWorkspaceViewStateStore.getState();
    const editOwner = JSON.stringify([owner, 'editing']);
    const restore = (saved: WorkspaceViewStates['comment']) => {
      if (!saved.selection || !options.fileLabel) return;
      const current = store.getState().fields[fieldsKey];
      const draft = drafts.find((item) => item.id === saved.editingDraftId);
      const pending = saved.editingDraftId ? current?.edits[targetKey] : current?.fresh;
      if ((saved.editingDraftId && !draft) || pending?.selection) return;
      const selection = options.fromDraftRange({
        id: saved.editingDraftId ?? 'unfinished', sessionKey: target.sessionKey, source: options.source,
        fileLabel: options.fileLabel, language: options.language, text: saved.text, code: saved.code ?? '',
        ...saved.selection, createdAt: 0,
      });
      const code = options.getCodeForRange(selection);
      const matches = (saved.origin === null || saved.origin === originKey) && (saved.code === null || code === saved.code);
      if (!matches && pending) return;
      const restored = { selection: matches ? selection : null, text: saved.text };
      changeCommentFields(store, fieldsKey, (fields) => draft ? {
        ...fields, place, edits: {
          ...fields.edits,
          [targetKey]: { ...restored, editing: { draftId: draft.id, target, sessionId: currentSessionId, savedText: draft.text } },
        },
      } : { ...fields, place, fresh: restored });
      if (!matches && code && warned.current !== owner) {
        warned.current = owner;
        toast.error(t('workspaceRestore.commentChanged'));
      }
    };
    let original = readWorkspaceViewState(workspace, 'comment', owner);
    if (!original.selection && legacyOwner) {
      const legacy = readWorkspaceViewState(workspace, 'comment', legacyOwner);
      if (legacy.selection && (legacy.origin === null || legacy.origin === originKey)) {
        original = legacy;
        workspace.update('comment', owner, () => legacy);
        workspace.update('comment', legacyOwner, () => WORKSPACE_VIEW_DEFAULTS.comment);
      }
    }
    if (original.editingDraftId) {
      workspace.update('comment', editOwner, (current) => current.selection ? current : original);
      workspace.update('comment', owner, () => WORKSPACE_VIEW_DEFAULTS.comment);
    } else {
      restore(original);
    }
    restore(readWorkspaceViewState(useWorkspaceViewStateStore.getState(), 'comment', editOwner));

    const persist = (key: string, comment: UnfinishedComment<Range> | undefined) => {
      const range = comment?.selection;
      if (!range || !comment) {
        workspace.update('comment', key, () => WORKSPACE_VIEW_DEFAULTS.comment);
        return;
      }
      const live = latestRef.current.options;
      const selection = live.toStoreRange(range);
      const code = comment.anchor?.code ?? live.getCodeForRange(range);
      workspace.update('comment', key, () => ({
        selection, text: comment.text, editingDraftId: comment.editing?.draftId ?? null, code, origin: originKey,
      }));
    };

    return store.subscribe((next, previous) => {
      const fields = next.fields[fieldsKey];
      const before = previous.fields[fieldsKey];
      if (fields === before) return;
      if (fields?.fresh !== before?.fresh) persist(owner, fields?.fresh);
      if (fields?.edits[targetKey] !== before?.edits[targetKey]) persist(editOwner, fields?.edits[targetKey]);
    });
  }, [owner, legacyOwner, store, fieldsKey, originKey, currentSessionId, contentVersion, latestRef, t]);
}
