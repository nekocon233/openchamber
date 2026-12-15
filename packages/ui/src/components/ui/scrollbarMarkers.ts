export const OVERLAY_SCROLLBAR_TRACK_INSET = 8;
const OVERLAY_SCROLLBAR_MARKER_MIN_GAP_PX = 10;

export type ScrollbarMarkerTone = 'warning' | 'info' | 'primary' | 'muted';

export interface ScrollbarMarkerItem {
  id: string;
  ratio: number;
  tone: ScrollbarMarkerTone;
  label: string;
  lineNumber?: number | null;
  filePath?: string;
  onActivate?: () => void;
}

export interface ScrollbarMarkerCluster {
  id: string;
  ratio: number;
  tone: ScrollbarMarkerTone;
  items: readonly ScrollbarMarkerItem[];
}

export interface ScrollbarMarkersSource {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly ScrollbarMarkerItem[];
  formatClusterLabel?: (items: readonly ScrollbarMarkerItem[]) => string;
}

export const EMPTY_SCROLLBAR_MARKERS: readonly ScrollbarMarkerItem[] = [];

const TONE_PRIORITY = {
  warning: 4,
  info: 3,
  primary: 2,
  muted: 1,
} as const satisfies Record<ScrollbarMarkerTone, number>;

const clampRatio = (ratio: number): number => Math.max(0, Math.min(1, ratio));

export function clusterScrollbarMarkers(
  markers: readonly ScrollbarMarkerItem[],
  trackHeight: number,
  minGapPx = OVERLAY_SCROLLBAR_MARKER_MIN_GAP_PX,
): ScrollbarMarkerCluster[] {
  const valid: Array<{ item: ScrollbarMarkerItem; ratio: number; index: number }> = [];
  for (let index = 0; index < markers.length; index += 1) {
    const item = markers[index];
    if (!Number.isFinite(item.ratio)) continue;
    valid.push({ item, ratio: clampRatio(item.ratio), index });
  }
  if (valid.length === 0) return [];

  valid.sort((left, right) => (
    left.ratio - right.ratio
    || TONE_PRIORITY[right.item.tone] - TONE_PRIORITY[left.item.tone]
    || left.index - right.index
  ));

  const minRatioGap = trackHeight > 0 ? minGapPx / trackHeight : 0.02;
  const clusters: ScrollbarMarkerCluster[] = [];

  let groupStart = 0;
  while (groupStart < valid.length) {
    const anchor = valid[groupStart];
    let groupEnd = groupStart;
    let dominantTone = anchor.item.tone;
    let dominantPriority: number = TONE_PRIORITY[dominantTone];

    while (groupEnd + 1 < valid.length && valid[groupEnd + 1].ratio - anchor.ratio < minRatioGap) {
      groupEnd += 1;
      const candidateTone = valid[groupEnd].item.tone;
      const candidatePriority: number = TONE_PRIORITY[candidateTone];
      if (candidatePriority > dominantPriority) {
        dominantPriority = candidatePriority;
        dominantTone = candidateTone;
      }
    }

    const items: ScrollbarMarkerItem[] = [];
    for (let cursor = groupStart; cursor <= groupEnd; cursor += 1) {
      items.push(valid[cursor].item);
    }
    const ratio = (anchor.ratio + valid[groupEnd].ratio) / 2;
    clusters.push({
      id: items.length === 1 ? items[0].id : `${items[0].id}:${items.length}`,
      ratio,
      tone: dominantTone,
      items,
    });
    groupStart = groupEnd + 1;
  }

  return clusters;
}
