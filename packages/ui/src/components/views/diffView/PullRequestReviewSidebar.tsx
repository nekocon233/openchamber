import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { DEFAULT_REPOSITORY_FILTER } from '@/components/references/referencePickerItems';
import { useRepositoryReadContext, useRepositoryReferenceDetail, useRepositoryReferenceList } from '@/components/references/referenceSources';
import { SourceBoardLinkFeedback } from '@/components/sourceBoard/SourceBoardLinkFeedback';
import { isSameRepositoryItemLink } from '@/components/sourceBoard/boardLinkTarget';
import { Button } from '@/components/ui/button';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import type { GitHubPullReference, SourceControlReadContext } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { repositoryItemLink } from '@/lib/source-control/repositoryLinks';
import { cn } from '@/lib/utils';
import { PullRequestDetail } from '../git/PullRequestDetail';

const LOOKUP_FILTER = { ...DEFAULT_REPOSITORY_FILTER, state: 'all' as const };

function ReviewSection({ label, mobile, children }: { label: string; mobile: boolean; children: React.ReactNode }) {
    const [expanded, setExpanded] = React.useState(true);
    const id = React.useId();
    return (
        <section className={cn('flex min-h-0 flex-col overflow-hidden', expanded ? (mobile ? 'shrink' : 'flex-1') : 'shrink-0')}>
            <Button type="button" variant="ghost" size={mobile ? 'lg' : 'sm'} className="w-full shrink-0 justify-start rounded-none px-3"
                aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
                <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
            </Button>
            <div id={id} hidden={!expanded} className={cn('min-h-0 flex-col', expanded && 'flex', mobile ? 'h-[min(8rem,16dvh)] flex-auto' : 'flex-1')}>
                <React.Activity mode={expanded ? 'visible' : 'hidden'}>{children}</React.Activity>
            </div>
        </section>
    );
}

function ReviewDetails({ context, sourceRepo, number, retryBinding, onSubmitted, mobile, comparisonHead }: {
    context: SourceControlReadContext;
    sourceRepo: { owner: string; repo: string };
    number: number;
    retryBinding: () => void;
    onSubmitted: () => void;
    mobile: boolean;
    comparisonHead?: string | null;
}) {
    const descriptor = useSourceControlProvider(context.provider);
    const origin = context.instance.includes('://') ? context.instance : `https://${context.instance}`;
    const url = repositoryItemLink({ descriptor, origin, ...sourceRepo }, 'pull', number) ?? '';
    const binding = useRepositoryReadContext(context.directory);
    const authorized = binding !== null && binding !== 'missing' && hasSameSourceControlReadContext(binding, context);
    const lookup = useRepositoryReferenceList({
        directory: context.directory, enabled: authorized && Boolean(url), kind: 'pull', filter: LOOKUP_FILTER, query: url,
    });
    const reference = lookup.items.find((item): item is GitHubPullReference =>
        item.kind === 'pull' && isSameRepositoryItemLink(item.url, url)) ?? null;
    const { detail, refresh } = useRepositoryReferenceDetail(context.directory, reference, true);
    const now = useMinuteTickerNow(true);

    if (reference && authorized) {
        return <PullRequestDetail reference={reference} context={context} githubDetail={detail}
            now={now} onChanged={lookup.retry} onSubmitted={onSubmitted} refreshDetail={refresh}
            pullLinks={null} scrollEntirePreview={mobile} comparisonHead={comparisonHead} />;
    }
    const state = binding === null ? 'loading'
        : !authorized ? 'disconnected'
        : lookup.error ? 'error'
        : lookup.unavailable === 'disconnected' ? 'disconnected'
        : lookup.unavailable === 'no-repo' ? 'noRepository'
        : lookup.status === 'ready' && !lookup.refreshing ? 'notFound' : 'loading';
    return <SourceBoardLinkFeedback url={url} state={state} error={lookup.error}
        onRetry={() => void (authorized ? lookup.retry() : retryBinding())} />;
}

export function PullRequestReviewSidebar({ context, sourceRepo, number, retryBinding, onSubmitted, mobile = false, comparisonHead, children }: {
    context: SourceControlReadContext;
    sourceRepo: { owner: string; repo: string };
    number: number;
    retryBinding: () => void;
    onSubmitted: () => void;
    mobile?: boolean;
    comparisonHead?: string | null;
    children: React.ReactNode;
}) {
    const { t } = useI18n();
    return (
        <div className={cn('flex min-h-0 flex-col divide-y divide-edge-muted', mobile ? 'max-h-[52%] shrink-0' : 'flex-1')}>
            <ReviewSection label={t('contextPanel.mode.pr')} mobile={mobile}>
                <ReviewDetails context={context} sourceRepo={sourceRepo} number={number} retryBinding={retryBinding}
                    onSubmitted={onSubmitted} mobile={mobile} comparisonHead={comparisonHead} />
            </ReviewSection>
            <ReviewSection label={t('diffView.section.files')} mobile={mobile}>{children}</ReviewSection>
        </div>
    );
}
