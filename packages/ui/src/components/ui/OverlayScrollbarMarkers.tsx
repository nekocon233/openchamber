import React from 'react';
import { useScrollbarTrackMetrics } from '@/hooks/useScrollbarTrackMetrics';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';
import {
  clusterScrollbarMarkers,
  EMPTY_SCROLLBAR_MARKERS,
  OVERLAY_SCROLLBAR_TRACK_INSET,
  type ScrollbarMarkerCluster,
  type ScrollbarMarkersSource,
} from './scrollbarMarkers';

interface OverlayScrollbarMarkersProps {
  containerRef: React.RefObject<HTMLElement | null>;
  source: ScrollbarMarkersSource;
  verticalTrackStart?: number;
}

const getEmptyMarkers = () => EMPTY_SCROLLBAR_MARKERS;

export const OverlayScrollbarMarkers: React.FC<OverlayScrollbarMarkersProps> = ({
  containerRef,
  source,
  verticalTrackStart = 0,
}) => {
  const markers = React.useSyncExternalStore(source.subscribe, source.getSnapshot, getEmptyMarkers);
  const { scrollable, trackHeight } = useScrollbarTrackMetrics(
    containerRef,
    verticalTrackStart,
    markers.length > 0,
    markers,
  );
  const clusterCursorRef = React.useRef(new Map<string, number>());

  const clusters = React.useMemo(
    () => (scrollable && trackHeight > 0 ? clusterScrollbarMarkers(markers, trackHeight) : []),
    [markers, scrollable, trackHeight],
  );

  if (!scrollable || clusters.length === 0) return null;

  const activateCluster = (cluster: ScrollbarMarkerCluster) => {
    const items = cluster.items;
    if (items.length === 0) return;
    if (items.length === 1) {
      items[0].onActivate?.();
      return;
    }
    const previous = clusterCursorRef.current.get(cluster.id) ?? 0;
    const index = previous % items.length;
    clusterCursorRef.current.set(cluster.id, (index + 1) % items.length);
    items[index].onActivate?.();
  };

  return (
    <div
      className="overlay-scrollbar-markers"
      data-overlay-scrollbar-markers=""
      style={{
        top: `${OVERLAY_SCROLLBAR_TRACK_INSET + verticalTrackStart}px`,
        bottom: `${OVERLAY_SCROLLBAR_TRACK_INSET}px`,
      }}
    >
      {clusters.map((cluster) => {
        const label = cluster.items.length === 1
          ? cluster.items[0].label
          : (source.formatClusterLabel?.(cluster.items) ?? cluster.items[0].label);
        const ratioPercent = (cluster.ratio * 100).toFixed(3);
        return (
          <Tooltip key={cluster.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="overlay-scrollbar-markers__item"
                data-overlay-scrollbar-marker=""
                data-marker-tone={cluster.tone}
                data-marker-count={cluster.items.length}
                data-marker-ratio={cluster.ratio.toFixed(4)}
                style={{
                  top: `clamp(0px, calc(${ratioPercent}% - var(--oc-scrollbar-marker-hit, 10px) / 2), calc(100% - var(--oc-scrollbar-marker-hit, 10px)))`,
                }}
                aria-label={label}
                onClick={(event) => {
                  event.stopPropagation();
                  activateCluster(cluster);
                }}
              >
                <span className="overlay-scrollbar-markers__tick" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={8}>
              {label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};

OverlayScrollbarMarkers.displayName = 'OverlayScrollbarMarkers';
