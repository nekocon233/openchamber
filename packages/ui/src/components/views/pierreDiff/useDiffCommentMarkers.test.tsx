import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { VirtualizedFileDiff, Virtualizer, type FileDiff as PierreFileDiff, type FileDiffMetadata } from '@pierre/diffs';

import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { I18nProvider } from '@/lib/i18n';
import type { InlineCommentDraft } from '@/stores/useInlineCommentDraftStore';
import { toPierreAnnotationId, type ReviewLineItem } from '@/components/comments';
import {
  DiffScrollbarMarkersContext,
  useDiffScrollbarMarkers,
} from '@/hooks/useDiffScrollbarMarkers';
import { useDiffCommentMarkers } from './useDiffCommentMarkers';
import type { DiffAnnotation } from './types';

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];

  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  disconnect(): void {}
  observe(): void {}
  unobserve(): void {}

  trigger(): void {
    this.callback([], this);
  }
}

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

const PARTIAL_FILE_DIFF: FileDiffMetadata = {
  name: 'src/long.ts',
  prevName: 'src/long.ts',
  type: 'change',
  hunks: [
    {
      collapsedBefore: 0,
      additionStart: 10,
      additionCount: 15,
      additionLines: 15,
      additionLineIndex: 0,
      deletionStart: 10,
      deletionCount: 15,
      deletionLines: 15,
      deletionLineIndex: 0,
      hunkContent: [],
      hunkContext: undefined,
      hunkSpecs: '@@ -10,15 +10,15 @@',
      splitLineStart: 0,
      splitLineCount: 15,
      unifiedLineStart: 0,
      unifiedLineCount: 15,
      noEOFCRAdditions: false,
      noEOFCRDeletions: false,
    },
    {
      collapsedBefore: 200,
      additionStart: 300,
      additionCount: 20,
      additionLines: 20,
      additionLineIndex: 15,
      deletionStart: 300,
      deletionCount: 20,
      deletionLines: 20,
      deletionLineIndex: 15,
      hunkContent: [],
      hunkContext: undefined,
      hunkSpecs: '@@ -300,20 +300,20 @@',
      splitLineStart: 15,
      splitLineCount: 20,
      unifiedLineStart: 15,
      unifiedLineCount: 20,
      noEOFCRAdditions: false,
      noEOFCRDeletions: false,
    },
  ],
  splitLineCount: 35,
  unifiedLineCount: 35,
  additionLines: [],
  deletionLines: [],
  additionCharacterCount: 0,
  deletionCharacterCount: 0,
  isPartial: true,
};

