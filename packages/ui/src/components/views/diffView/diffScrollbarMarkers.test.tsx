import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { I18nProvider } from '@/lib/i18n';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import type { ChangeRequestReviewState } from '@/lib/source-control/types';
import type { PierreDiffViewerHandle } from '../PierreDiffViewer';
import {
  DiffScrollbarMarkersContext,
  useDiffScrollbarMarkers,
  useDiffScrollbarMarkersRegistry,
  type DiffCommentMarkerSpec,
  type DiffScrollbarMarkersRegistry,
} from '@/hooks/useDiffScrollbarMarkers';
import { useDiffViewStackedCommentMarkers } from './useDiffViewStackedCommentMarkers';
import type { FileEntry } from './types';

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];

  private readonly callback: ResizeObserverCallback;
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  observe(): void {}
  unobserve(): void {}

  trigger(): void {
    if (!this.disconnected) this.callback([], this);
  }
}

const useRegisterTestSource = (
  sourceId: string,
  entries: readonly DiffCommentMarkerSpec[],
  viewerFilePath?: string,
) => {
  const registry = useDiffScrollbarMarkersRegistry();
  React.useEffect(() => {
    if (!registry || entries.length === 0) return;
    return registry.registerSource(sourceId, { viewerFilePath, entries });
  }, [entries, registry, sourceId, viewerFilePath]);
};

const TestSource: React.FC<{
  sourceId: string;
  entries: readonly DiffCommentMarkerSpec[];
  viewerFilePath?: string;
}> = ({ sourceId, entries, viewerFilePath }) => {
  useRegisterTestSource(sourceId, entries, viewerFilePath);
  return null;
};

