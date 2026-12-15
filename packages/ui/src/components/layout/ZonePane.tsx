import React from 'react';

import { PauseClock } from '@/components/ui/pause-clock';
import { DockedPanelSurfaceContext } from '@/hooks/usePageColors';
import type { ContextZone } from '@/lib/workspace/zones';
import { useUIStore } from '@/stores/useUIStore';
import { MovablePane } from './MovablePane';
import { closeZoneOnEscape } from './zoneEscape';
import { ZoneClosingContext, ZoneInteractiveContext } from './zoneInteractiveContext';

export const ZonePane: React.FC<{
  zone: ContextZone;
  host?: HTMLElement | null;
  isOpen: boolean;
  directoryKey?: string | null;
  interactive?: boolean;
  hidden?: boolean;
  active?: boolean;
  inert?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ zone, host, isOpen, directoryKey, interactive = isOpen, hidden = !isOpen, active = true, inert, className, children }) => {
  const closeContextZone = useUIStore((state) => state.closeContextZone);
  const handleKeyDownCapture = React.useCallback((event: React.KeyboardEvent<HTMLElement>) => {
    if (host !== undefined) return;
    closeZoneOnEscape(event, isOpen, () => {
      if (directoryKey) closeContextZone(directoryKey, zone);
    }, event.currentTarget.closest('[data-context-zone]'));
  }, [closeContextZone, directoryKey, host, isOpen, zone]);
  return (
    <MovablePane zone={host === undefined ? zone : undefined} host={host}>
      <div className={className} inert={inert} onKeyDownCapture={handleKeyDownCapture}>
        <DockedPanelSurfaceContext.Provider value>
          <ZoneInteractiveContext.Provider value={interactive}>
            <ZoneClosingContext.Provider value={active && !isOpen && !hidden}>
              <PauseClock paused={!isOpen || hidden}>{children}</PauseClock>
            </ZoneClosingContext.Provider>
          </ZoneInteractiveContext.Provider>
        </DockedPanelSurfaceContext.Provider>
      </div>
    </MovablePane>
  );
};
