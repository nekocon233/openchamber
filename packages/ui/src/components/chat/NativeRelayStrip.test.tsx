import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { OpenCode } from '@opencode/client';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { I18nProvider } from '@/lib/i18n';
import { buildNativeProvider } from '@/lib/native-agents/providers';
import type { NativeRelaySnapshot } from '@/lib/native-agents/relay';
import { createTestNativeAgentsAPI, createTestRuntimeAPIs } from '@/lib/native-agents/test-utils/runtime';
import { opencodeClient } from '@/lib/opencode/client';
import type { Session } from '@/lib/opencode/model';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { NativeRelayStrip } from './NativeRelayStrip';

const SESSION_ID = 'ncv_11111111-1111-4111-8111-111111111111';
const DIRECTORY = '/repo';

const AGY = { model: { providerID: 'antigravity-native' as const, modelID: 'gemini-3.5-pro' }, variant: 'high', label: 'AGY' };
const CODEX = { model: { providerID: 'codex-native' as const, modelID: 'gpt-5.4' }, variant: 'high', label: 'Codex' };

const makeSession = (relay?: NativeRelaySnapshot): Session => ({
  id: SESSION_ID,
  projectID: 'proj',
  directory: DIRECTORY,
  title: 'Relay Session',
  cost: 0,
  time: { created: 1, updated: 2 },
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  metadata: relay ? { openchamber: { native: { kind: 'unified', backend: 'antigravity', revision: 1, historyRevision: 1, sourceSessionID: 'nag_1', switchReady: false, preparing: false, relay } } } : {},
});