describe('useDiffCommentMarkers', () => {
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
      Event: windowInstance.Event,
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

  test('measures virtualized off-screen comments, skips out-of-hunk partial comments, and cancels rAF jump on user wheel', async () => {
    const virtualizer = new Virtualizer();
    const virtualDiff = new VirtualizedFileDiff<DiffAnnotation>(undefined, virtualizer);
    virtualDiff.getLinePosition = (lineNumber) => (
      lineNumber === 310 ? { top: 1500, height: 24 } : lineNumber === 15 ? { top: 200, height: 24 } : undefined
    );

    const diffInstanceRef: React.RefObject<PierreFileDiff<DiffAnnotation> | null> = { current: virtualDiff };
    const diffContainerRef: React.RefObject<HTMLDivElement | null> = { current: null };
    const commentHostsRef: React.RefObject<Map<string, HTMLDivElement>> = { current: new Map() };
    const jumpCalls: Array<{ lineNumber: number; side: string }> = [];

    const draft: InlineCommentDraft = {
      id: 'local-1',
      sessionKey: 's1',
      source: 'diff',
      fileLabel: 'src/long.ts',
      startLine: 15,
      endLine: 15,
      side: 'modified',
      code: 'const a = 1;',
      language: 'ts',
      text: 'Check this',
      createdAt: 1,
    };
    const reviewItems: ReviewLineItem[] = [
      {
        id: 'thread-offscreen',
        kind: 'thread',
        lineNumber: 310,
        side: 'additions',
        thread: {
          id: 't1',
          path: 'src/long.ts',
          side: 'new',
          line: 310,
          startLine: null,
          resolved: false,
          canReply: true,
          canResolve: true,
          comments: [],
        },
      },
      {
        id: 'thread-outside-partial',
        kind: 'thread',
        lineNumber: 120,
        side: 'additions',
        thread: {
          id: 't2',
          path: 'src/long.ts',
          side: 'new',
          line: 120,
          startLine: null,
          resolved: false,
          canReply: true,
          canResolve: true,
          comments: [],
        },
      },
    ];

    const ConnectedHost = () => {
      const localHost = document.createElement('div');
      localHost.getBoundingClientRect = () => makeRect(180, 60);
      return localHost;
    };
    const mountedCommentHost = ConnectedHost();
    commentHostsRef.current.set(toPierreAnnotationId({ type: 'saved', draft }), mountedCommentHost);

    const ViewerProbe: React.FC = () => {
      useDiffCommentMarkers({
        enableComments: true,
        fileName: 'src/long.ts',
        fileDiff: PARTIAL_FILE_DIFF,
        fileDrafts: [draft],
        editingDraftId: null,
        reviewItems,
        diffInstanceRef,
        diffContainerRef,
        commentHostsRef,
        scrollToLine: ({ lineNumber, side }) => {
          jumpCalls.push({ lineNumber, side });
          return false;
        },
      });
      return <div ref={diffContainerRef} />;
    };

    const Harness: React.FC = () => {
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled: true, includeFilePath: false });
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source} data-diff-virtual-root>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            <ViewerProbe />
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><Harness /></I18nProvider>);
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
    if (diffContainerRef.current) {
      diffContainerRef.current.append(mountedCommentHost);
      diffContainerRef.current.getBoundingClientRect = () => makeRect(40, 1960);
    }

    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    const buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('data-marker-tone')).toBe('primary');
    expect(buttons[0].getAttribute('data-marker-ratio')).toBe('0.1020');
    expect(buttons[1].getAttribute('data-marker-tone')).toBe('info');
    expect(buttons[1].getAttribute('data-marker-ratio')).toBe('0.7760');

    await act(async () => {
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(jumpCalls).toEqual([{ lineNumber: 310, side: 'additions' }]);

    await flushFrames();
    expect(jumpCalls).toHaveLength(2);

    await act(async () => {
      scroller?.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    await flushFrames();
    expect(jumpCalls).toHaveLength(2);
  });

  test('stops retrying and scrolls the mounted annotation host into view for old-side unified context comments', async () => {
    const virtualizer = new Virtualizer();
    const virtualDiff = new VirtualizedFileDiff<DiffAnnotation>(undefined, virtualizer);
    virtualDiff.getLinePosition = (lineNumber, side) => (
      lineNumber === 305 && side === 'deletions' ? { top: 1400, height: 24 } : undefined
    );

    const diffInstanceRef: React.RefObject<PierreFileDiff<DiffAnnotation> | null> = { current: virtualDiff };
    const diffContainerRef: React.RefObject<HTMLDivElement | null> = { current: null };
    const commentHostsRef: React.RefObject<Map<string, HTMLDivElement>> = { current: new Map() };
    const jumpCalls: Array<{ lineNumber: number; side: string }> = [];
    let hostScrolledIntoView = 0;

    const reviewItems: ReviewLineItem[] = [
      {
        id: 'thread-old-context',
        kind: 'thread',
        lineNumber: 305,
        side: 'deletions',
        thread: {
          id: 't-old',
          path: 'src/long.ts',
          side: 'old',
          line: 305,
          startLine: null,
          resolved: false,
          canReply: true,
          canResolve: true,
          comments: [],
        },
      },
    ];

    const ViewerProbe: React.FC = () => {
      useDiffCommentMarkers({
        enableComments: true,
        fileName: 'src/long.ts',
        fileDiff: PARTIAL_FILE_DIFF,
        fileDrafts: [],
        editingDraftId: null,
        reviewItems,
        diffInstanceRef,
        diffContainerRef,
        commentHostsRef,
        scrollToLine: ({ lineNumber, side }) => {
          jumpCalls.push({ lineNumber, side });
          return false;
        },
      });
      return <div ref={diffContainerRef} />;
    };

    const Harness: React.FC = () => {
      const scrollRef = React.useRef<HTMLElement | null>(null);
      const { registry, source } = useDiffScrollbarMarkers(scrollRef, { enabled: true, includeFilePath: false });
      return (
        <ScrollableOverlay ref={scrollRef} disableHorizontal verticalMarkers={source} data-diff-virtual-root>
          <DiffScrollbarMarkersContext.Provider value={registry}>
            <ViewerProbe />
          </DiffScrollbarMarkersContext.Provider>
        </ScrollableOverlay>
      );
    };

    await act(async () => {
      root.render(<I18nProvider><Harness /></I18nProvider>);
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
    if (diffContainerRef.current) {
      diffContainerRef.current.getBoundingClientRect = () => makeRect(0, 2000);
    }
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    const button = host.querySelector('[data-overlay-scrollbar-marker]');
    expect(button).not.toBeNull();

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(jumpCalls).toEqual([{ lineNumber: 305, side: 'deletions' }]);

    const lateHost = document.createElement('div');
    lateHost.getBoundingClientRect = () => makeRect(120, 48);
    lateHost.scrollIntoView = () => {
      hostScrolledIntoView += 1;
    };
    diffContainerRef.current?.append(lateHost);
    commentHostsRef.current.set(toPierreAnnotationId({ type: 'review', id: 'thread-old-context' }), lateHost);

    await flushFrames();
    expect(hostScrolledIntoView).toBe(1);
    const callsAfterResolve = jumpCalls.length;
    await flushFrames();
    expect(jumpCalls.length).toBe(callsAfterResolve);
    expect(hostScrolledIntoView).toBe(1);
  });
});
