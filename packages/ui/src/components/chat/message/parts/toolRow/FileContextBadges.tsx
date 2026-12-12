import React from 'react';
import { cn } from '@/lib/utils';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { analyzeFileLocation, type CriticalFileKind, type FileLocationBadge } from './fileLocationMeta';

const CRITICAL_KIND_KEYS = {
    workflow: 'chat.toolVis.file.kind.workflow',
    env: 'chat.toolVis.file.kind.env',
    deps: 'chat.toolVis.file.kind.deps',
    schema: 'chat.toolVis.file.kind.schema',
    rules: 'chat.toolVis.file.kind.rules',
} satisfies Record<CriticalFileKind, I18nKey>;

const formatLocationBadge = (
    location: FileLocationBadge,
    t: ReturnType<typeof useI18n>['t'],
): string => {
    switch (location.kind) {
        case 'worktree':
            return t('chat.toolVis.file.location.worktree', { name: location.label });
        case 'repo':
            return location.label;
        case 'memory':
            return t('chat.toolVis.file.location.memory');
        case 'config':
            return t('chat.toolVis.file.location.config');
    }
};

export const FileContextBadges: React.FC<{ rawPath: string | undefined; currentDirectory: string }> = ({ rawPath, currentDirectory }) => {
    const { t } = useI18n();
    const meta = React.useMemo(
        () => (rawPath ? analyzeFileLocation(rawPath, currentDirectory) : null),
        [currentDirectory, rawPath],
    );
    if (!meta || (!meta.location && !meta.criticalKind)) return null;
    const showLocation = Boolean(meta.location && !(meta.location.kind === 'config' && meta.criticalKind === 'env'));
    return (
        <span className="inline-flex shrink-0 items-center gap-1" data-file-context-badges="">
            {showLocation && meta.location ? (
                <span className="oc-tile-inset rounded px-1.5 py-0.5 typography-micro text-muted-foreground">
                    {formatLocationBadge(meta.location, t)}
                </span>
            ) : null}
            {meta.criticalKind ? (
                <span
                    className={cn(
                        'rounded px-1.5 py-0.5 typography-micro',
                        meta.warning ? '' : 'oc-tile-inset text-muted-foreground',
                    )}
                    style={meta.warning ? { backgroundColor: 'var(--status-warning-background)', color: 'var(--status-warning-text)' } : undefined}
                >
                    {t(CRITICAL_KIND_KEYS[meta.criticalKind])}
                </span>
            ) : null}
        </span>
    );
};