describe('NativeRelayStrip', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;
  let childStores: ChildStoreManager;

  beforeEach(() => {
    windowInstance = new Window();
    Object.assign(globalThis, {
      window: windowInstance,
      document: windowInstance.document,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    childStores = new ChildStoreManager();
    useConfigStore.setState({
      providers: [
        buildNativeProvider('antigravity', [{ id: 'gemini-3.5-pro', name: 'Gemini 3.5 Pro', contextWindow: 1000000, outputLimit: 64000, efforts: ['low', 'high'], defaultEffort: 'high', fast: false, input: { image: true, pdf: true } }]),
        buildNativeProvider('codex', [{ id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200000, outputLimit: 64000, efforts: ['medium', 'high'], defaultEffort: 'high', fast: false, input: { image: true, pdf: false } }]),
      ],
    });
    useSessionUIStore.setState({
      currentSessionId: SESSION_ID,
      currentSessionDirectory: DIRECTORY,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    childStores.disposeAll();
    await windowInstance.happyDOM.close();
  });

  const mountWithRelay = async (relay: NativeRelaySnapshot, apiOverrides: Parameters<typeof createTestNativeAgentsAPI>[0] = {}) => {
    const child = childStores.ensureChild(DIRECTORY, { bootstrap: false });
    child.setState({ session: [makeSession(relay)] });
    const apis = createTestRuntimeAPIs(createTestNativeAgentsAPI(apiOverrides));
    const sdk = OpenCode.make({ baseUrl: 'http://localhost', fetch: async () => Response.json({}) });
    const syncRuntime: SyncRuntime = {
      childStores,
      messageLoader: new SessionMessageLoader(childStores, { sdk: opencodeClient, runtimeKey: 'local' }),
      runtimeKey: 'local',
      sdk,
      currentDirectory: { get: () => DIRECTORY, subscribe: () => () => {} },
    };
    await act(async () => {
      root.render(
        <RuntimeAPIContext.Provider value={apis}>
          <SyncRuntimeContext.Provider value={syncRuntime}>
            <I18nProvider>
              <NativeRelayStrip />
            </I18nProvider>
          </SyncRuntimeContext.Provider>
        </RuntimeAPIContext.Provider>,
      );
    });
  };

  test('renders running relay controls and invokes synthesize and stop endpoints', async () => {
    const calls: string[] = [];
    await mountWithRelay({
      runId: '22222222-2222-4222-8222-222222222222',
      status: 'relaying',
      round: 2,
      step: 3,
      activeIndex: 1,
      participants: [AGY, CODEX],
      consecutiveAgrees: 0,
      updatedAt: 100,
      revision: 3,
    }, {
      synthesizeRelay: async (id, dir) => {
        calls.push(`synthesize:${id}:${dir}`);
        return {
          runId: '22222222-2222-4222-8222-222222222222',
          status: 'synthesizing',
          round: 2,
          step: 4,
          activeIndex: 0,
          participants: [AGY, CODEX],
          consecutiveAgrees: 0,
          updatedAt: 200,
          revision: 4,
        };
      },
      stopRelay: async (id, dir) => {
        calls.push(`stop:${id}:${dir}`);
        return null;
      },
    });

    const strip = host.querySelector('[data-native-relay-strip="relaying"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain('Round 2');
    expect(strip?.textContent).toContain('Codex');

    const buttons = [...host.querySelectorAll('button')];
    const synthButton = buttons.find((btn) => btn.textContent?.includes('Synthesize now'));
    const stopButton = buttons.find((btn) => btn.textContent?.trim() === 'Stop');
    expect(synthButton).toBeDefined();
    expect(stopButton).toBeDefined();

    await act(async () => { synthButton?.click(); });
    await act(async () => { stopButton?.click(); });
    expect(calls).toEqual([`synthesize:${SESSION_ID}:${DIRECTORY}`, `stop:${SESSION_ID}:${DIRECTORY}`]);
  });

  test('renders execution controls when ready_to_execute and switches session to build mode', async () => {
    const executed: unknown[] = [];
    await mountWithRelay({
      runId: '33333333-3333-4333-8333-333333333333',
      status: 'ready_to_execute',
      round: 2,
      step: 5,
      activeIndex: 0,
      participants: [AGY, CODEX],
      consecutiveAgrees: 1,
      updatedAt: 500,
      revision: 5,
    }, {
      executeRelay: async (_id, request) => {
        executed.push(request);
        return { accepted: true, messageID: 'ncv_u_exec_1' };
      },
    });

    const strip = host.querySelector('[data-native-relay-strip="ready_to_execute"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain('Final plan ready');

    const execButton = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Execute plan'));
    expect(execButton).toBeDefined();
    await act(async () => { execButton?.click(); });

    expect(executed).toEqual([{ directory: DIRECTORY, model: AGY.model, variant: 'high' }]);
    expect(useConfigStore.getState().currentAgentName).toBe('build');
  });

  test('renders retry and skip buttons when failed', async () => {
    const actions: string[] = [];
    await mountWithRelay({
      runId: '44444444-4444-4444-8444-444444444444',
      status: 'failed',
      round: 1,
      step: 2,
      activeIndex: 1,
      participants: [AGY, CODEX],
      consecutiveAgrees: 0,
      error: 'Codex quota exceeded',
      updatedAt: 600,
      revision: 2,
    }, {
      resumeRelay: async (_id, request) => {
        actions.push(request.action ?? 'retry');
        return {
          runId: '44444444-4444-4444-8444-444444444444',
          status: 'relaying',
          round: 1,
          step: 3,
          activeIndex: 1,
          participants: [AGY, CODEX],
          consecutiveAgrees: 0,
          updatedAt: 700,
          revision: 3,
        };
      },
    });

    expect(host.textContent).toContain('Codex quota exceeded');
    const retryBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Retry turn'));
    const skipBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Skip and continue'));
    await act(async () => { retryBtn?.click(); });
    await act(async () => { skipBtn?.click(); });
    expect(actions).toEqual(['retry', 'skip']);
  });

  test('does not overwrite the active composer when switching sessions while executeRelay is in flight', async () => {
    let resolveExecute: (() => void) | undefined;
    useConfigStore.setState({
      currentProviderId: 'claude-native',
      currentModelId: 'claude-opus-4-6',
      currentAgentName: 'plan',
    });
    await mountWithRelay({
      runId: '55555555-5555-4555-8555-555555555555',
      status: 'ready_to_execute',
      round: 1,
      step: 3,
      activeIndex: 0,
      participants: [AGY, CODEX],
      consecutiveAgrees: 1,
      updatedAt: 800,
      revision: 3,
    }, {
      executeRelay: () => new Promise((resolve) => {
        resolveExecute = () => resolve({ accepted: true, messageID: 'ncv_u_exec_late' });
      }),
    });

    const execButton = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Execute plan'));
    await act(async () => { execButton?.click(); });
    useSessionUIStore.setState({ currentSessionId: 'ncv_99999999-9999-4999-8999-999999999999' });
    await act(async () => { resolveExecute?.(); });

    expect(useConfigStore.getState().currentProviderId).toBe('claude-native');
    expect(useConfigStore.getState().currentAgentName).toBe('plan');
  });
});
