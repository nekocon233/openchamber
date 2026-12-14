import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { I18nProvider } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';

import { TranscriptDisplaySettings } from './TranscriptDisplaySettings';

describe('TranscriptDisplaySettings', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;
  let initialConciseTranscript: boolean;
  let initialTranscriptFileChangesOnly: boolean;
  let initialTranscriptHideFileOperations: boolean;
  let globalDescriptors: Map<string, PropertyDescriptor | undefined>;

  const globalNames = [
    'window',
    'document',
    'HTMLElement',
    'Element',
    'Node',
    'Event',
    'CustomEvent',
    'localStorage',
    'sessionStorage',
    'IS_REACT_ACT_ENVIRONMENT',
  ];

  beforeEach(() => {
    windowInstance = new Window();
    const current = useUIStore.getState();
    initialConciseTranscript = current.conciseTranscript;
    initialTranscriptFileChangesOnly = current.transcriptFileChangesOnly;
    initialTranscriptHideFileOperations = current.transcriptHideFileOperations;
    useUIStore.setState({
      conciseTranscript: true,
      transcriptFileChangesOnly: true,
      transcriptHideFileOperations: false,
    });
    globalDescriptors = new Map(globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.assign(globalThis, {
      window: windowInstance,
      document: windowInstance.document,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      Event: windowInstance.Event,
      CustomEvent: windowInstance.CustomEvent,
      localStorage: windowInstance.localStorage,
      sessionStorage: windowInstance.sessionStorage,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      useUIStore.setState({
        conciseTranscript: initialConciseTranscript,
        transcriptFileChangesOnly: initialTranscriptFileChangesOnly,
        transcriptHideFileOperations: initialTranscriptHideFileOperations,
      });
      windowInstance.close();
      for (const [name, descriptor] of globalDescriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  test('places hide file operations flush under hide routine tool calls and follows parent disable state', async () => {
    await act(async () => root.render(
      <ThemeSystemProvider>
        <I18nProvider>
          <TranscriptDisplaySettings />
        </I18nProvider>
      </ThemeSystemProvider>,
    ));

    const hideFileRow = host.querySelector<HTMLElement>('[data-settings-item="chat.transcript-hide-file-operations"]');
    expect(hideFileRow).not.toBeNull();
    expect(hideFileRow?.className).not.toContain('ps-6');
    expect(hideFileRow?.getAttribute('aria-pressed')).toBe('false');
    expect(hideFileRow?.getAttribute('aria-disabled')).toBeNull();

    await act(async () => {
      hideFileRow?.click();
    });
    expect(useUIStore.getState().transcriptHideFileOperations).toBe(true);
    expect(hideFileRow?.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      useUIStore.setState({ transcriptFileChangesOnly: false });
    });
    expect(hideFileRow?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => {
      hideFileRow?.click();
    });
    expect(useUIStore.getState().transcriptHideFileOperations).toBe(true);

    await act(async () => {
      useUIStore.setState({ transcriptFileChangesOnly: true, conciseTranscript: false });
    });
    expect(hideFileRow?.getAttribute('aria-disabled')).toBe('true');
  });
});
