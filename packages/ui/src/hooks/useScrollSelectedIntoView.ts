import React from 'react';

export function useScrollSelectedIntoView(
  containerRef: React.RefObject<HTMLElement | null>,
  activeKey: string | null | undefined,
  trigger: number | boolean | undefined,
): void {
  React.useEffect(() => {
    if (!trigger || !activeKey) return;
    const current = containerRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    current?.scrollIntoView({ block: 'nearest' });
  }, [activeKey, containerRef, trigger]);
}
