import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import {
  formatRelayParticipantLabel,
  type NativeRelayParticipant,
} from '@/lib/native-agents/relay';
import { cn } from '@/lib/utils';

export const RelayToggleButton: React.FC<{
  relayIndex: number;
  hasAnySelected: boolean;
  isHighlighted: boolean;
  compact: boolean;
  onToggle: () => void;
}> = ({ relayIndex, hasAnySelected, isHighlighted, compact, onToggle }) => {
  const { t } = useI18n();
  const inRelay = relayIndex >= 0;
  const label = inRelay ? t('chat.nativeRelay.picker.toggleRemove') : t('chat.nativeRelay.picker.toggleAdd');
  const showIdle = inRelay || compact || hasAnySelected || isHighlighted;

  return (
    <button
      type="button"
      data-native-relay-toggle="true"
      aria-pressed={inRelay}
      aria-label={label}
      title={label}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onTouchStart={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      className={cn(
        'flex shrink-0 items-center justify-center rounded transition-colors cursor-pointer',
        compact ? 'min-h-6 min-w-6 px-1.5 typography-micro' : 'h-4.5 min-w-4.5 px-1 typography-micro',
        inRelay
          ? 'bg-interactive-selection text-interactive-selection-foreground font-medium'
          : isHighlighted
            ? 'text-interactive-selection-foreground/80 hover:text-interactive-selection-foreground'
            : 'text-muted-foreground hover:text-foreground',
        !showIdle && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100',
      )}
    >
      {inRelay ? <span>{relayIndex + 1}</span> : <Icon name="add" className="size-3" />}
    </button>
  );
};

export const RelayLineupFooter: React.FC<{
  participants: ReadonlyArray<NativeRelayParticipant>;
  onRemoveAt: (index: number) => void;
  onClear: () => void;
}> = ({ participants, onRemoveAt, onClear }) => {
  const { t } = useI18n();
  if (participants.length === 0) return null;

  return (
    <div data-native-relay-lineup="true" className="flex flex-col gap-1.5 pb-1.5 mb-1 border-b border-edge-muted whitespace-normal">
      <div className="flex flex-wrap items-center gap-1">
        {participants.map((participant, index) => (
          <span
            key={`${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 oc-tile-inset typography-micro text-foreground max-w-full"
          >
            <span className="text-muted-foreground font-medium">{index + 1}</span>
            <ProviderLogo providerId={participant.model.providerID} className="size-3 shrink-0" />
            <span className="truncate max-w-28">{formatRelayParticipantLabel(participant)}</span>
            {participant.variant ? (
              <span className="text-muted-foreground lowercase">/{participant.variant}</span>
            ) : null}
            <button
              type="button"
              aria-label={t('chat.nativeRelay.picker.toggleRemove')}
              onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onRemoveAt(index);
              }}
              className="ms-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <Icon name="close" className="size-3" />
            </button>
          </span>
        ))}
        <button
          type="button"
          onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onClear();
          }}
          className="ms-auto typography-micro text-muted-foreground hover:text-foreground cursor-pointer px-1"
        >
          {t('chat.nativeRelay.picker.clear')}
        </button>
      </div>
      <p className="typography-micro text-muted-foreground">
        {t('chat.nativeRelay.picker.lineupHint')}
      </p>
    </div>
  );
};

export const RelayStackedLogos: React.FC<{
  participants: ReadonlyArray<NativeRelayParticipant>;
  logoClassName: string;
}> = ({ participants, logoClassName }) => (
  <span className="inline-flex items-center shrink-0">
    {participants.slice(0, 3).map((participant, index) => (
      <ProviderLogo
        key={`${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`}
        providerId={participant.model.providerID}
        className={cn(logoClassName, 'flex-shrink-0', index > 0 && '-ms-1')}
      />
    ))}
  </span>
);

export const RelayLockedPlanBadge: React.FC<{
  planLabel: string;
  buttonHeight: string;
  controlTextSize: string;
}> = ({ planLabel, buttonHeight, controlTextSize }) => {
  const { t } = useI18n();
  return (
    <div className="flex flex-shrink-0 items-center gap-2">
      <Tooltip delayDuration={450}>
        <TooltipTrigger asChild>
          <div
            data-native-relay-plan-locked="true"
            aria-label={t('chat.nativeRelay.planLockedTooltip')}
            className={cn(
              'flex items-center gap-1 select-none text-muted-foreground min-w-0 overflow-hidden',
              buttonHeight,
            )}
          >
            <Icon name="lock" className="size-3 flex-shrink-0" />
            <span className={cn('model-controls__agent-label', controlTextSize, 'font-medium truncate')}>
              {planLabel}
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent align="end" sideOffset={8} className="max-w-[260px]">
          <span className="typography-meta text-foreground">{t('chat.nativeRelay.planLockedTooltip')}</span>
        </TooltipContent>
      </Tooltip>
    </div>
  );
};
