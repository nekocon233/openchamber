import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { ChatExternalLink } from '../ChatExternalLink';
import { Field, QuietAction, WebLinkRow } from '../ToolResultParts';
import { usePanelsAvailable } from '../toolResultContext';
import type { ShellCommandInsight } from '../shellCommands';

const shellInsightUrl = (insight: ShellCommandInsight): string | undefined => {
    if (insight.category === 'forge' || insight.category === 'lark') return insight.url;
    return undefined;
};

export const ShellInsightQuickLink: React.FC<{ insight: ShellCommandInsight }> = ({ insight }) => {
    const { t } = useI18n();
    const url = shellInsightUrl(insight);
    if (!url) return null;
    return (
        <ChatExternalLink
            href={url}
            className="flex-shrink-0 inline-flex h-4 w-4 items-center justify-center rounded opacity-60 transition-opacity hover:bg-interactive-hover hover:opacity-100 focus-visible:opacity-100"
            style={{ color: 'var(--tools-icon)' }}
            title={t('chat.toolVis.forge.openLink')}
            aria-label={t('chat.toolVis.forge.openLink')}
        >
            <Icon name="external-link" className="h-3 w-3" />
        </ChatExternalLink>
    );
};

export const ConciseVerificationFailurePreview: React.FC<{ insight: ShellCommandInsight }> = ({ insight }) => {
    if (insight.category !== 'verification' || insight.failureLines.length === 0) return null;
    return (
        <div
            dir="ltr"
            className="mt-0.5 mb-1 ms-5 rounded-md px-2 py-1 typography-code !text-[length:var(--text-meta)]"
            style={{ backgroundColor: 'var(--status-error-background)', color: 'var(--status-error-text)' }}
            data-concise-verification-failures=""
        >
            {insight.failureLines.map((line, index) => (
                <div key={index} className="truncate">{line}</div>
            ))}
        </div>
    );
};

export const ShellInsightExpandedSummary: React.FC<{
    insight: ShellCommandInsight;
    directory: string;
    isMobile: boolean;
}> = ({ insight, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile);

    switch (insight.category) {
        case 'git':
            return (
                <div className="min-w-0 space-y-1">
                    {insight.commitSha ? <Field label={t('chat.toolVis.git.field.commit')}><code className="typography-code">{insight.commitSha}</code></Field> : null}
                    {insight.remote ? <Field label={t('chat.toolVis.git.field.remote')}>{insight.remote}</Field> : null}
                    {insight.branch ? <Field label={t('chat.toolVis.git.field.branch')}><code className="typography-code">{insight.branch}</code></Field> : null}
                    {insight.path ? <Field label={t('chat.toolVis.git.field.path')}><span dir="ltr">{insight.path}</span></Field> : null}
                    {insight.message ? <Field label={t('chat.toolVis.git.field.message')}><span dir="auto">{insight.message}</span></Field> : null}
                </div>
            );
        case 'forge': {
            const url = insight.url;
            const icon: IconName = insight.action === 'workflowRun' || insight.action === 'runRerun' || insight.action === 'runCancel'
                ? 'rocket'
                : insight.action === 'issueCreate' || insight.action === 'issueEdit' || insight.action === 'issueClose'
                    ? 'record-circle'
                    : 'git-pull-request';
            return (
                <div className="min-w-0 space-y-1">
                    {url ? (
                        <WebLinkRow
                            url={url}
                            icon={icon}
                            primary={[insight.target, insight.title].filter(Boolean).join(' ') || url}
                            secondary={insight.repo}
                        />
                    ) : (
                        <>
                            {insight.target ? <Field label={t('chat.toolVis.remote.field.target')}>{insight.target}</Field> : null}
                            {insight.title ? <Field label={t('chat.toolVis.task.field.subject')}><span dir="auto">{insight.title}</span></Field> : null}
                        </>
                    )}
                </div>
            );
        }
        case 'memory': {
            const openMemory = () => {
                const store = useUIStore.getState();
                store.setProjectContextTab('memory');
                store.openContextPanelTab(directory, { mode: 'notes' });
            };
            const kind = [
                insight.memoryType === 'fact' ? t('chat.toolPart.openchamber.memory.type.fact')
                    : insight.memoryType === 'preference' ? t('chat.toolPart.openchamber.memory.type.preference')
                        : insight.memoryType === 'reference' ? t('chat.toolPart.openchamber.memory.type.reference') : undefined,
                insight.scope === 'global' ? t('chat.toolPart.openchamber.memory.scope.global')
                    : insight.scope === 'project' ? t('chat.toolPart.openchamber.memory.scope.project') : undefined,
                insight.replaced ? t('chat.toolPart.openchamber.memory.replaced') : undefined,
            ].filter(Boolean).join(' · ');
            return (
                <div className="min-w-0 space-y-1.5">
                    {kind ? <div className="typography-meta text-muted-foreground">{kind}</div> : null}
                    {insight.title ? <div dir="auto" className="typography-meta font-medium text-foreground">{insight.title}</div> : null}
                    {insight.body ? <div dir="auto" className="typography-meta max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-foreground">{insight.body}</div> : null}
                    {panels && directory ? (
                        <QuietAction icon="brain" label={t('chat.toolPart.openchamber.open.memory')} onClick={openMemory} />
                    ) : null}
                </div>
            );
        }
        case 'remoteOps':
            return (
                <div className="min-w-0 space-y-1">
                    {insight.host ? <Field label={t('chat.toolVis.remote.field.host')}><code className="typography-code">{insight.host}</code></Field> : null}
                    {!insight.host ? <Field label={t('chat.toolVis.remote.field.target')}><code className="typography-code">{insight.target}</code></Field> : null}
                    {insight.summary ? <Field label={t('chat.toolVis.task.field.command')}><span dir="ltr">{insight.summary}</span></Field> : null}
                </div>
            );
        case 'lark':
            return (
                <div className="min-w-0 space-y-1">
                    {insight.url ? (
                        <WebLinkRow url={insight.url} icon="book-open" primary={insight.target || insight.url} secondary={insight.action} />
                    ) : (
                        <Field label={t('chat.toolVis.task.field.action')}>{[insight.action, insight.target].filter(Boolean).join(' · ')}</Field>
                    )}
                </div>
            );
        case 'verification':
            return insight.failureLines.length > 0 ? (
                <div
                    dir="ltr"
                    className="rounded-md px-2 py-1.5 typography-code !text-[length:var(--text-meta)]"
                    style={{ backgroundColor: 'var(--status-error-background)', color: 'var(--status-error-text)' }}
                >
                    {insight.failureLines.map((line, index) => (
                        <div key={index} className="whitespace-pre-wrap break-words">{line}</div>
                    ))}
                </div>
            ) : null;
    }
};
