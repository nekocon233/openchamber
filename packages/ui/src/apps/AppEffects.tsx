import React from 'react';
import { FieldDictationHost } from '@/components/dictation/FieldDictationHost';
import { ThemeStateAttributes } from '@/lib/theme/ThemeStateAttributes';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useMouseHistoryButtons } from '@/hooks/useMouseHistoryButtons';
import { usePwaManifestSync } from '@/hooks/usePwaManifestSync';
import { useQueuedMessageAutoSend } from '@/hooks/useQueuedMessageAutoSend';
import { useSessionAutoCleanup } from '@/hooks/useSessionAutoCleanup';
import { useSettingsFileSync } from '@/hooks/useSettingsFileSync';
import { useMergedWorktreeCleanup } from '@/hooks/useMergedWorktreeCleanup';
import { useWindowControlsOverlayLayout } from '@/hooks/useWindowControlsOverlayLayout';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { usePartLoadFailedNotice } from '@/hooks/usePartLoadFailedNotice';
import { setOptimisticRefs } from '@/sync/session-actions';
import { markSessionViewed } from '@/sync/notification-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { setExternallyViewedSession } from '@/sync/sync-context';
import { useSync } from '@/sync/use-sync';
import { isServerOwnedMessageQueue } from '@/stores/messageQueueStore';
import { useAccountStoreConnection } from '@/hooks/useAccountStoreConnection';

const MINI_CHAT_PRESENCE_CHANNEL = 'openchamber:mini-chat-presence';

type MiniChatPresenceMessage = {
  type?: string;
  sessionId?: string;
  directory?: string;
  viewed?: boolean;
};

const SyncOptimisticBridge: React.FC = () => {
  const sync = useSync();
  const addRef = React.useRef(sync.optimistic.add);
  const removeRef = React.useRef(sync.optimistic.remove);
  const confirmRef = React.useRef(sync.optimistic.confirm);
  const admitRef = React.useRef(sync.optimistic.admit);
  addRef.current = sync.optimistic.add;
  removeRef.current = sync.optimistic.remove;
  confirmRef.current = sync.optimistic.confirm;
  admitRef.current = sync.optimistic.admit;

  React.useEffect(() => {
    setOptimisticRefs(
      (input) => addRef.current(input),
      (input) => removeRef.current(input),
      (input) => confirmRef.current(input),
      (input) => admitRef.current(input),
    );
  }, []);

  return null;
};

const MiniChatPresenceBridge: React.FC = () => {
  React.useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;

    const channel = new BroadcastChannel(MINI_CHAT_PRESENCE_CHANNEL);
    channel.onmessage = (event) => {
      const data = event.data as MiniChatPresenceMessage | null;
      if (data?.type !== 'mini-chat-session-presence' || !data.sessionId || !data.directory) {
        return;
      }

      const viewed = data.viewed !== false;
      setExternallyViewedSession(data.directory, data.sessionId, viewed);
      if (viewed) {
        markSessionViewed(data.sessionId, data.directory);
      }
    };

    return () => channel.close();
  }, []);

  return null;
};

const PersistedSessionRestoreBridge: React.FC = () => {
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const pendingValidation = useSessionUIStore((state) => state.restoredSessionPendingValidation);
  // `hasLoaded` is the "a complete global snapshot has arrived for this runtime"
  // authority: a partial page or an error snapshot must not decide the fate of
  // a session restored from storage.
  const hasAuthoritativeSnapshot = useGlobalSessionsStore((state) => state.hasLoaded);
  const authoritativeSession = useGlobalSessionsStore(React.useCallback(
    (state) => {
      const session = pendingValidation && sessionId ? state.entityById.get(sessionId) : null;
      return session && !session.time?.archived ? session : null;
    },
    [pendingValidation, sessionId],
  ));

  React.useEffect(() => {
    if (!pendingValidation || !sessionId || !hasAuthoritativeSnapshot) return;
    useSessionUIStore.getState().reconcileRestoredSession(authoritativeSession);
  }, [authoritativeSession, hasAuthoritativeSnapshot, pendingValidation, sessionId]);

  return null;
};

export function SyncRuntimeEffects({ backgroundWorkEnabled }: {
  backgroundWorkEnabled: boolean;
}) {
  useSessionAutoCleanup({ enabled: backgroundWorkEnabled });
  useSettingsFileSync();
  useQueuedMessageAutoSend(backgroundWorkEnabled && !isServerOwnedMessageQueue());

  return <SyncOptimisticBridge />;
}

export function SyncAppEffects({ backgroundWorkEnabled }: {
  backgroundWorkEnabled: boolean;
}) {
  usePwaManifestSync();
  useWindowControlsOverlayLayout();
  useKeyboardShortcuts();
  useMouseHistoryButtons();
  useMergedWorktreeCleanup({ enabled: backgroundWorkEnabled });
  useAccountStoreConnection();
  usePartLoadFailedNotice();

  return (
    <>
      <SyncRuntimeEffects backgroundWorkEnabled={backgroundWorkEnabled} />
      <PersistedSessionRestoreBridge />
      <MiniChatPresenceBridge />
      <FieldDictationHost />
      <ThemeStateAttributes />
    </>
  );
}
