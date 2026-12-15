import React from 'react';
import {
  EMPTY_SCROLLBAR_MARKERS,
  type ScrollbarMarkerItem,
  type ScrollbarMarkersSource,
  type ScrollbarMarkerTone,
} from '@/components/ui/scrollbarMarkers';
import { useI18n } from '@/lib/i18n';
import { createCoalescedFrameScheduler, type CoalescedFrameScheduler } from '@/lib/timing/animationFrame';

export type DiffCommentMarkerKind =
  | 'review-draft'
  | 'review-thread'
  | 'inline-draft'
  | 'review-thread-resolved';

export interface DiffCommentMarkerSpec {
  id: string;
  kind: DiffCommentMarkerKind;
  lineNumber: number | null;
  filePath?: string;
  fallbackForFile?: string;
  measureTop: (scrollRoot: HTMLElement, scrollRootRect: DOMRect) => number | null;
  jump: () => void;
}

export interface DiffScrollbarMarkersRegistration {
  viewerFilePath?: string;
  entries: readonly DiffCommentMarkerSpec[];
}

export interface DiffScrollbarMarkersRegistry {
  registerSource: (sourceId: string, registration: DiffScrollbarMarkersRegistration) => () => void;
  notifyLayout: () => void;
}

export interface DiffScrollbarMarkersBinding {
  registry: DiffScrollbarMarkersRegistry;
  source: ScrollbarMarkersSource;
}

export const DiffScrollbarMarkersContext = React.createContext<DiffScrollbarMarkersRegistry | null>(null);

export const useDiffScrollbarMarkersRegistry = (): DiffScrollbarMarkersRegistry | null => (
  React.useContext(DiffScrollbarMarkersContext)
);

const diffCommentKindToTone = (kind: DiffCommentMarkerKind): ScrollbarMarkerTone => {
  if (kind === 'review-draft') return 'warning';
  if (kind === 'review-thread') return 'info';
  if (kind === 'inline-draft') return 'primary';
  return 'muted';
};

const diffMarkerFileBasename = (filePath: string): string => {
  const trimmed = filePath.replace(/\/+$/, '');
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
};

type TranslateFn = ReturnType<typeof useI18n>['t'];

const formatDiffCommentMarkerLabel = (
  t: TranslateFn,
  entry: Pick<DiffCommentMarkerSpec, 'kind' | 'lineNumber' | 'filePath'>,
  includeFilePath: boolean,
): string => {
  const file = includeFilePath && entry.filePath ? diffMarkerFileBasename(entry.filePath) : null;
  if (entry.lineNumber !== null) {
    if (file) {
      if (entry.kind === 'review-draft') return t('diffScrollbar.fileLineCommentPending', { file, line: entry.lineNumber });
      if (entry.kind === 'review-thread-resolved') return t('diffScrollbar.fileLineCommentResolved', { file, line: entry.lineNumber });
      return t('diffScrollbar.fileLineComment', { file, line: entry.lineNumber });
    }
    if (entry.kind === 'review-draft') return t('diffScrollbar.lineCommentPending', { line: entry.lineNumber });
    if (entry.kind === 'review-thread-resolved') return t('diffScrollbar.lineCommentResolved', { line: entry.lineNumber });
    return t('diffScrollbar.lineComment', { line: entry.lineNumber });
  }
  if (file) {
    if (entry.kind === 'review-draft') return t('diffScrollbar.fileCommentPending', { file });
    if (entry.kind === 'review-thread-resolved') return t('diffScrollbar.fileCommentResolved', { file });
    return t('diffScrollbar.fileComment', { file });
  }
  if (entry.kind === 'review-draft') return t('diffScrollbar.wholeFileCommentPending');
  if (entry.kind === 'review-thread-resolved') return t('diffScrollbar.wholeFileCommentResolved');
  return t('diffScrollbar.wholeFileComment');
};

