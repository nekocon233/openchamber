import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import { getEditModeColors } from '@/lib/permissions/editModeColors';
import type { EditPermissionMode } from '@/stores/types/sessionTypes';
import { cn } from '@/lib/utils';

export const IconBadge: React.FC<{ iconName: IconName; label: string }> = ({ iconName, label }) => (
  <span
    className="flex size-5 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground"
    title={label}
    aria-label={label}
    role="img"
  >
    <Icon name={iconName} className="size-3.5" />
  </span>
);

export const EditModeIcon: React.FC<{ mode: EditPermissionMode; className?: string }> = ({ mode, className }) => {
  const combinedClassName = cn(className, 'flex-shrink-0');
  const modeColors = getEditModeColors(mode);
  const iconStyle = { color: modeColors ? modeColors.text : 'var(--foreground)' };
  if (mode === 'full') return <Icon name="pencil-ai" className={combinedClassName} style={iconStyle} />;
  if (mode === 'allow') return <Icon name="checkbox-circle" className={combinedClassName} style={iconStyle} />;
  if (mode === 'deny') return <Icon name="close-circle" className={combinedClassName} style={iconStyle} />;
  return <Icon name="question" className={combinedClassName} style={iconStyle} />;
};

export const AgentDescriptionTooltip: React.FC<{
  description?: string;
  children: React.ReactElement;
}> = ({ description, children }) => {
  if (!description) return children;
  return (
    <Tooltip delayDuration={450}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className="max-w-xs text-start transition-none data-[starting-style]:opacity-100 data-[starting-style]:scale-100 data-[ending-style]:opacity-100 data-[ending-style]:scale-100"
      >
        <span className="typography-meta text-muted-foreground">{description}</span>
      </TooltipContent>
    </Tooltip>
  );
};

export const AgentFavoriteToggle: React.FC<{
  favorite: boolean;
  onToggle: () => void;
  className?: string;
}> = ({ favorite, onToggle, className }) => {
  const { t } = useI18n();
  const label = favorite ? t('chat.modelControls.removeFromFavorites') : t('chat.modelControls.agentFavoriteAdd');
  const keepFromRow = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <button
      type="button"
      aria-pressed={favorite}
      aria-label={label}
      title={label}
      onPointerDown={keepFromRow}
      onPointerUp={keepFromRow}
      onMouseUp={keepFromRow}
      onClick={(event) => {
        keepFromRow(event);
        onToggle();
      }}
      className={cn(
        'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded hover:text-primary/80',
        favorite ? 'text-primary' : 'text-muted-foreground',
        className,
      )}
    >
      <Icon name={favorite ? 'star-fill' : 'star'} className="h-3.5 w-3.5" />
    </button>
  );
};
