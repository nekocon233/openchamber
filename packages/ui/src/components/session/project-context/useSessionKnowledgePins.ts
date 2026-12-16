import React from 'react';
import { create } from 'zustand';

import {
  fetchSessionKnowledgeSummary,
  setSessionProjectContextPin,
  type SessionProjectContextPins,
} from '@/lib/sessionKnowledgeApi';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useI18n } from '@/lib/i18n';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { fetchProjectContext, fetchProjectPlan } from '@/lib/projectContextApi';

const NO_PINS: SessionProjectContextPins = { notes: [], plans: [] };
const HUB_COPY_PREFIX = 'hub:knowledge:';
const ANY_HUB_COPY_PREFIX = /^hub:[^:]*:/;

const sessionKey = (directory: string | null, sessionId: string | null): string => `${getRuntimeKey()}\0${directory ?? ''}\0${sessionId ?? ''}`;

type SessionPinsEntry = { pins: SessionProjectContextPins; revision: number };

const usePinsStore = create<{ bySession: Record<string, SessionPinsEntry> }>(() => ({ bySession: {} }));

const revisionOf = (key: string): number => usePinsStore.getState().bySession[key]?.revision ?? 0;
const writePins = (key: string, pins: SessionProjectContextPins, revision: number) => {
  usePinsStore.setState((state) => ({ bySession: { ...state.bySession, [key]: { pins, revision } } }));
};

export const usePinAttachLabel = () => {
  const remote = useSessionUIStore((state) => !state.newSessionDraft.open && Boolean(nodeIdOfLocation(state.currentSessionDirectory)));
  const { t } = useI18n();
  return remote ? t('rightSidebar.contextNotesTodo.pin.copy') : t('rightSidebar.contextNotesTodo.pin.attach');
};

export const useSessionKnowledgePins = () => {
  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const currentSessionDirectory = useSessionUIStore((state) => state.currentSessionDirectory);
  const draftOpen = useSessionUIStore((state) => state.newSessionDraft.open);
  const draftPins = useSessionUIStore((state) => state.newSessionDraft.projectContextPins);
  const setDraftProjectContextPin = useSessionUIStore((state) => state.setDraftProjectContextPin);
  const key = sessionKey(currentSessionDirectory, currentSessionId);
  const copyPin = !draftOpen && Boolean(nodeIdOfLocation(currentSessionDirectory));

  React.useEffect(() => {
    if (draftOpen) return;
    let cancelled = false;
    const startedAt = revisionOf(key);
    void fetchSessionKnowledgeSummary(currentSessionDirectory, currentSessionId).then((summary) => {
      if (cancelled || revisionOf(key) !== startedAt) return;
      writePins(key, { notes: summary.notes.map((note) => note.id), plans: summary.plans.map((plan) => plan.id) }, startedAt);
    });
    return () => { cancelled = true; };
  }, [currentSessionDirectory, currentSessionId, draftOpen, key]);

  const storedPins = usePinsStore((state) => state.bySession[key]?.pins ?? NO_PINS);
  const pins = draftOpen ? draftPins ?? NO_PINS : storedPins;
  const pinnedNotes = React.useMemo(() => storedPinIds(pins.notes, copyPin), [copyPin, pins.notes]);
  const pinnedPlans = React.useMemo(() => storedPinIds(pins.plans, copyPin), [copyPin, pins.plans]);

  const togglePin = React.useCallback(async (kind: 'note' | 'plan', id: string, pinned: boolean) => {
    if (draftOpen) {
      setDraftProjectContextPin(kind, id, pinned);
      return true;
    }
    if (!currentSessionId || !currentSessionDirectory) return false;
    let copy: { title: string; body: string } | undefined;
    if (copyPin && pinned) {
      try {
        if (kind === 'plan') {
          const plan = await fetchProjectPlan(id);
          if (!plan) return false;
          copy = { title: plan.title, body: plan.body };
        } else {
          const note = (await fetchProjectContext()).notes.find((item) => item.id === id);
          if (!note) return false;
          copy = { title: '', body: note.body };
        }
      } catch { return false; }
    }
    const storedId = pinned || !copyPin ? `${copyPin ? HUB_COPY_PREFIX : ''}${id}` : (kind === 'plan' ? pinnedPlans : pinnedNotes).get(id) ?? HUB_COPY_PREFIX + id;
    const next = await setSessionProjectContextPin(currentSessionDirectory, currentSessionId, kind, storedId, pinned, copy);
    if (!next) return false;
    writePins(key, next, revisionOf(key) + 1);
    return true;
  }, [copyPin, currentSessionDirectory, currentSessionId, draftOpen, key, pinnedNotes, pinnedPlans, setDraftProjectContextPin]);

  const pinnedNoteIds = React.useMemo(() => new Set(pinnedNotes.keys()), [pinnedNotes]);
  const pinnedPlanIds = React.useMemo(() => new Set(pinnedPlans.keys()), [pinnedPlans]);
  return { pinnedNoteIds, pinnedPlanIds, togglePin, copyPin };
};

const storedPinIds = (ids: string[], hubCopies: boolean): ReadonlyMap<string, string> => new Map(hubCopies
  ? ids.flatMap((id) => {
    const prefix = ANY_HUB_COPY_PREFIX.exec(id)?.[0];
    return prefix ? [[id.slice(prefix.length), id] as const] : [];
  })
  : ids.map((id) => [id, id] as const));