const formatDiffCommentClusterLabel = (
  t: TranslateFn,
  items: readonly ScrollbarMarkerItem[],
  includeFilePath: boolean,
): string => {
  const count = items.length;
  const firstFile = items[0]?.filePath;
  const sameFile = Boolean(firstFile) && items.every((item) => item.filePath === firstFile);
  const firstLine = items.find((item) => item.lineNumber !== undefined && item.lineNumber !== null)?.lineNumber ?? null;

  if (includeFilePath && sameFile && firstFile) {
    const file = diffMarkerFileBasename(firstFile);
    if (firstLine !== null) return t('diffScrollbar.clusterAtFileLine', { file, line: firstLine, count });
    return t('diffScrollbar.clusterInFile', { file, count });
  }
  if (!includeFilePath && firstLine !== null) {
    return t('diffScrollbar.clusterAtLine', { line: firstLine, count });
  }
  return t('diffScrollbar.cluster', { count });
};

const RATIO_EPSILON = 0.0005;

const areScrollbarMarkerSnapshotsEqual = (
  left: readonly ScrollbarMarkerItem[],
  right: readonly ScrollbarMarkerItem[],
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (
      a.id !== b.id
      || a.tone !== b.tone
      || a.label !== b.label
      || a.lineNumber !== b.lineNumber
      || a.filePath !== b.filePath
      || a.onActivate !== b.onActivate
      || Math.abs(a.ratio - b.ratio) >= RATIO_EPSILON
    ) {
      return false;
    }
  }
  return true;
};

interface UseDiffScrollbarMarkersOptions {
  enabled?: boolean;
  includeFilePath?: boolean;
}

class DiffScrollbarMarkersController {
  private readonly sources = new Map<string, DiffScrollbarMarkersRegistration>();
  private readonly listeners = new Set<() => void>();
  private readonly scheduler: CoalescedFrameScheduler;
  private snapshot: readonly ScrollbarMarkerItem[] = EMPTY_SCROLLBAR_MARKERS;
  private resizeObserver: ResizeObserver | null = null;
  private boundContainer: HTMLElement | null = null;
  private observedChildren: Element[] = [];
  private enabled = true;
  private includeFilePath = false;
  private translate: TranslateFn;
  private scrollRef: React.RefObject<HTMLElement | null>;

  readonly registry: DiffScrollbarMarkersRegistry;
  readonly source: ScrollbarMarkersSource;

