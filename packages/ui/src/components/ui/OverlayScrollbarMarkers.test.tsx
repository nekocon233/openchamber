import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { ScrollableOverlay } from './ScrollableOverlay';
import {
  clusterScrollbarMarkers,
  type ScrollbarMarkerItem,
  type ScrollbarMarkersSource,
} from './scrollbarMarkers';
import { useUIStore } from '@/stores/useUIStore';

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];

  private readonly callback: ResizeObserverCallback;
  disconnectCount = 0;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    TestResizeObserver.instances.push(this);
  }

  disconnect(): void {
    this.disconnectCount += 1;
  }

  observe(): void {}
  unobserve(): void {}

  trigger(): void {
    this.callback([], this);
  }
}

const createMarkerSource = (
  initial: readonly ScrollbarMarkerItem[],
  formatClusterLabel?: (items: readonly ScrollbarMarkerItem[]) => string,
) => {
  let current = initial;
  const listeners = new Set<() => void>();
  const source: ScrollbarMarkersSource = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => current,
    formatClusterLabel,
  };
  return {
    source,
    set(next: readonly ScrollbarMarkerItem[]) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
};

describe('clusterScrollbarMarkers', () => {
  test('orders by ratio, clusters nearby markers, and picks highest priority tone', () => {
    const items: ScrollbarMarkerItem[] = [
      { id: 'resolved', ratio: 0.2, tone: 'muted', label: 'Resolved' },
      { id: 'pending', ratio: 0.205, tone: 'warning', label: 'Pending' },
      { id: 'active', ratio: 0.208, tone: 'info', label: 'Active' },
      { id: 'far', ratio: 0.85, tone: 'primary', label: 'Local' },
      { id: 'invalid', ratio: Number.NaN, tone: 'warning', label: 'Broken' },
      { id: 'clamped', ratio: 1.5, tone: 'info', label: 'End' },
    ];

    const clusters = clusterScrollbarMarkers(items, 500, 10);
    expect(clusters).toHaveLength(3);
    expect(clusters[0].tone).toBe('warning');
    expect(clusters[0].items.map((item) => item.id)).toEqual(['resolved', 'pending', 'active']);
    expect(clusters[0].ratio).toBeCloseTo(0.204, 3);
    expect(clusters[1].items.map((item) => item.id)).toEqual(['far']);
    expect(clusters[2].items.map((item) => item.id)).toEqual(['clamped']);
    expect(clusters[2].ratio).toBe(1);
  });
});

