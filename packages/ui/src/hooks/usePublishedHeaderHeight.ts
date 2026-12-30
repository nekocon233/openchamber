import React from 'react';

type PublishedHeaderHeightOptions = {
  headerRef: React.RefObject<HTMLElement | null>;
  hidden: boolean;
  recheckKey: string;
};

export const usePublishedHeaderHeight = ({ headerRef, hidden, recheckKey }: PublishedHeaderHeightOptions) => {
  const publishedHeaderHeightRef = React.useRef<number | null>(null);

  const publishHeaderHeight = React.useCallback((height: number | undefined, allowZero = false) => {
    const doc = globalThis.document;
    if (!doc) {
      return;
    }
    if (height === undefined || !Number.isFinite(height) || (allowZero ? height < 0 : height <= 0) || height === publishedHeaderHeightRef.current) {
      return;
    }
    publishedHeaderHeightRef.current = height;
    doc.documentElement.style.setProperty('--oc-header-height', `${height}px`);
  }, []);

  const updateHeaderHeight = React.useCallback(() => {
    const doc = globalThis.document;
    if (!doc) {
      return;
    }
    if (hidden) {
      publishHeaderHeight(0, true);
      return;
    }
    const measured = headerRef.current?.getBoundingClientRect().height;
    if (measured && measured > 0) {
      publishHeaderHeight(measured);
    } else if (publishedHeaderHeightRef.current === 0) {
      publishedHeaderHeightRef.current = null;
      doc.documentElement.style.removeProperty('--oc-header-height');
    }
  }, [headerRef, hidden, publishHeaderHeight]);

  React.useLayoutEffect(() => {
    updateHeaderHeight();
  }, [recheckKey, updateHeaderHeight]);

  React.useEffect(() => {
    const win = globalThis.window;
    if (!win) {
      return;
    }

    const node = headerRef.current;
    const Observer = globalThis.ResizeObserver;
    if (!node || !Observer) {
      return;
    }

    const observer = new Observer((entries) => {
      const entry = entries[entries.length - 1];
      publishHeaderHeight(entry?.borderBoxSize?.[0]?.blockSize ?? entry?.target.getBoundingClientRect().height);
    });

    observer.observe(node);
    win.addEventListener('resize', updateHeaderHeight);
    win.addEventListener('orientationchange', updateHeaderHeight);

    return () => {
      observer.disconnect();
      win.removeEventListener('resize', updateHeaderHeight);
      win.removeEventListener('orientationchange', updateHeaderHeight);
    };
  }, [headerRef, publishHeaderHeight, recheckKey, updateHeaderHeight]);
};
