import { Popover } from '@base-ui/react/popover';
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button, ButtonFeedback } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { dropdownMenuPopupClass } from '@/components/ui/dropdown-menu.styles';
import { GlassRedrawGuard } from '@/components/ui/glass-redraw-guard';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { ProseTextarea } from '@/components/ui/prose-field';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useWorkspaceDraft } from '@/hooks/useWorkspaceDraft';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { reviewLabelsOf } from '@/lib/source-control/reviewLabels';
import type { ChangeRequestVoteLabel, ReviewVerdict, SourceControlProvider } from '@/lib/source-control/types';
import { cn } from '@/lib/utils';
import { SourceBoardVotes } from '@/components/sourceBoard/SourceBoardVotes';

import { reviewDraftCount, type ChangeRequestReview } from './useChangeRequestReview';

export const ReviewSubmitForm: React.FC<{
    review: ChangeRequestReview;
    provider: SourceControlProvider;
    voteLabels?: ChangeRequestVoteLabel[];
    onVerdictDispatched?: () => void;
    onDone: () => void;
}> = ({ review, provider, voteLabels, onVerdictDispatched, onDone }) => {
    const { t } = useI18n();
    const { isMobile } = useDeviceInfo();
    const buttonClass = isMobile ? 'min-w-0 px-1.5' : undefined;
    const descriptor = useSourceControlProvider(provider);
    const confirmation = useConfirmDialog();
    const summary = useWorkspaceDraft(onVerdictDispatched ? review.summaryDraftKey : null);
    const { value: text, setValue: setText } = summary;
    const [busy, setBusy] = React.useState<ReviewVerdict | 'votes' | 'discard' | null>(null);
    const [votes, setVotes] = React.useState<Record<string, number>>({});
    const count = reviewDraftCount(review);
    const draft = review.state?.draft ?? null;
    const olderDraft = Boolean(draft && draft.headSha !== undefined && review.state?.headSha && draft.headSha !== review.state.headSha);
    const body = text.trim() ? text : undefined;
    const labels = reviewLabelsOf(descriptor, { voteLabels });
    const canJudge = !review.state?.viewerIsAuthor || descriptor.features.authorCanReview;
    const blocked = busy !== null || review.submissionPending;
    const canSubmit = descriptor.features.reviews;

    const send = async (kind: ReviewVerdict | 'votes') => {
        if (blocked || !canSubmit) return;
        setBusy(kind);
        const dispatch = kind === 'approve' || kind === 'request-changes' ? onVerdictDispatched : undefined;
        const submission = kind === 'votes' ? { votes, publishDrafts: true, body } : { verdict: kind, body };
        const sent = await review.submit(submission, dispatch);
        setBusy(null);
        if (sent) {
            summary.acknowledge(text);
            onDone();
        }
    };
    const discard = async () => {
        if (blocked || !review.canWrite) return;
        const confirmed = await confirmation.confirm({
            title: t('review.discard.title'),
            message: t(count === 1 ? 'review.discard.message.one' : 'review.discard.message.other', { count }),
            action: t('review.discard.action'),
            destructive: true,
        });
        if (!confirmed) return;
        setBusy('discard');
        const discarded = await review.discard();
        setBusy(null);
        if (discarded) {
            summary.acknowledge(text);
            onDone();
        }
    };
    const sendLabel = count > 1 ? t('review.submit.send.other', { count }) : t('review.submit.send.one');
    const feedback = (kind: ReviewVerdict | 'votes' | 'discard') => (busy === kind ? 'pending' as const : null);

    return (
        <div className="flex flex-col gap-2">
            {canSubmit ? (
                <ProseTextarea
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    placeholder={t('review.submit.placeholder')}
                    aria-label={t('review.submit.placeholder')}
                    disabled={blocked}
                    rows={3}
                    autoFocus
                />
            ) : null}
            {canSubmit && labels.model === 'votes' && canJudge ? (
                <SourceBoardVotes labels={labels.labels} votes={votes} onChange={setVotes} disabled={blocked} />
            ) : null}
            {count > 0 ? (
                <div className="flex items-center gap-2">
                    {canSubmit ? <p className="min-w-0 flex-1 typography-meta text-muted-foreground">{t(count === 1 ? 'review.submit.hint.one' : 'review.submit.hint.other')}</p> : <span className="min-w-0 flex-1" />}
                    {isMobile && review.canWrite ? (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="inline-flex shrink-0">
                                    <Button size="icon" variant="destructive" className="size-8 shrink-0" disabled={blocked} aria-busy={busy === 'discard'} aria-label={t('review.discard.button')} onClick={() => void discard()}>
                                        {busy === 'discard' ? <Spinner className="size-4" /> : <Icon name="delete-bin" className="size-4" />}
                                    </Button>
                                </span>
                            </TooltipTrigger>
                            <TooltipContent sideOffset={6}>{t('review.discard.button')}</TooltipContent>
                        </Tooltip>
                    ) : null}
                </div>
            ) : null}
            {olderDraft && canSubmit && labels.model === 'verdict' && canJudge ? (
                <p className="rounded-md bg-[var(--status-warning-background)] px-2.5 py-1.5 typography-meta text-[var(--status-warning-text)]">{t('pendingReview.older')}</p>
            ) : null}
            {review.readFailed ? <p className="flex items-start gap-1.5 typography-meta text-foreground"><Icon name="alert" className="mt-0.5 size-3.5 shrink-0 text-[var(--status-warning)]" /><span className="min-w-0">{t('review.submit.readFailed')}</span></p> : null}
            {review.state?.truncated ? <p className="typography-meta text-muted-foreground">{t('review.submit.truncated')}</p> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {count > 0 && !isMobile && review.canWrite ? (
                    <Button size="sm" variant="ghost" className="me-auto text-muted-foreground" disabled={blocked} onClick={() => void discard()}>
                        <ButtonFeedback state={feedback('discard')}>{t('review.discard.button')}</ButtonFeedback>
                    </Button>
                ) : null}
                {labels.model === 'verdict' && canJudge && canSubmit ? (
                    <>
                        <Button size="sm" variant="outline" className={buttonClass} disabled={blocked} onClick={() => void send('request-changes')}>
                            <ButtonFeedback state={feedback('request-changes')}>{t('sourceBoard.reply.requestChanges')}</ButtonFeedback>
                        </Button>
                        <Button size="sm" variant="outline" className={buttonClass} disabled={blocked || olderDraft} onClick={() => void send('approve')}>
                            <ButtonFeedback state={feedback('approve')}>{t('sourceBoard.reply.approve')}</ButtonFeedback>
                        </Button>
                    </>
                ) : null}
                {canSubmit && labels.model === 'votes' ? (
                    <Button size="sm" disabled={blocked || (Object.keys(votes).length === 0 && !body && count === 0)} onClick={() => void send('votes')}>
                        <ButtonFeedback state={feedback('votes')}>{sendLabel}</ButtonFeedback>
                    </Button>
                ) : canSubmit ? (
                    <Button size="sm" className={buttonClass} disabled={blocked || (!body && count === 0)} onClick={() => void send('comment')}>
                        <ButtonFeedback state={feedback('comment')}>{sendLabel}</ButtonFeedback>
                    </Button>
                ) : null}
            </div>
            {confirmation.dialog}
        </div>
    );
};

export const ReviewSubmitButton: React.FC<{
    review: ChangeRequestReview;
    provider: SourceControlProvider;
    voteLabels?: ChangeRequestVoteLabel[];
    className?: string;
    labelClassName?: string;
    compact?: boolean;
    onVerdictDispatched?: () => void;
}> = ({ review, provider, voteLabels, className, labelClassName, compact = false, onVerdictDispatched }) => {
    const { t } = useI18n();
    const { isMobile } = useDeviceInfo();
    const descriptor = useSourceControlProvider(provider);
    const [open, setOpen] = React.useState(false);
    const count = reviewDraftCount(review);
    if (!descriptor.features.reviews && !review.readFailed && (count === 0 || !review.canWrite)) return null;
    const label = count > 0 ? t('review.submit.buttonWithCount', { count }) : t('review.submit.button');
    const form = <ReviewSubmitForm review={review} provider={provider} voteLabels={voteLabels} onVerdictDispatched={onVerdictDispatched} onDone={() => setOpen(false)} />;
    const content = (
        <>
            <Icon name="search-eye" className="size-4" />
            <span className={cn('typography-ui-label', count === 0 && labelClassName)}>{label}</span>
        </>
    );

    if (isMobile) {
        return (
            <>
                <Button variant="outline" size={compact && count === 0 ? 'icon' : undefined}
                    className={cn('flex-shrink-0', className)} aria-label={label} onClick={() => setOpen(true)}>
                    <Icon name="search-eye" className="size-4" />
                    {compact ? (count > 0 ? <span aria-hidden className="tabular-nums">{count}</span> : null) : label}
                </Button>
                <MobileOverlayPanel open={open} onClose={() => setOpen(false)} title={t('review.submit.button')}>
                    <div className="p-3">{form}</div>
                </MobileOverlayPanel>
            </>
        );
    }
    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Tooltip>
                <TooltipTrigger asChild>
                    <span className="inline-flex flex-shrink-0">
                        <Popover.Trigger render={<Button size="sm" variant="outline" className={cn('flex-shrink-0', className)} aria-label={label} />}>
                            {content}
                        </Popover.Trigger>
                    </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>{t('contextTooltips.diff.reviewSubmit')}</TooltipContent>
            </Tooltip>
            <Popover.Portal>
                <Popover.Positioner side="bottom" align="end" sideOffset={4} className="z-50">
                    <Popover.Popup aria-label={t('review.submit.button')} className={cn(dropdownMenuPopupClass, 'w-[34rem] max-w-[calc(100vw-2rem)] p-3')}>
                        {form}
                        <GlassRedrawGuard />
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    );
};
