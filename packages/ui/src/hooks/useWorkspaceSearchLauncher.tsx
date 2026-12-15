import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { ButtonTooltip, TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { Button } from '@/components/ui/button';
import { createDoubleShiftGesture } from '@/components/views/files/doubleShift';
import type { WorkspaceSearchResult } from '@/components/views/files/workspaceSearch';
import { useI18n } from '@/lib/i18n';
import { getRuntimeEndpointGeneration, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

import { useOnDemandComponent } from './useOnDemandComponent';

const loadWorkspaceSearch = () => import('@/components/views/files/WorkspaceSearchDialog').then((module) => module.WorkspaceSearchDialog);
const POPUP_OR_FIELD = 'input, textarea, [role="dialog"], [role="menu"], [data-editor-overlay]';

export function useWorkspaceSearchLauncher({ directory, panelDirectory, enabled, mobile, onOpenResult }: {
  directory: string;
  panelDirectory: string;
  enabled: boolean;
  mobile?: boolean;
  onOpenResult: (result: WorkspaceSearchResult, isCurrent: () => boolean) => void;
}) {
  const { t } = useI18n();
  const scope = React.useMemo(() => ({ directory, panelDirectory, enabled }), [directory, panelDirectory, enabled]);
  const currentScope = React.useRef<typeof scope | null>(null);
  const restoreFocus = React.useRef<{ origin: HTMLElement; scope: typeof scope; generation: number } | null>(null);
  const [gesture] = React.useState(createDoubleShiftGesture);
  const [invocation, setInvocation] = React.useState<{
    scope: typeof scope;
    origin: HTMLElement;
    focusInput: boolean;
  } | null>(null);
  if (invocation && invocation.scope !== scope) setInvocation(null);
  const open = invocation?.scope === scope;

  React.useLayoutEffect(() => {
    currentScope.current = scope;
    return () => { currentScope.current = null; };
  }, [scope]);
  React.useEffect(() => {
    if (!enabled) return;
    window.addEventListener('blur', gesture.reset);
    const onGlobalSearch = (event: Event) => {
      if (currentScope.current !== scope) return;
      event.preventDefault();
      const origin = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
      setInvocation((current) => (current?.scope === scope ? current : { scope, origin, focusInput: true }));
    };
    window.addEventListener('openchamber:open-workspace-search', onGlobalSearch);
    const unsubscribe = subscribeRuntimeEndpointWillChange(() => {
      gesture.reset();
      setInvocation(null);
    });
    return () => {
      window.removeEventListener('blur', gesture.reset);
      window.removeEventListener('openchamber:open-workspace-search', onGlobalSearch);
      gesture.reset();
      unsubscribe();
    };
  }, [enabled, gesture, scope]);

  React.useEffect(() => {
    if (open) return;
    const dismissed = restoreFocus.current;
    restoreFocus.current = null;
    if (dismissed && dismissed.scope === scope && dismissed.generation === getRuntimeEndpointGeneration() && dismissed.origin.isConnected) {
      dismissed.origin.focus({ preventScroll: true });
    }
  }, [open, scope]);

  const dismiss = (returnFocus: boolean) => {
    if (invocation && returnFocus) {
      restoreFocus.current = { origin: invocation.origin, scope, generation: getRuntimeEndpointGeneration() };
    }
    setInvocation(null);
  };

  const Search = useOnDemandComponent(open, loadWorkspaceSearch, () => dismiss(true));
  const launch = (origin: HTMLElement, focusInput: boolean) => {
    if (enabled && !open) setInvocation({ scope, origin, focusInput });
  };
  const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
    const target = event.target;
    const region = event.currentTarget;
    const excluded = target instanceof Element ? target.closest(POPUP_OR_FIELD) : null;
    if (!enabled || open || !(target instanceof HTMLElement) || !region.contains(target)
      || (excluded && region.contains(excluded))) {
      gesture.reset();
    } else if (gesture.handleKey(event.nativeEvent)) {
      event.stopPropagation();
      launch(target, true);
    }
  };
  const editorKeyHandlers = {
    onKeyDownCapture: handleKey,
    onKeyUpCapture: handleKey,
    onCompositionStartCapture: gesture.reset,
    onBlurCapture: gesture.reset,
    onPointerDownCapture: gesture.reset,
  };

  const label = t('filesView.workspaceSearch.title');
  const renderButton = (mobileClassName?: string) => {
    if (!enabled) return null;
    const icon = <Icon name="search" className={mobileClassName ? 'size-5' : 'size-4'} />;
    if (mobileClassName) {
      return <button
        type="button"
        data-workspace-search-trigger=""
        className={mobileClassName}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={(event) => launch(event.currentTarget, event.detail === 0)}
      >{icon}</button>;
    }
    return (
      <ButtonTooltip label={<TooltipLabelWithShortcut label={label} shortcut="Shift Shift" />} side="bottom">
        <Button
          variant="ghost"
          size="sm"
          className="aspect-square px-0 text-muted-foreground"
          data-workspace-search-trigger=""
          aria-label={label}
          aria-haspopup="dialog"
          onClick={(event) => launch(event.currentTarget, true)}
        >
          {icon}
        </Button>
      </ButtonTooltip>
    );
  };
  const dialog = invocation && open && Search ? (
    <Search
      directory={directory}
      panelDirectory={panelDirectory}
      mobile={mobile}
      focusInput={invocation.focusInput}
      onDismiss={() => dismiss(true)}
      onOpenResult={(result) => {
        const generation = getRuntimeEndpointGeneration();
        dismiss(false);
        onOpenResult(result, () => currentScope.current === scope && generation === getRuntimeEndpointGeneration());
      }}
    />
  ) : null;

  return { renderButton, dialog, editorKeyHandlers };
}
