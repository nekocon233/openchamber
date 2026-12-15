import type { Metadata, ToolInput } from '@/lib/opencode/model';
import { getPatchText } from '../toolDiffUtils';
import { toolFileDiffs, type RecordedFileChanges } from '@/lib/opencode/tools';
import type { useI18n } from '@/lib/i18n';
import { shellEditTargets, type ShellEdit } from '../shellEdits';
import { getRelativePath } from './toolPaths';

const actionLabel = (action: ShellEdit['action'], t: ReturnType<typeof useI18n>['t']): string => {
    if (action === 'move') return t('chat.toolVis.file.moveAction');
    if (action === 'copy') return t('chat.toolVis.file.copyAction');
    return t(`chat.toolPart.shell.${action}`);
};

export const shellFileSummary = (
    input: ToolInput, metadata: Metadata | undefined, recorded: RecordedFileChanges | null,
    directory: string, t: ReturnType<typeof useI18n>['t'],
) => {
    const edits: ShellEdit[] = recorded ? toolFileDiffs(metadata).map((file) => ({
        path: file.file,
        action: file.type === 'add' || file.status === 'added' ? 'create'
            : file.type === 'delete' || file.status === 'deleted' ? 'delete' : 'edit',
    })) : shellEditTargets(input);
    if (!edits.length && !recorded) return null;
    const files = edits.flatMap(({ path, from, action, recursive, preview, indexed }) => path ? [{
        path: getRelativePath(path, directory),
        rawPath: path,
        from: from ? getRelativePath(from, directory) : undefined,
        action,
        recursive,
        label: actionLabel(action, t),
        preview,
        indexed,
    }] : []);
    const count = files.length + (recorded ? recorded.withoutDiff.length + recorded.unnamed : 0);
    const single = count !== 1 ? undefined
        : recorded?.withoutDiff.length === 1
            ? { path: getRelativePath(recorded.withoutDiff[0], directory), rawPath: recorded.withoutDiff[0], from: undefined, action: undefined, recursive: false, label: '' }
            : edits.length === 1 ? files[0] : undefined;
    const action = single && !edits[0]?.patch ? edits[0]?.action : undefined;
    const tool = !count ? undefined
        : action === 'create' || action === 'write' ? 'write'
        : action === 'edit' ? 'edit'
        : action === 'delete' ? 'delete'
        : action === 'move' ? 'move'
        : action === 'copy' ? 'copy' : 'patch';
    const deleted = action === 'delete';
    const transfer = action === 'move' || action === 'copy';
    const singleSummary = single
        ? transfer && single.from
            ? `${single.from} → ${single.path}`
            : deleted && single.recursive
                ? `${single.path} · ${t('chat.toolVis.file.recursiveDelete')}`
                : single.path
        : undefined;
    const summary = singleSummary
        ?? (count && count === files.length && edits.length === count
            ? files.map((file) => (file.from ? `${file.from} → ${file.path}` : file.path)).join(', ')
            : recorded ? t('chat.toolPart.filesCount', { count }) : undefined);
    return { tool, files, single, deleted, transfer, summary };
};

export const parseDiffStats = (metadata?: Metadata): { added: number; removed: number } | null => {
    const files = toolFileDiffs(metadata);
    if (files.length > 0) {
        let added = 0;
        let removed = 0;
        for (const file of files) {
            if (file.additions === undefined || file.deletions === undefined) return null;
            added += file.additions;
            removed += file.deletions;
        }
        return { added, removed };
    }

    const diffText = getPatchText(metadata?.patch)
        ?? getPatchText(metadata?.diff);
    if (!diffText) return null;

    let added = 0;
    let removed = 0;
    let lineStart = 0;

    for (let index = 0; index <= diffText.length; index += 1) {
        if (index < diffText.length && diffText.charCodeAt(index) !== 10) {
            continue;
        }

        const line = diffText.slice(lineStart, index);
        if (line.startsWith('+') && !line.startsWith('+++')) added++;
        if (line.startsWith('-') && !line.startsWith('---')) removed++;
        lineStart = index + 1;
    }

    if (added === 0 && removed === 0) return null;
    return { added, removed };
};

export const parseWriteLineCount = (input?: Record<string, unknown>): number | null => {
    if (!input?.content || typeof input.content !== 'string') return null;
    let lines = 1;
    for (let index = 0; index < input.content.length; index += 1) {
        if (input.content.charCodeAt(index) === 10) {
            lines += 1;
        }
    }
    return lines;
};

export const buildWritePreviewPatch = (filePath: string | undefined, content: string): string | undefined => {
    const normalizedContent = content.replace(/\r\n/g, '\n');
    if (!normalizedContent.trim()) {
        return undefined;
    }

    const normalizedPath = (() => {
        const candidate = (filePath ?? '').trim();
        if (!candidate) {
            return 'new-file';
        }
        return candidate.startsWith('/') ? candidate.slice(1) : candidate;
    })();

    const lines = normalizedContent.split('\n');
    const hunkSize = lines.length;
    const body = lines.map((line) => `+${line}`).join('\n');

    return [
        '--- /dev/null',
        `+++ b/${normalizedPath}`,
        `@@ -0,0 +1,${hunkSize} @@`,
        body,
    ].join('\n');
};