describe('OverlayScrollbarMarkers in ScrollableOverlay', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;
  let clientHeight: number;
  let scrollHeight: number;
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

  const attachScrollerGeometry = () => {
    const scroller = host.querySelector('.overlay-scrollbar-target');
    if (!(scroller instanceof HTMLElement)) return null;
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientWidth: { configurable: true, get: () => 400 },
      scrollWidth: { configurable: true, get: () => 400 },
    });
    return scroller;
  };

  beforeEach(() => {
    useUIStore.getState().setAlwaysShowScrollbars(false);
    windowInstance = new Window({ url: 'http://localhost' });
    pendingFrames = new Map();
    nextFrameId = 1;
    clientHeight = 200;
    scrollHeight = 1000;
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

  test('stays visible when scrollbar thumb fades out and paints after .overlay-scrollbar so ticks stay clickable over the thumb', async () => {
    const activated: string[] = [];
    const store = createMarkerSource([
      { id: 'c1', ratio: 0.25, tone: 'info', label: 'Line 25 comment', onActivate: () => activated.push('c1') },
      { id: 'c2', ratio: 0.75, tone: 'warning', label: 'Line 75 pending', onActivate: () => activated.push('c2') },
    ]);

    await act(async () => {
      root.render(
        <ScrollableOverlay disableHorizontal verticalMarkers={store.source} verticalTrackStart={12}>
          <div>Diff content</div>
        </ScrollableOverlay>,
      );
    });
    attachScrollerGeometry();
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    const wrapper = host.querySelector('.overlay-scrollbar-wrapper');
    const markersRail = host.querySelector('[data-overlay-scrollbar-markers]');
    const overlayScrollbar = host.querySelector('.overlay-scrollbar');
    expect(markersRail).not.toBeNull();
    expect(overlayScrollbar).not.toBeNull();
    expect(overlayScrollbar?.getAttribute('data-visible')).toBe('false');
    if (wrapper && markersRail && overlayScrollbar) {
      const children = Array.from(wrapper.children);
      expect(children.indexOf(markersRail)).toBeGreaterThan(children.indexOf(overlayScrollbar));
    }
    expect(markersRail instanceof HTMLElement ? markersRail.style.top : '').toBe('20px');

    const buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('data-marker-tone')).toBe('info');
    expect(buttons[0].getAttribute('aria-label')).toBe('Line 25 comment');
    expect(buttons[1].getAttribute('data-marker-tone')).toBe('warning');

    await act(async () => {
      buttons[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(activated).toEqual(['c2']);
  });

  test('hides when content fits in viewport and reappears when content overflows', async () => {
    scrollHeight = 180;
    const store = createMarkerSource([
      { id: 'c1', ratio: 0.5, tone: 'primary', label: 'Line 10 comment' },
    ]);

    await act(async () => {
      root.render(
        <ScrollableOverlay disableHorizontal verticalMarkers={store.source}>
          <div>Short diff</div>
        </ScrollableOverlay>,
      );
    });
    attachScrollerGeometry();
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    expect(host.querySelector('[data-overlay-scrollbar-markers]')).toBeNull();

    scrollHeight = 900;
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    expect(host.querySelectorAll('[data-overlay-scrollbar-marker]')).toHaveLength(1);
  });

  test('cycles through clustered markers on repeated clicks', async () => {
    const activated: string[] = [];
    const store = createMarkerSource(
      [
        { id: 'a', ratio: 0.4, tone: 'muted', label: 'First', onActivate: () => activated.push('a') },
        { id: 'b', ratio: 0.41, tone: 'warning', label: 'Second', onActivate: () => activated.push('b') },
      ],
      (items) => `${items.length} comments`,
    );

    await act(async () => {
      root.render(
        <ScrollableOverlay disableHorizontal verticalMarkers={store.source}>
          <div>Diff</div>
        </ScrollableOverlay>,
      );
    });
    attachScrollerGeometry();
    await act(async () => {
      for (const observer of TestResizeObserver.instances) observer.trigger();
    });
    await flushFrames();

    const buttons = Array.from(host.querySelectorAll('[data-overlay-scrollbar-marker]'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('data-marker-tone')).toBe('warning');
    expect(buttons[0].getAttribute('data-marker-count')).toBe('2');
    expect(buttons[0].getAttribute('aria-label')).toBe('2 comments');

    await act(async () => {
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
      buttons[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(activated).toEqual(['a', 'b', 'a']);
  });

  test('updates forwarded ref when useScrollShadow toggles', async () => {
    const forwardedRef = React.createRef<HTMLElement>();
    await act(async () => {
      root.render(
        <ScrollableOverlay ref={forwardedRef} useScrollShadow={false}>
          <div>Office preview</div>
        </ScrollableOverlay>,
      );
    });
    const firstNode = forwardedRef.current;
    expect(firstNode).not.toBeNull();
    expect(firstNode?.isConnected).toBe(true);

    await act(async () => {
      root.render(
        <ScrollableOverlay ref={forwardedRef} useScrollShadow={true}>
          <div>Code diff</div>
        </ScrollableOverlay>,
      );
    });
    const secondNode = forwardedRef.current;
    expect(secondNode).not.toBeNull();
    expect(secondNode).not.toBe(firstNode);
    expect(secondNode?.isConnected).toBe(true);
  });
});