  constructor(scrollRef: React.RefObject<HTMLElement | null>, translate: TranslateFn) {
    this.scrollRef = scrollRef;
    this.translate = translate;
    this.scheduler = createCoalescedFrameScheduler(() => {
      this.measureNow();
    });

    this.registry = {
      registerSource: (sourceId, registration) => {
        this.sources.set(sourceId, registration);
        this.syncObservers();
        this.scheduleMeasure();
        return () => {
          if (this.sources.get(sourceId) !== registration) return;
          this.sources.delete(sourceId);
          this.syncObservers();
          this.scheduleMeasure();
        };
      },
      notifyLayout: () => {
        this.syncObservers();
        this.scheduleMeasure();
      },
    };

    this.source = {
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => {
          this.listeners.delete(listener);
        };
      },
      getSnapshot: () => this.snapshot,
      formatClusterLabel: (items) => formatDiffCommentClusterLabel(this.translate, items, this.includeFilePath),
    };
  }

  private hasEntries(): boolean {
    for (const registration of this.sources.values()) {
      if (registration.entries.length > 0) return true;
    }
    return false;
  }

  private publish(next: readonly ScrollbarMarkerItem[]) {
    if (areScrollbarMarkerSnapshotsEqual(this.snapshot, next)) return;
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private disconnectObservers() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.boundContainer = null;
    this.observedChildren = [];
  }

  syncOptions(
    scrollRef: React.RefObject<HTMLElement | null>,
    enabled: boolean,
    includeFilePath: boolean,
    translate: TranslateFn,
  ) {
    const needsRemeasure = this.enabled !== enabled
      || this.includeFilePath !== includeFilePath
      || this.translate !== translate
      || this.scrollRef !== scrollRef;
    this.scrollRef = scrollRef;
    this.enabled = enabled;
    this.includeFilePath = includeFilePath;
    this.translate = translate;

    if (!enabled) {
      this.scheduler.cancel();
      this.disconnectObservers();
      return;
    }

    const observersChanged = this.syncObservers();
    if (needsRemeasure || observersChanged) {
      this.scheduleMeasure();
    }
  }

  syncObservers(): boolean {
    const container = this.scrollRef.current;
    if (!this.enabled || !container || !this.hasEntries()) {
      const hadContainer = this.boundContainer !== null;
      this.disconnectObservers();
      return hadContainer;
    }

    const children = Array.from(container.children);
    const sameTarget = container === this.boundContainer
      && children.length === this.observedChildren.length
      && children.every((child, index) => child === this.observedChildren[index]);
    if (sameTarget) return false;

    this.resizeObserver?.disconnect();
    this.boundContainer = container;
    this.observedChildren = children;
    if (!globalThis.ResizeObserver) return true;
    const observer = new ResizeObserver(() => {
      this.scheduleMeasure();
    });
    observer.observe(container);
    for (const child of children) {
      observer.observe(child);
    }
    this.resizeObserver = observer;
    return true;
  }

  scheduleMeasure() {
    if (!this.hasEntries()) {
      this.scheduler.cancel();
      this.publish(EMPTY_SCROLLBAR_MARKERS);
      return;
    }
    if (!this.enabled) return;
    this.scheduler.schedule();
  }

  private measureNow() {
    if (!this.enabled) return;
    const scrollRoot = this.scrollRef.current;
    if (!scrollRoot || !scrollRoot.isConnected) {
      this.publish(EMPTY_SCROLLBAR_MARKERS);
      return;
    }

    const scrollHeight = scrollRoot.scrollHeight;
    const clientHeight = scrollRoot.clientHeight;
    if (scrollHeight <= 0 || clientHeight <= 0 || scrollHeight - clientHeight <= 1) {
      this.publish(EMPTY_SCROLLBAR_MARKERS);
      return;
    }

    const mountedViewerFiles = new Set<string>();
    for (const registration of this.sources.values()) {
      if (registration.viewerFilePath) mountedViewerFiles.add(registration.viewerFilePath);
    }

    const scrollRootRect = scrollRoot.getBoundingClientRect();
    const next: ScrollbarMarkerItem[] = [];

    for (const registration of this.sources.values()) {
      for (const entry of registration.entries) {
        if (entry.fallbackForFile && mountedViewerFiles.has(entry.fallbackForFile)) continue;
        const top = entry.measureTop(scrollRoot, scrollRootRect);
        if (top === null || !Number.isFinite(top)) continue;
        const ratio = Math.max(0, Math.min(1, top / scrollHeight));
        next.push({
          id: entry.id,
          ratio,
          tone: diffCommentKindToTone(entry.kind),
          label: formatDiffCommentMarkerLabel(this.translate, entry, this.includeFilePath),
          lineNumber: entry.lineNumber,
          filePath: entry.filePath,
          onActivate: entry.jump,
        });
      }
    }

    this.publish(next.length > 0 ? next : EMPTY_SCROLLBAR_MARKERS);
  }

  dispose() {
    this.scheduler.cancel();
    this.disconnectObservers();
    this.sources.clear();
    this.listeners.clear();
  }
}

export function useDiffScrollbarMarkers(
  scrollRef: React.RefObject<HTMLElement | null>,
  { enabled = true, includeFilePath = false }: UseDiffScrollbarMarkersOptions = {},
): DiffScrollbarMarkersBinding {
  const { t } = useI18n();
  const [controller] = React.useState(() => new DiffScrollbarMarkersController(scrollRef, t));

  React.useLayoutEffect(() => {
    controller.syncOptions(scrollRef, enabled, includeFilePath, t);
  });

  React.useEffect(() => () => {
    controller.dispose();
  }, [controller]);

  return { registry: controller.registry, source: controller.source };
}

export function useRegisterDiffScrollbarMarkers(
  registry: DiffScrollbarMarkersRegistry | null,
  sourceId: string,
  entries: readonly DiffCommentMarkerSpec[],
  options: { enabled?: boolean; viewerFilePath?: string; layoutKey?: string | number | null } = {},
) {
  const { enabled = true, viewerFilePath, layoutKey } = options;

  React.useEffect(() => {
    if (!registry || !enabled || entries.length === 0) return;
    return registry.registerSource(sourceId, { viewerFilePath, entries });
  }, [enabled, entries, registry, sourceId, viewerFilePath]);

  React.useEffect(() => {
    if (!registry || !enabled || entries.length === 0) return;
    registry.notifyLayout();
  }, [enabled, entries.length, layoutKey, registry]);
}
