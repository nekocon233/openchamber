import * as React from 'react';
import { useWorkspaceScroll } from '@/hooks/useWorkspaceViewState';
import { useWorkspaceViewStateStore } from '@/stores/useWorkspaceViewStateStore';

export function useWorkspaceListReturn(owner: string | null, visible: boolean) {
  const scrollRef = React.useRef<HTMLElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const focusOnReturn = React.useRef(false);
  useWorkspaceScroll(scrollRef, owner, true, visible);

  React.useLayoutEffect(() => {
    if (!visible || !focusOnReturn.current) return;
    focusOnReturn.current = false;
    const list = listRef.current;
    if (!list || list.contains(document.activeElement)) return;
    const focus = opener.current;
    (focus?.isConnected ? focus : list.querySelector('input'))?.focus({ preventScroll: true });
  }, [visible]);

  const rememberOpener = () => {
    if (!visible) return;
    const focus = document.activeElement;
    opener.current = focus instanceof HTMLElement && listRef.current?.contains(focus) ? focus : null;
    const scroller = scrollRef.current;
    if (!owner || !scroller) return;
    const { scrollTop, scrollLeft } = scroller;
    useWorkspaceViewStateStore.getState().update('scroll', owner, previous => (
      previous.top === scrollTop && previous.left === scrollLeft
        ? previous
        : { top: scrollTop, left: scrollLeft, anchor: null, offset: 0 }
    ));
  };

  return { scrollRef, listRef, rememberOpener, restoreFocus: () => { focusOnReturn.current = true; } };
}
