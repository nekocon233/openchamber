import React from 'react';
import {
  OVERLAY_SCROLLBAR_TRACK_INSET,
  type ScrollbarMarkerItem,
} from '@/components/ui/scrollbarMarkers';

const scrollsAxis = (overflow: string | undefined): boolean => (
  !overflow || overflow === 'auto' || overflow === 'scroll'
);

export function useScrollbarTrackMetrics(
  containerRef: React.RefObject<HTMLElement | null>,
  verticalTrackStart: number,
  active: boolean,
  markers: readonly ScrollbarMarkerItem[],
) {
  const [metrics, setMetrics] = React.useState({
    scrollable: false,
    trackHeight: 0,
  });

  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!active || !container) {
      setMetrics((previous) => (
        !previous.scrollable && previous.trackHeight === 0
          ? previous
          : { scrollable: false, trackHeight: 0 }
      ));
      return;
    }

    const measure = () => {
      const style = container.ownerDocument.defaultView?.getComputedStyle(container) ?? null;
      const scrollsVertically = scrollsAxis(style?.overflowY);
      const clientHeight = scrollsVertically ? container.clientHeight : 0;
      const scrollHeight = scrollsVertically ? container.scrollHeight : 0;
      const trackHeight = Math.round(Math.max(clientHeight - OVERLAY_SCROLLBAR_TRACK_INSET * 2 - verticalTrackStart, 0));
      const scrollable = scrollsVertically && trackHeight > 0 && scrollHeight - clientHeight > 1;
      setMetrics((previous) => (
        previous.scrollable === scrollable && previous.trackHeight === trackHeight
          ? previous
          : { scrollable, trackHeight }
      ));
    };

    measure();

    const observer = globalThis.ResizeObserver ? new ResizeObserver(measure) : null;
    if (observer) {
      observer.observe(container);
      for (const child of container.children) {
        observer.observe(child);
      }
    }

    return () => {
      observer?.disconnect();
    };
  }, [active, containerRef, markers, verticalTrackStart]);

  return metrics;
}
