import * as React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PICKER_SEARCH_INPUT_CLASS } from '@/components/ui/MobileSheetList';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { cn } from '@/lib/utils';

export function WorkspacePanelToolbar<Id extends string>({ tabs, activeId, onSelect, search }: {
  tabs: { id: Id; label: string }[];
  activeId: Id;
  onSelect: (id: Id) => void;
  search?: React.ReactNode;
}) {
  return (
    <>
      <div className="shrink-0 border-b border-border/60 px-4 py-2">
        <SortableTabsStrip
          items={tabs}
          activeId={activeId}
          onSelect={(id) => {
            const tab = tabs.find((item) => item.id === id);
            if (tab) onSelect(tab.id);
          }}
          variant="active-pill"
          layoutMode="equal"
          activePillButtonClassName="px-1!"
        />
      </div>
      {search && <div className="shrink-0 border-b border-border/60 px-4 py-2">{search}</div>}
    </>
  );
}

export function WorkspacePanelSearch({
  value, onChange, label, inputRef, onKeyDown, trailing,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  trailing?: React.ReactNode;
}) {
  const { isMobile } = useDeviceInfo();
  const { t } = useI18n();
  const localRef = React.useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Icon name="search" className={cn('pointer-events-none absolute inset-s-2.5 top-1/2 -translate-y-1/2 text-muted-foreground', isMobile ? 'size-3.5' : 'size-4')} />
        <Input ref={ref} inputSize={isMobile ? 'default' : 'compact'} value={value}
          className={cn('w-full', isMobile ? PICKER_SEARCH_INPUT_CLASS : 'ps-8', 'pe-8')}
          aria-label={label} placeholder={label} onChange={event => onChange(event.target.value)}
          onKeyDown={onKeyDown ?? (event => {
            if (event.key === 'Escape' && value && !isIMECompositionEvent(event)) {
              event.preventDefault();
              event.stopPropagation();
              onChange('');
            }
          })} />
        {value ? (
          <button type="button" aria-label={t('references.picker.actions.clearSearch')}
            className="absolute inset-e-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-interactive-hover hover:text-foreground"
            onClick={() => { onChange(''); ref.current?.focus(); }}>
            <Icon name="close" className="size-3.5" />
          </button>
        ) : null}
      </div>
      {trailing}
    </div>
  );
}

export function WorkspaceProjectGroupHeading({ label, expanded, onToggle }: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { isMobile } = useDeviceInfo();
  return (
    <h3>
      <Button type="button" variant="ghost" size={isMobile ? 'default' : 'sm'}
        className="w-full min-w-0 justify-start gap-1.5 px-2.5 text-start" aria-expanded={expanded} onClick={onToggle}>
        <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-4 shrink-0 text-muted-foreground" />
        <span dir="auto" title={label} className="truncate typography-ui-label font-medium oc-group-label oc-ui-start-align">{label}</span>
      </Button>
    </h3>
  );
}

export function WorkspacePanelBackButton({ onBack, label }: { onBack: () => void; label?: string }) {
  const { t } = useI18n();
  return (
    <div className="shrink-0 border-b border-border/60 px-4 py-2">
      <Button size="sm" variant="ghost" onClick={onBack}>
        <Icon name="arrow-left" className="size-4" />
        {label ?? t('gitView.pullRequest.backToList')}
      </Button>
    </div>
  );
}
