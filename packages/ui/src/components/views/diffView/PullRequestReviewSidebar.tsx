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
import { useUIStore } from '@/stores/useUIStore';
import { PullRequestDetail } from '../git/PullRequestDetail';

const LOOKUP_FILTER = { ...DEFAULT_REPOSITORY_FILTER, state: 'all' as const };
const SECTION_MIN_HEIGHT = 72;
const COMPACT_MIN_SHARE = 0.4;
const LIVE_FILE_SHARE = '--pr-review-file-share';

function ReviewSection({ id, label, mobile, expanded, onToggle, split, children }: {
    id: string;
    label: string;
    mobile: boolean;
    expanded: boolean;
    onToggle: () => void;
    split: boolean;
    children: React.ReactNode;
}) {
    return (
        <section className={cn('flex min-h-0 flex-col overflow-hidden', !expanded && 'shrink-0', expanded && !mobile && 'flex-1')}>
            <Button type="button" variant="ghost" size={mobile ? 'lg' : 'sm'} className="w-full shrink-0 justify-start rounded-none px-3"
                aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
                <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
            </Button>
            <div id={id} hidden={!expanded} className={cn('min-h-0 flex-col', expanded && 'flex', mobile && !split ? 'h-[min(8rem,16dvh)] flex-auto' : 'flex-1')}>
                <React.Activity mode={expanded ? 'visible' : 'hidden'}>{children}</React.Activity>
            </div>
        </section>
    );
}

type ReviewDrag = {
    element: HTMLElement;
    pointerId: number;
    startY: number;
    startShare: number;
    available: number;
    fileShare: number;
};

function reviewSplitRows(dividerHeight: number, fileShare: number): string {
    const space = `(100% - ${dividerHeight}px)`;
    const minimum = `min(${SECTION_MIN_HEIGHT}px, ${space} * ${COMPACT_MIN_SHARE})`;
    const distributable = `(${space} - 2 * ${minimum})`;
    return `calc(${minimum} + ${distributable} * (1 - var(${LIVE_FILE_SHARE}, ${fileShare / 100}))) ${dividerHeight}px minmax(0, 1fr)`;
}

const clampFileShare = (share: number) => Math.max(0, Math.min(100, share));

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
    const { detailsOpen, filesOpen, fileShare } = useUIStore(state => state.pullRequestReviewLayout);
    const detailsId = React.useId();
    const filesId = React.useId();
    const drag = React.useRef<ReviewDrag | null>(null);
    const split = detailsOpen && filesOpen;
    const dividerHeight = mobile ? 24 : 8;

    const attachDivider = React.useCallback((handle: HTMLDivElement | null) => {
        if (!handle) return;
        return () => {
            const active = drag.current;
            if (!active) return;
            drag.current = null;
            active.element.style.removeProperty(LIVE_FILE_SHARE);
            handle.setAttribute('aria-valuenow', String(Math.round(useUIStore.getState().pullRequestReviewLayout.fileShare)));
        };
    }, []);

    const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
        const element = event.currentTarget.parentElement;
        if (!element || event.button !== 0 || drag.current) return;
        const space = element.clientHeight - dividerHeight;
        const minimum = Math.min(SECTION_MIN_HEIGHT, space * COMPACT_MIN_SHARE);
        const available = space - 2 * minimum;
        if (available <= 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        const startShare = useUIStore.getState().pullRequestReviewLayout.fileShare;
        drag.current = { element, pointerId: event.pointerId, startY: event.clientY, startShare, available, fileShare: startShare };
    };

    const moveResize = (event: React.PointerEvent<HTMLDivElement>) => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        const next = clampFileShare(active.startShare - (event.clientY - active.startY) / active.available * 100);
        if (next === active.fileShare) return;
        active.fileShare = next;
        active.element.style.setProperty(LIVE_FILE_SHARE, String(next / 100));
        event.currentTarget.setAttribute('aria-valuenow', String(Math.round(next)));
    };

    const finishResize = (event: React.PointerEvent<HTMLDivElement>) => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        drag.current = null;
        active.element.style.removeProperty(LIVE_FILE_SHARE);
        useUIStore.getState().setPullRequestReviewFileShare(active.fileShare);
    };

    const resizeWithKeyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (drag.current || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const ui = useUIStore.getState();
        const current = ui.pullRequestReviewLayout.fileShare;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 100
            : clampFileShare(current + (event.key === 'ArrowUp' ? 5 : -5));
        ui.setPullRequestReviewFileShare(next);
    };

    return (
        <div className={cn('min-h-0', split ? 'grid grid-cols-1' : 'flex flex-col',
            mobile ? 'max-h-[52%] shrink-0' : 'flex-1', mobile && split && 'h-[calc(min(16rem,32dvh)_+_4.5rem)]')}
            style={split ? { gridTemplateRows: reviewSplitRows(dividerHeight, fileShare) } : undefined}>
            <ReviewSection id={detailsId} label={t('contextPanel.mode.pr')} mobile={mobile} split={split}
                expanded={detailsOpen} onToggle={() => useUIStore.getState().togglePullRequestReviewSection('detailsOpen')}>
                <ReviewDetails context={context} sourceRepo={sourceRepo} number={number} retryBinding={retryBinding}
                    onSubmitted={onSubmitted} mobile={mobile} comparisonHead={comparisonHead} />
            </ReviewSection>
            {split ? (
                <div ref={attachDivider} role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={t('diffView.fileTree.resizeHeight')}
                    aria-controls={filesId} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fileShare)}
                    onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={finishResize}
                    onPointerCancel={finishResize} onLostPointerCapture={finishResize} onKeyDown={resizeWithKeyboard}
                    className={cn(
                        'relative flex cursor-row-resize touch-none select-none items-center justify-center outline-none',
                        'before:pointer-events-none before:absolute before:inset-x-0 before:h-px before:bg-edge-muted',
                        'after:pointer-events-none after:relative after:h-0.5 after:w-8 after:rounded-full after:bg-muted-foreground',
                        'hover:after:bg-[var(--primary-base)] active:after:bg-[var(--primary-base)] focus-visible:after:bg-[var(--primary-base)]',
                    )} />
            ) : <div className="h-px shrink-0 bg-edge-muted" />}
            <ReviewSection id={filesId} label={t('diffView.section.files')} mobile={mobile} split={split}
                expanded={filesOpen} onToggle={() => useUIStore.getState().togglePullRequestReviewSection('filesOpen')}>{children}</ReviewSection>
        </div>
    );
}
