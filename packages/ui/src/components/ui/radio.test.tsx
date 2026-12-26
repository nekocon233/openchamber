import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/', width: 390, height: 844 });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  HTMLButtonElement: browser.HTMLButtonElement,
  Event: browser.Event,
  MouseEvent: browser.MouseEvent,
  KeyboardEvent: browser.KeyboardEvent,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const mobileCss = readFileSync(new URL('../../styles/mobile.css', import.meta.url), 'utf8');
const { Radio } = await import('./radio');

afterAll(() => {
  browser.close();
});

describe('Radio on touch viewports', () => {
  test('keeps both radio and deselectable modes out of the mobile 36px button floor', async () => {
    document.documentElement.classList.add('mobile-pointer');
    const style = document.createElement('style');
    style.textContent = mobileCss;
    document.head.append(style);

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <>
            <button type="button" aria-label="Regular button">Regular</button>
            <Radio checked={false} onChange={() => {}} ariaLabel="Standard radio" />
            <Radio checked={false} onChange={() => {}} ariaLabel="Deselectable radio" deselectable />
          </>,
        );
      });

      const regularButton = container.querySelector<HTMLElement>('button[aria-label="Regular button"]');
      const standardRadio = container.querySelector<HTMLElement>('button[aria-label="Standard radio"]');
      const deselectableRadio = container.querySelector<HTMLElement>('button[aria-label="Deselectable radio"]');
      expect(regularButton).not.toBeNull();
      expect(standardRadio).not.toBeNull();
      expect(deselectableRadio).not.toBeNull();

      // Confirm the touch-target stylesheet rule actually applies to plain buttons.
      expect(getComputedStyle(regularButton!).minHeight).toBe('36px');
      expect(getComputedStyle(regularButton!).minWidth).toBe('36px');

      expect(getComputedStyle(standardRadio!).minHeight).not.toBe('36px');
      expect(getComputedStyle(standardRadio!).minWidth).not.toBe('36px');

      expect(getComputedStyle(deselectableRadio!).minHeight).not.toBe('36px');
      expect(getComputedStyle(deselectableRadio!).minWidth).not.toBe('36px');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      style.remove();
      document.documentElement.classList.remove('mobile-pointer');
    }
  });
});

describe('Radio', () => {
  // The mobile touch-target floor exempts choice controls by role; a radio that
  // can be unselected has no radio role and is exempted by this class instead.
  test('names itself as a choice radio with and without the radio role', () => {
    for (const deselectable of [false, true]) {
      const markup = renderToStaticMarkup(<Radio checked={false} onChange={() => {}} deselectable={deselectable} />);
      expect(markup.includes('oc-choice-radio')).toBe(true);
      expect(markup.includes('role="radio"')).toBe(!deselectable);
    }
  });
});
