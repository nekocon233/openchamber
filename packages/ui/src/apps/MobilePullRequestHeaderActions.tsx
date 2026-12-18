import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/lib/i18n';
import type { MobileDiffFileFilterState } from './mobilePrReviewPrefs';

interface MobilePullRequestHeaderActionsProps {
  reviewActions: React.ReactNode;
  canRefresh: boolean;
  refreshLoading: boolean;
  onRefresh: () => void;
  canOpenWalkthrough: boolean;
  onOpenWalkthrough: () => void;
  wrapLines: boolean;
  onToggleWrapLines: () => void;
  hasFiles: boolean;
  unreviewedOnly: boolean;
  onToggleUnreviewedOnly: () => void;
  fileFilter: MobileDiffFileFilterState;
}

export const MobilePullRequestHeaderActions: React.FC<MobilePullRequestHeaderActionsProps> = ({
  reviewActions,
  canRefresh,
  refreshLoading,
  onRefresh,
  canOpenWalkthrough,
  onOpenWalkthrough,
  wrapLines,
  onToggleWrapLines,
  hasFiles,
  unreviewedOnly,
  onToggleUnreviewedOnly,
  fileFilter,
}) => {
  const { t } = useI18n();

  return (
    <div className="ms-auto flex shrink-0 items-center gap-1">
      {reviewActions}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 shrink-0 text-muted-foreground"
            aria-label={t('diffView.actions.moreActions')}
            data-mobile-pr-more=""
            style={{ touchAction: 'manipulation' }}
          >
            <Icon name="more" className="size-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[min(var(--available-height),28rem)] min-w-52 max-w-[calc(100vw-24px)] overflow-y-auto">
          {canRefresh ? (
            <DropdownMenuItem disabled={refreshLoading} onSelect={onRefresh}>
              <Icon name="refresh" className="size-4" />
              {t('session.githubIssuePicker.actions.refresh')}
            </DropdownMenuItem>
          ) : null}
          {canOpenWalkthrough ? (
            <DropdownMenuItem onSelect={onOpenWalkthrough}>
              <Icon name="route" className="size-4" />
              {t('walkthrough.action.open')}
            </DropdownMenuItem>
          ) : null}
          {(canRefresh || canOpenWalkthrough) ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem
            closeOnClick={false}
            role="menuitemcheckbox"
            aria-checked={wrapLines}
            onSelect={onToggleWrapLines}
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              {wrapLines ? <Icon name="check" className="size-3" /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate">{t('diffView.actions.wrapLines')}</span>
          </DropdownMenuItem>
          {hasFiles ? (
            <DropdownMenuItem
              closeOnClick={false}
              role="menuitemcheckbox"
              aria-checked={unreviewedOnly}
              onSelect={onToggleUnreviewedOnly}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                {unreviewedOnly ? <Icon name="check" className="size-3" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{t('diffView.reviewed.unreviewedOnly')}</span>
            </DropdownMenuItem>
          ) : null}
          {fileFilter.options.length > 0 ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t('diffFilter.hideTypes')}</DropdownMenuLabel>
              {fileFilter.hiddenCount > 0 ? (
                <DropdownMenuLabel>{t('diffFilter.hiddenCount', { count: fileFilter.hiddenCount })}</DropdownMenuLabel>
              ) : null}
              {fileFilter.options.map(({ type, count }) => {
                const excluded = fileFilter.excludedTypes.includes(type);
                return (
                  <DropdownMenuItem
                    key={type}
                    closeOnClick={false}
                    role="menuitemcheckbox"
                    aria-checked={excluded}
                    onSelect={() => fileFilter.setTypes(
                      excluded ? fileFilter.excludedTypes.filter((value) => value !== type) : [...fileFilter.excludedTypes, type],
                    )}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      {excluded ? <Icon name="check" className="size-3" /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate" dir={type ? 'ltr' : undefined}>
                      {type ? `.${type}` : t('diffFilter.noExtension')}
                    </span>
                    <span className="typography-micro tabular-nums text-muted-foreground">{count}</span>
                  </DropdownMenuItem>
                );
              })}
              {fileFilter.excludedTypes.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={fileFilter.restoreAll}>{t('diffFilter.restoreAll')}</DropdownMenuItem>
                </>
              ) : null}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};
