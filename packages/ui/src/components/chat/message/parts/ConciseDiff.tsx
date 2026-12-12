import React from 'react';

import { useI18n } from '@/lib/i18n';
import { parseConciseDiffRows, shellInputRows, type ConciseDiffRow } from './conciseDiffRows';
import type { ShellInputChange } from './shellInputPreview';
import { renderShellFileLabel } from './toolRow/toolPathRendering';

// Rows shown before the rest folds away: enough for a typical edit.
const FOLDED_ROW_LIMIT = 16;

const ROW_BACKGROUND = {
    added: 'var(--tools-edit-added-bg)',
    removed: 'var(--tools-edit-removed-bg)',
    context: undefined,
} satisfies Record<'added' | 'removed' | 'context', string | undefined>;

const SIGN = { added: '+', removed: '-', context: ' ' } satisfies Record<'added' | 'removed' | 'context', string>;

const SIGN_COLOR = {
    added: 'var(--status-success)',
    removed: 'var(--status-error)',
    context: 'var(--tools-edit-line-number)',
} satisfies Record<'added' | 'removed' | 'context', string>;

export type ConciseDiffFile = { id: string; title: string; operation?: string } & (
    { patch: string } | { commandPreview: ShellInputChange[] }
);

const DiffRow: React.FC<{ row: ConciseDiffRow; showLineNumbers: boolean }> = ({ row, showLineNumbers }) => {
    if (row.kind === 'gap') {
        return <div aria-hidden="true" className="px-2 leading-5" style={{ color: 'var(--tools-edit-line-number)' }}>⋯</div>;
    }
    // A diff reads left to right in every locale, so the row carries `dir="ltr"`
    // and its logical sides resolve as physical inside it.
    return (
        <div dir="ltr" className="flex min-w-0 leading-5" style={{ backgroundColor: ROW_BACKGROUND[row.kind] }}>
            {showLineNumbers ? <span className="w-10 shrink-0 select-none pe-2 text-end tabular-nums" style={{ color: 'var(--tools-edit-line-number)' }}>
                {row.line}
            </span> : null}
            <span className="w-3 shrink-0 select-none" style={{ color: SIGN_COLOR[row.kind] }}>{SIGN[row.kind]}</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pe-2">{row.text}</span>
        </div>
    );
};

/**
 * What a file change did, under its call in the concise transcript: the
 * changed lines on green and red, folded after a screenful. A file is named
 * when there are several, or when the row above names none (a command).
 */
export const ConciseDiff: React.FC<{ files: ConciseDiffFile[]; alwaysNameFiles?: boolean; showLineNumbers?: boolean }> = ({ files, alwaysNameFiles = false, showLineNumbers = true }) => {
    const { t } = useI18n();
    const [unfolded, setUnfolded] = React.useState(false);
    const fromCommand = files.some((file) => 'commandPreview' in file);
    const parsed = React.useMemo(
        () => files.map((file) => ({
            ...file,
            rows: 'commandPreview' in file ? shellInputRows(file.commandPreview) : parseConciseDiffRows(file.patch, !showLineNumbers),
        })).filter((file) => file.rows.length > 0 || file.operation),
        [files, showLineNumbers],
    );
    const totalRows = parsed.reduce((sum, file) => sum + file.rows.length, 0);
    if (!parsed.length) return null;

    let remaining = unfolded ? totalRows : FOLDED_ROW_LIMIT;
    const shown = parsed.flatMap((file) => {
        const rows = file.rows.slice(0, Math.max(0, remaining));
        remaining -= rows.length;
        return rows.length || !file.rows.length ? [{ ...file, rows }] : [];
    });
    const hiddenRows = totalRows - shown.reduce((sum, file) => sum + file.rows.length, 0);
    const namesFiles = alwaysNameFiles || parsed.length > 1;

    return (
        <div
            className="mt-0.5 mb-1 ms-5 overflow-hidden rounded-md typography-code !text-[length:var(--text-meta)]"
            style={{ backgroundColor: 'var(--syntax-background)', color: 'var(--syntax-foreground)' }}
        >
            {fromCommand || !showLineNumbers ? (
                <div className="px-2 py-1 typography-meta text-muted-foreground">
                    {t(fromCommand ? 'chat.toolPart.shell.preview' : 'chat.toolPart.replacementPreview')}
                </div>
            ) : null}
            {shown.map((file) => (
                <div key={file.id}>
                    {namesFiles ? (
                        <div className="px-2 pt-1 typography-meta" style={{ color: 'var(--tools-description)' }}>
                            {file.operation ? renderShellFileLabel(file.operation, file.title) : (
                                <div dir="rtl" className="truncate" style={{ unicodeBidi: 'isolate' }} title={file.title}>
                                    <bdi dir="ltr">{file.title}</bdi>
                                </div>
                            )}
                        </div>
                    ) : null}
                    {file.rows.map((row, index) => <DiffRow key={index} row={row} showLineNumbers={showLineNumbers && !fromCommand} />)}
                </div>
            ))}
            {hiddenRows > 0 || unfolded ? (
                <button
                    type="button"
                    className="w-full px-2 py-0.5 text-start typography-meta hover:bg-interactive-hover"
                    style={{ color: 'var(--tools-description)' }}
                    onClick={(event) => {
                        event.stopPropagation();
                        setUnfolded((value) => !value);
                    }}
                >
                    {hiddenRows > 0
                        ? (hiddenRows === 1 ? t('chat.toolPart.concise.moreLinesOne') : t('chat.toolPart.concise.moreLinesMany', { count: hiddenRows }))
                        : t('chat.toolPart.concise.fewerLines')}
                </button>
            ) : null}
        </div>
    );
};
