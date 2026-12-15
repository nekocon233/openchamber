import React from 'react';

import { useSubagentCostRollup } from '@/components/chat/work-status/useSubagentCostRollup';
import { formatCost } from '@/components/chat/work-status/subagentCost';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { useCurrentContextReading } from './useCurrentContextReading';

const formatTokens = (tokens: number): string => {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
};

const RING_SIZE = 18;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const ContextRing: React.FC<{ percent: number; arcColor?: string; className?: string }> = ({ percent: rawPercent, arcColor = 'currentColor', className }) => {
  const percent = Math.min(100, Math.max(0, rawPercent));
  return (
    <svg viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} className={cn('shrink-0', className)} aria-hidden="true">
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.3}
        strokeWidth={RING_STROKE}
      />
      {percent > 0 ? (
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke={arcColor}
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - percent / 100)}
          transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
        />
      ) : null}
    </svg>
  );
};

export const ContextRailTooltipDetails: React.FC<{ showCostBreakdown?: boolean }> = ({ showCostBreakdown = false }) => {
  const { t } = useI18n();
  const { sessionId, fill, window, compactionThreshold } = useCurrentContextReading();
  const { totalCost, ownCost, subagentCost } = useSubagentCostRollup(sessionId);
  if (!sessionId || !fill) return null;

  const lines = [
    fill.state === 'measured'
      ? t('contextUsage.tooltip.usedTokens', { tokens: formatTokens(fill.totalTokens) })
      : t('contextUsage.compacted.description'),
    ...(window > 0 ? [t('contextUsage.tooltip.contextLimit', { tokens: formatTokens(window) })] : []),
    ...(compactionThreshold !== undefined
      ? [t('contextUsage.tooltip.compactionThreshold', { tokens: formatTokens(compactionThreshold) })] : []),
    ...(totalCost !== null && totalCost > 0 ? [t('contextUsage.tooltip.cost', { cost: showCostBreakdown ? formatCost(totalCost) : formatMoney(totalCost) })] : []),
  ];

  return (
    <div className="mt-1 flex flex-col gap-0.5 border-t border-edge pt-1 tabular-nums">
      {lines.map((line) => (
        <span key={line} className="typography-micro text-muted-foreground">{line}</span>
      ))}
      {showCostBreakdown && totalCost !== null && Number.isFinite(totalCost) && totalCost > 0 ? (
        <>
          <span className="typography-micro text-muted-foreground">
            {t('chat.workStatus.section.session')}: <bdi>{formatCost(ownCost)}</bdi>
          </span>
          <span className="typography-micro text-muted-foreground">
            {t('chat.workStatus.section.subagents')}: <bdi>{formatCost(subagentCost)}</bdi>
          </span>
        </>
      ) : null}
    </div>
  );
};

/**
 * Rail icon for the Context surface: an outline ring whose arc is the share of
 * the context window in use. Drawn in the button's own colour, so it follows
 * the rail's idle, hover and active states like the other icons. An empty
 * track means nothing is measured yet, or a compaction made the fill unknown.
 */
export const ContextUsageRingIcon: React.FC<{ className?: string }> = ({ className }) => {
  const { fill, limit } = useCurrentContextReading();
  const percent = fill?.state === 'measured' && limit > 0 ? (fill.totalTokens / limit) * 100 : 0;
  return <ContextRing percent={percent} className={className} />;
};