describe('useDiffScrollbarMarkers', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;
  let pendingFrames: Map<number, FrameRequestCallback>;
  let nextFrameId: number;
  const originals = new Map<string, PropertyDescriptor | undefined>();

  const flushFrames = async () => {
    await act(async () => {
      const frames = Array.from(pendingFrames.values());
      pendingFrames.clear();
      for (const callback of frames) callback(0);
    });
  };

  beforeEach(() => {
    windowInstance = new Window({ url: 'http://localhost' });
    pendingFrames = new Map();
    nextFrameId = 1;
    TestResizeObserver.instances = [];

    const globals = {
      window: windowInstance,
      document: windowInstance.document,
      navigator: windowInstance.navigator,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      PointerEvent: windowInstance.PointerEvent,
      MouseEvent: windowInstance.MouseEvent,
      ResizeObserver: TestResizeObserver,
      MutationObserver: windowInstance.MutationObserver,
      getComputedStyle: windowInstance.getComputedStyle.bind(windowInstance),
      IS_REACT_ACT_ENVIRONMENT: true,
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        const id = nextFrameId++;
        pendingFrames.set(id, callback);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        pendingFrames.delete(id);
      },
    };
    for (const [name, value] of Object.entries(globals)) {
      originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    windowInstance.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    originals.clear();
  });

  test('updates markers via external store without rerendering the host or siblings', async () => {
    let hostRenders = 0;
    let siblingCommits = 0;
    let latestRegistry: DiffScrollbarMarkersRegistry | null = null;
    const jumped: string[] = [];

    const Sibling = React.memo(() => {
      siblingCommits += 1;
      return <div>Static diff rows</div>;
    });

    const Harness: React.FC<{ enabled?: boolean; includeFilePath?: boolean; children?: React.ReactNode }> = ({
      enabled = true,
      includeFilePath = false,
      children,
    }) => {
      hostRenders += 1;
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled, includeFilePath });
      latestRegistry = registry;
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source}>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            <Sibling />
            {children}
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><Harness /></I18nProvider>);
    });
    const scroller = host.querySelector('.overlay-scrollbar-target');
    expect(scroller).not.toBeNull();
    if (scroller instanceof HTMLElement) {
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => 250 },
        scrollHeight: { configurable: true, get: () => 2000 },
        clientWidth: { configurable: true, get: () => 500 },
        scrollWidth: { configurable: true, get: () => 500 },
      });
    }
    await flushFrames();

    const rendersBeforeRegister = hostRenders;
    const siblingBeforeRegister = siblingCommits;

    expect(latestRegistry).not.toBeNull();
    let unregister: (() => void) | undefined;
    await act(async () => {
      unregister = latestRegistry?.registerSource('viewer-a', {
        viewerFilePath: 'src/a.ts',
        entries: [
          {
            id: 'thread-1',
            kind: 'review-thread',
            lineNumber: 120,
            filePath: 'src/a.ts',
            measureTop: () => 500,
            jump: () => jumped.push('thread-1'),
          },
          {
            id: 'draft-1',
            kind: 'review-draft',
            lineNumber: 340,
            filePath: 'src/a.ts',
            measureTop: () => 1500,
            jump: () => jumped.push('draft-1'),
          },
        ],
      });
    });
    await flushFrames();

    expect(hostRenders).toBe(rendersBeforeRegister);
    expect(siblingCommits).toBe(siblingBeforeRegister);

    const buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('data-marker-tone')).toBe('info');
    expect(buttons[0].getAttribute('data-marker-ratio')).toBe('0.2500');
    expect(buttons[0].getAttribute('aria-label')).toContain('120');
    expect(buttons[1].getAttribute('data-marker-tone')).toBe('warning');
    expect(buttons[1].getAttribute('data-marker-ratio')).toBe('0.7500');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(jumped).toEqual(['thread-1']);

    await act(async () => {
      unregister?.();
    });
    await flushFrames();
    expect(host.querySelectorAll('[data-overlay-scrollbar-marker]')).toHaveLength(0);
    expect(hostRenders).toBe(rendersBeforeRegister);
  });

  test('replaces stacked fallback markers atomically when a file viewer mounts and restores them on collapse', async () => {
    const jumped: string[] = [];
    const fallbackEntries: DiffCommentMarkerSpec[] = [
      {
        id: 'fallback:a:80',
        kind: 'review-thread',
        lineNumber: 80,
        filePath: 'src/app.ts',
        fallbackForFile: 'src/app.ts',
        measureTop: () => 200,
        jump: () => jumped.push('fallback'),
      },
    ];
    const mountedEntries: DiffCommentMarkerSpec[] = [
      {
        id: 'viewer:a:80',
        kind: 'review-thread',
        lineNumber: 80,
        filePath: 'src/app.ts',
        measureTop: () => 1600,
        jump: () => jumped.push('mounted'),
      },
    ];

    const Harness: React.FC<{ mounted: boolean; enabled?: boolean }> = ({ mounted, enabled = true }) => {
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled, includeFilePath: true });
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source}>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            <TestSource sourceId="stacked-fallbacks" entries={fallbackEntries} />
            {mounted ? <TestSource sourceId="viewer-app" viewerFilePath="src/app.ts" entries={mountedEntries} /> : null}
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><Harness mounted={false} /></I18nProvider>);
    });
    const scroller = host.querySelector('.overlay-scrollbar-target');
    if (scroller instanceof HTMLElement) {
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => 300 },
        scrollHeight: { configurable: true, get: () => 2000 },
        clientWidth: { configurable: true, get: () => 500 },
        scrollWidth: { configurable: true, get: () => 500 },
      });
    }
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    let buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-marker-ratio')).toBe('0.1000');
    expect(buttons[0].getAttribute('aria-label')).toContain('app.ts');
    expect(buttons[0].getAttribute('aria-label')).toContain('80');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(jumped).toEqual(['fallback']);

    await act(async () => {
      root.render(<I18nProvider><Harness mounted={true} /></I18nProvider>);
    });
    await flushFrames();

    buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-marker-ratio')).toBe('0.8000');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(jumped).toEqual(['fallback', 'mounted']);

    await act(async () => {
      root.render(<I18nProvider><Harness mounted={false} /></I18nProvider>);
    });
    await flushFrames();

    buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-marker-ratio')).toBe('0.1000');

    await act(async () => {
      root.render(<I18nProvider><Harness mounted={false} enabled={false} /></I18nProvider>);
    });
    await flushFrames();
    const activeObservers = TestResizeObserver.instances.filter((observer) => !observer.disconnected);
    expect(activeObservers.length).toBeLessThanOrEqual(2);
  });

  test('expands, reveals, and scrolls to a line when clicking a collapsed stacked file comment marker', async () => {
    const makeRect = (top: number, height: number, width = 500): DOMRect => ({
      top,
      left: 0,
      right: width,
      bottom: top + height,
      width,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });
    const expanded: string[] = [];
    const revealed: string[] = [];
    const scrolledFiles: string[] = [];
    const scrolledLines: Array<{ lineNumber: number; side: string }> = [];
    const viewersRef = { current: new Map<string, PierreDiffViewerHandle>() };
    const sectionRefs = { current: new Map<string, HTMLDivElement | null>() };
    const files: FileEntry[] = [
      { path: 'src/first.ts', index: '', working_dir: 'M', insertions: 10, deletions: 2, isNew: false },
      { path: 'src/second.ts', index: '', working_dir: 'M', insertions: 400, deletions: 20, isNew: false },
    ];
    const reviewState: ChangeRequestReviewState = {
      viewerIsAuthor: false,
      headSha: 'abc123',
      draft: {
        id: 'review-1',
        body: '',
        comments: [
          { id: 'draft-1', path: 'src/second.ts', side: 'new', line: 95, startLine: null, body: 'Pending check', author: null },
        ],
      },
      threads: [
        {
          id: 'thread-1',
          path: 'src/first.ts',
          side: 'old',
          line: 14,
          startLine: null,
          resolved: true,
          canReply: true,
          canResolve: true,
          comments: [],
        },
      ],
      viewerCommentedPaths: ['src/second.ts'],
      truncated: false,
    };

    const StackedHarness: React.FC = () => {
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled: true, includeFilePath: true });
      useDiffViewStackedCommentMarkers({
        enabled: true,
        registry,
        composerDirectory: '/repo',
        changedFiles: files,
        fileSectionRefs: sectionRefs,
        diffScrollRef: scrollRef,
        viewersRef,
        reviewState,
        commentOrigin: undefined,
        expandStackedFile: (path) => expanded.push(path),
        revealLargeFile: (path) => revealed.push(path),
        scrollToFile: (path) => {
          scrolledFiles.push(path);
          return true;
        },
      });
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source}>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            <div>
              {files.map((file) => (
                <div
                  key={file.path}
                  ref={(node) => {
                    sectionRefs.current.set(file.path, node);
                  }}
                >
                  {file.path}
                </div>
              ))}
            </div>
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><StackedHarness /></I18nProvider>);
    });

    const scroller = host.querySelector('.overlay-scrollbar-target');
    if (scroller instanceof HTMLElement) {
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => 250 },
        scrollHeight: { configurable: true, get: () => 2000 },
        clientWidth: { configurable: true, get: () => 500 },
        scrollWidth: { configurable: true, get: () => 500 },
      });
      scroller.getBoundingClientRect = () => makeRect(0, 250);
    }
    const firstSection = sectionRefs.current.get('src/first.ts');
    const secondSection = sectionRefs.current.get('src/second.ts');
    if (firstSection) firstSection.getBoundingClientRect = () => makeRect(200, 40);
    if (secondSection) secondSection.getBoundingClientRect = () => makeRect(1400, 40);

    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    const buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('data-marker-tone')).toBe('muted');
    expect(buttons[1].getAttribute('data-marker-tone')).toBe('warning');
    expect(buttons[1].getAttribute('aria-label')).toContain('second.ts');
    expect(buttons[1].getAttribute('aria-label')).toContain('95');

    await act(async () => {
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(expanded).toEqual(['src/second.ts']);
    expect(revealed).toEqual(['src/second.ts']);
    expect(scrolledFiles).toEqual(['src/second.ts']);

    let calls = 0;
    viewersRef.current.set('src/second.ts', {
      scrollToLine: ({ lineNumber, side }) => {
        calls += 1;
        scrolledLines.push({ lineNumber, side });
        return calls >= 2;
      },
      setFindHighlights: () => {},
    });

    await flushFrames();
    expect(scrolledLines).toEqual([{ lineNumber: 95, side: 'additions' }]);
    await flushFrames();
    expect(scrolledLines).toEqual([
      { lineNumber: 95, side: 'additions' },
      { lineNumber: 95, side: 'additions' },
    ]);
    await flushFrames();
    expect(scrolledLines).toHaveLength(2);
  });

  test('clears ghost markers when all comments are removed while hidden and the view becomes visible again', async () => {
    const entries: DiffCommentMarkerSpec[] = [
      {
        id: 'draft-hidden',
        kind: 'inline-draft',
        lineNumber: 42,
        filePath: 'src/a.ts',
        measureTop: () => 600,
        jump: () => {},
      },
    ];

    const Harness: React.FC<{ enabled: boolean; hasComments: boolean }> = ({ enabled, hasComments }) => {
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled, includeFilePath: false });
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source}>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            {hasComments ? <TestSource sourceId="viewer-a" viewerFilePath="src/a.ts" entries={entries} /> : null}
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><Harness enabled={true} hasComments={true} /></I18nProvider>);
    });
    const scroller = host.querySelector('.overlay-scrollbar-target');
    if (scroller instanceof HTMLElement) {
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => 250 },
        scrollHeight: { configurable: true, get: () => 2000 },
        clientWidth: { configurable: true, get: () => 500 },
        scrollWidth: { configurable: true, get: () => 500 },
      });
    }
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();
    expect(host.querySelectorAll('[data-overlay-scrollbar-marker]')).toHaveLength(1);

    await act(async () => {
      root.render(<I18nProvider><Harness enabled={false} hasComments={true} /></I18nProvider>);
    });
    await act(async () => {
      root.render(<I18nProvider><Harness enabled={false} hasComments={false} /></I18nProvider>);
    });
    await act(async () => {
      root.render(<I18nProvider><Harness enabled={true} hasComments={false} /></I18nProvider>);
    });
    await flushFrames();

    expect(host.querySelectorAll('[data-overlay-scrollbar-marker]')).toHaveLength(0);
  });
});
