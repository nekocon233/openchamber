import { beforeEach, describe, expect, test } from 'bun:test';

import {
  formatRelayTriggerSummary,
  isNativeRelayProviderId,
  nativeRelayScopeKey,
  readNativeRelaySnapshot,
  readNativeRelayTurnMeta,
  useNativeRelaySelectionStore,
} from './relay';

const AGY = { model: { providerID: 'antigravity-native' as const, modelID: 'gemini-3.5-pro' }, variant: 'high', label: 'Gemini' };
const CODEX = { model: { providerID: 'codex-native' as const, modelID: 'gpt-5.4' }, variant: 'high', label: 'GPT-5.4' };
const CLAUDE = { model: { providerID: 'claude-native' as const, modelID: 'claude-opus-4-6' }, variant: 'high', label: 'Opus' };

describe('native relay selection store and helpers', () => {
  beforeEach(() => {
    useNativeRelaySelectionStore.setState({ byScope: {} });
  });

  test('limits first-version multi-select eligibility to AGY, Codex, and Claude native providers', () => {
    expect(isNativeRelayProviderId('antigravity-native')).toBe(true);
    expect(isNativeRelayProviderId('codex-native')).toBe(true);
    expect(isNativeRelayProviderId('claude-native')).toBe(true);
    expect(isNativeRelayProviderId('deepseek-native')).toBe(false);
    expect(isNativeRelayProviderId('openai')).toBe(false);
  });

  test('toggles, deduplicates, updates effort, removes, and migrates participants across scopes', () => {
    const store = useNativeRelaySelectionStore.getState();
    const draftScope = nativeRelayScopeKey('local', null, 42, '/repo')!;
    const sessionScope = nativeRelayScopeKey('local', 'ncv_11111111-1111-4111-8111-111111111111', undefined, '/repo')!;

    store.setParticipants(draftScope, [AGY, CODEX, AGY]);
    expect(useNativeRelaySelectionStore.getState().byScope[draftScope]).toEqual([AGY, CODEX]);

    store.toggleParticipant(draftScope, CLAUDE);
    expect(useNativeRelaySelectionStore.getState().byScope[draftScope]).toEqual([AGY, CODEX, CLAUDE]);

    store.updateParticipantVariant(draftScope, 1, 'medium');
    expect(useNativeRelaySelectionStore.getState().byScope[draftScope]?.[1]?.variant).toBe('medium');

    store.migrateScope(draftScope, sessionScope);
    expect(useNativeRelaySelectionStore.getState().byScope[draftScope]).toBeUndefined();
    expect(useNativeRelaySelectionStore.getState().byScope[sessionScope]?.length).toBe(3);

    store.removeParticipant(sessionScope, 2);
    expect(useNativeRelaySelectionStore.getState().byScope[sessionScope]?.length).toBe(2);
    expect(formatRelayTriggerSummary(
      useNativeRelaySelectionStore.getState().byScope[sessionScope] ?? [],
      (count) => `${count} models relay`,
    )).toBe('AGY + Codex');

    store.clearScope(sessionScope);
    expect(useNativeRelaySelectionStore.getState().byScope[sessionScope]).toBeUndefined();
  });

  test('parses session relay snapshots and user relay turn metadata safely', () => {
    const snapshot = readNativeRelaySnapshot({
      openchamber: {
        native: {
          relay: {
            runId: '22222222-2222-4222-8222-222222222222',
            status: 'relaying',
            round: 2,
            step: 3,
            activeIndex: 1,
            participants: [AGY, CODEX],
            consecutiveAgrees: 0,
            updatedAt: 1000,
            revision: 4,
          },
        },
      },
    });
    expect(snapshot?.status).toBe('relaying');
    expect(snapshot?.round).toBe(2);
    expect(readNativeRelaySnapshot({})).toBeNull();

    const meta = readNativeRelayTurnMeta({
      role: 'user',
      metadata: {
        openchamber: {
          nativeRelay: {
            runId: '22222222-2222-4222-8222-222222222222',
            round: 2,
            step: 3,
            stage: 'relaying',
            toLabel: 'Codex',
            providerID: 'codex-native',
            modelID: 'gpt-5.4',
          },
        },
      },
    });
    expect(meta?.stage).toBe('relaying');
    expect(meta?.toLabel).toBe('Codex');
    expect(readNativeRelayTurnMeta({ role: 'assistant', metadata: {} })).toBeNull();
  });
});
