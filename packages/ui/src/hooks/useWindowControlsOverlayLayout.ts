import React from 'react';
import { isWebRuntime } from '@/lib/desktop';

type WindowControlsOverlayArea = {
  x: number;
  width: number;
  height: number;
};

type WindowControlsOverlayLike = {
  visible: boolean;
  getTitlebarAreaRect: () => WindowControlsOverlayArea;
  addEventListener?: (type: 'geometrychange', listener: () => void) => void;
  removeEventListener?: (type: 'geometrychange', listener: () => void) => void;
};

type NavigatorWithWindowControlsOverlay = Navigator & {
  windowControlsOverlay?: WindowControlsOverlayLike;
};

type WindowControlsOverlayGeometry = {
  active: boolean;
  leftInsetPx: number;
  rightInsetPx: number;
  titlebarHeightPx: number;
};

const INACTIVE_GEOMETRY: WindowControlsOverlayGeometry = {
  active: false,
  leftInsetPx: 0,
  rightInsetPx: 0,
  titlebarHeightPx: 0,
};

const clampPx = (value: number): string => {
  if (!Number.isFinite(value)) {
    return '0px';
  }
  return `${Math.max(0, Math.round(value))}px`;
};

const getWindowControlsOverlay = (): WindowControlsOverlayLike | undefined => {
  // SAFETY: Window Controls Overlay is a Chromium PWA extension on Navigator that is not in the standard DOM lib.
  return (globalThis.window?.navigator as NavigatorWithWindowControlsOverlay | undefined)?.windowControlsOverlay;
};

const getOverlayMediaQuery = (): MediaQueryList | null => (
  globalThis.window?.matchMedia?.('(display-mode: window-controls-overlay)') ?? null
);

const readWindowControlsOverlayGeometry = (): WindowControlsOverlayGeometry => {
  const win = globalThis.window;
  if (!win || !isWebRuntime()) {
    return INACTIVE_GEOMETRY;
  }

  const mediaQuery = getOverlayMediaQuery();
  const overlay = getWindowControlsOverlay();
  if (!overlay || !mediaQuery?.matches || !overlay.visible) {
    return INACTIVE_GEOMETRY;
  }

  const rect = overlay.getTitlebarAreaRect();
  const leftInsetPx = Math.max(0, Number(rect.x) || 0);
  const width = Math.max(0, Number(rect.width) || 0);
  const titlebarHeightPx = Math.max(0, Number(rect.height) || 0);
  const rightInsetPx = Math.max(0, win.innerWidth - (leftInsetPx + width));

  return {
    active: titlebarHeightPx > 0,
    leftInsetPx,
    rightInsetPx,
    titlebarHeightPx,
  };
};

const applyOverlayInsets = (root: HTMLElement, geometry: WindowControlsOverlayGeometry) => {
  root.style.setProperty('--oc-wco-left-inset', clampPx(geometry.leftInsetPx));
  root.style.setProperty('--oc-wco-right-inset', clampPx(geometry.rightInsetPx));
  root.style.setProperty('--oc-wco-titlebar-height', clampPx(geometry.titlebarHeightPx));
};

const attachOverlayListeners = (onChange: () => void): (() => void) => {
  const win = globalThis.window;
  if (!win || !isWebRuntime()) {
    return () => {};
  }

  const mediaQuery = getOverlayMediaQuery();
  const overlay = getWindowControlsOverlay();

  win.addEventListener('resize', onChange);
  win.addEventListener('focus', onChange);

  if (mediaQuery) {
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', onChange);
    } else if (mediaQuery.addListener) {
      mediaQuery.addListener(onChange);
    }
  }

  overlay?.addEventListener?.('geometrychange', onChange);

  return () => {
    win.removeEventListener('resize', onChange);
    win.removeEventListener('focus', onChange);

    if (mediaQuery) {
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', onChange);
      } else if (mediaQuery.removeListener) {
        mediaQuery.removeListener(onChange);
      }
    }

    overlay?.removeEventListener?.('geometrychange', onChange);
  };
};

const readWindowControlsOverlayActive = (): boolean => readWindowControlsOverlayGeometry().active;

export const useIsWindowControlsOverlayActive = (): boolean => (
  React.useSyncExternalStore(
    attachOverlayListeners,
    readWindowControlsOverlayActive,
    () => false,
  )
);

export const useWindowControlsOverlayLayout = () => {
  React.useEffect(() => {
    const win = globalThis.window;
    if (!win || !isWebRuntime()) {
      return;
    }

    const root = document.documentElement;
    const updateGeometry = () => {
      applyOverlayInsets(root, readWindowControlsOverlayGeometry());
    };

    updateGeometry();
    const detach = attachOverlayListeners(updateGeometry);

    return () => {
      detach();
      applyOverlayInsets(root, INACTIVE_GEOMETRY);
    };
  }, []);
};
