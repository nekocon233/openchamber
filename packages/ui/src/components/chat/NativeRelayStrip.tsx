import React, { memo } from 'react';

import { Icon } from '@/components/icon/Icon';
import { NativeAgentModelPicker } from '@/components/model-picker/NativeAgentModelPicker';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Spinner } from '@/components/ui/spinner';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { NativeRelayExecuteRequest } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import type { NativeAgentModel } from '@/lib/native-agents/combinations';
import { isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import {
  formatRelayParticipantLabel,
  isNativeRelayRunning,
  nativeRelayScopeKey,
  readNativeRelaySnapshot,
  useNativeRelaySelectionStore,
} from '@/lib/native-agents/relay';
import type { Session } from '@/lib/opencode/model';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionSelector } from '@/sync/sync-context';
import { cn } from '@/lib/utils';
import { useChatSessionSelection } from './chatColumnSession';

const selectMetadata = (session: Session | undefined) => session?.metadata;

export const NativeRelayStrip = memo(() => {
  const { t } = useI18n();
  const runtime = useRuntimeAPIs();
  const { sessionId, directory } = useChatSessionSelection();
  const metadata = useSessionSelector(
    sessionId && isUnifiedNativeSessionId(sessionId) ? sessionId : undefined,
    directory ?? undefined,
    selectMetadata,
  );
  const snapshot = readNativeRelaySnapshot(metadata);
  const [busyAction, setBusyAction] = React.useState<'synthesize' | 'stop' | 'resume' | 'skip' | 'execute' | 'dismiss' | null>(null);
  const [expandedState, setExpandedState] = React.useState<{ runId: string; open: boolean } | null>(null);
  const [pickedExecution, setPickedExecution] = React.useState<{ runId: string; model: NativeAgentModel | null } | null>(null);

  const primaryParticipant = snapshot?.participants[0] ?? null;
  const defaultExecutionModel: NativeAgentModel | null = primaryParticipant
    ? (primaryParticipant.variant
      ? { model: primaryParticipant.model, variant: primaryParticipant.variant }
      : { model: primaryParticipant.model })
    : null;
  const executionModel = snapshot && pickedExecution?.runId === snapshot.runId
    ? pickedExecution.model
    : defaultExecutionModel;
  const expandedReason = Boolean(snapshot && expandedState?.runId === snapshot.runId && expandedState.open);

  if (!sessionId || !directory || !isUnifiedNativeSessionId(sessionId) || !snapshot || !runtime.nativeAgents.supported) {
    return null;
  }
  const { nativeAgents } = runtime;

  const activeParticipant = snapshot.participants[snapshot.activeIndex] ?? snapshot.participants[0];
  const activeModelLabel = activeParticipant ? formatRelayParticipantLabel(activeParticipant) : '';
  const running = isNativeRelayRunning(snapshot.status);

  const runAction = async (
    action: 'synthesize' | 'stop' | 'resume' | 'skip' | 'execute' | 'dismiss',
    work: () => Promise<void>,
    errorKey:
      | 'chat.nativeRelay.toast.synthesizeFailed'
      | 'chat.nativeRelay.toast.stopFailed'
      | 'chat.nativeRelay.toast.resumeFailed'
      | 'chat.nativeRelay.toast.executeFailed'
      | 'chat.nativeRelay.toast.dismissFailed',
  ) => {
    if (busyAction) return;
    setBusyAction(action);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(errorKey));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSynthesize = () => {
    void runAction('synthesize', async () => {
      await nativeAgents.synthesizeRelay(sessionId, directory);
    }, 'chat.nativeRelay.toast.synthesizeFailed');
  };

  const handleStop = () => {
    const capturedRuntimeKey = getRuntimeKey();
    const capturedSessionId = sessionId;
    const capturedDirectory = directory;
    void runAction('stop', async () => {
      await nativeAgents.stopRelay(capturedSessionId, capturedDirectory);
      const scopeKey = nativeRelayScopeKey(capturedRuntimeKey, capturedSessionId, undefined, capturedDirectory);
      if (scopeKey) useNativeRelaySelectionStore.getState().clearScope(scopeKey);
    }, 'chat.nativeRelay.toast.stopFailed');
  };

  const handleResume = (action: 'retry' | 'skip') => {
    void runAction(action === 'skip' ? 'skip' : 'resume', async () => {
      await nativeAgents.resumeRelay(sessionId, { directory, action });
    }, 'chat.nativeRelay.toast.resumeFailed');
  };

  const handleExecute = () => {
    if (!executionModel) return;
    const capturedRuntimeKey = getRuntimeKey();
    const capturedSessionId = sessionId;
    const capturedDirectory = directory;
    const chosenModel = executionModel;
    void runAction('execute', async () => {
      const request: NativeRelayExecuteRequest = {
        directory: capturedDirectory,
        model: chosenModel.model,
      };
      if (chosenModel.variant) request.variant = chosenModel.variant;
      await nativeAgents.executeRelay(capturedSessionId, request);
      const scopeKey = nativeRelayScopeKey(capturedRuntimeKey, capturedSessionId, undefined, capturedDirectory);
      if (scopeKey) useNativeRelaySelectionStore.getState().clearScope(scopeKey);
      if (getRuntimeKey() !== capturedRuntimeKey) return;
      useSelectionStore.getState().pickSessionModel(capturedSessionId, chosenModel.model.providerID, chosenModel.model.modelID);
      useSelectionStore.getState().saveSessionAgentSelection(capturedSessionId, 'build');
      if (useSessionUIStore.getState().currentSessionId === capturedSessionId) {
        useConfigStore.getState().setProvider(chosenModel.model.providerID);
        useConfigStore.getState().setModel(chosenModel.model.modelID);
        useConfigStore.getState().setAgent('build');
        useConfigStore.getState().setCurrentVariant(chosenModel.variant);
      }
    }, 'chat.nativeRelay.toast.executeFailed');
  };

  const handleDismiss = () => {
    const capturedRuntimeKey = getRuntimeKey();
    const capturedSessionId = sessionId;
    const capturedDirectory = directory;
    void runAction('dismiss', async () => {
      await nativeAgents.dismissRelay(capturedSessionId, capturedDirectory);
      const scopeKey = nativeRelayScopeKey(capturedRuntimeKey, capturedSessionId, undefined, capturedDirectory);
      if (scopeKey) useNativeRelaySelectionStore.getState().clearScope(scopeKey);
    }, 'chat.nativeRelay.toast.dismissFailed');
  };

  const participantPills = (
    <div className="hidden sm:flex items-center gap-1 shrink-0">
      {snapshot.participants.map((participant, index) => {
        const isActive = running && index === snapshot.activeIndex;
        return (
          <span
            key={`${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`}
            title={formatRelayParticipantLabel(participant)}
            className={cn(
              'inline-flex items-center gap-1 rounded px-1.5 py-0.5 typography-micro',
              isActive ? 'oc-tile-inset text-foreground font-medium' : 'text-muted-foreground',
            )}
          >
            <ProviderLogo providerId={participant.model.providerID} className="size-3 shrink-0" />
            <span className="truncate max-w-20">{index + 1}</span>
          </span>
        );
      })}
    </div>
  );

  if (running) {
    const label = snapshot.status === 'proposing'
      ? t('chat.nativeRelay.strip.proposing', { round: String(snapshot.round), model: activeModelLabel })
      : snapshot.status === 'synthesizing'
        ? t('chat.nativeRelay.strip.synthesizing', { model: activeModelLabel })
        : t('chat.nativeRelay.strip.relaying', { round: String(snapshot.round), model: activeModelLabel });

    return (
      <div role="status" data-native-relay-strip={snapshot.status} className="flex oc-composer-row min-w-0 items-center gap-2 border-b border-edge ps-3 pe-1.5">
        <Spinner className="size-3.5 text-[var(--status-info)] shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{label}</span>
        {participantPills}
        {snapshot.status !== 'synthesizing' ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busyAction !== null}
            onClick={handleSynthesize}
            onMouseDown={(event) => event.preventDefault()}
            className="shrink-0 text-foreground"
          >
            {t('chat.nativeRelay.actions.synthesizeNow')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busyAction !== null}
          onClick={handleStop}
          onMouseDown={(event) => event.preventDefault()}
          className="shrink-0 text-[var(--status-error)] hover:bg-transparent hover:text-[var(--status-error)]"
        >
          {t('chat.nativeRelay.actions.stop')}
        </Button>
      </div>
    );
  }

  if (snapshot.status === 'ready_to_execute') {
    return (
      <div role="status" data-native-relay-strip="ready_to_execute" className="flex flex-wrap items-center gap-2 border-b border-edge ps-3 pe-2 py-1.5">
        <div className="flex min-w-0 items-center gap-2 me-auto">
          <Icon name="checkbox-circle" className="size-3.5 shrink-0 text-[var(--status-success)]" />
          <span className="text-sm font-medium text-foreground">{t('chat.nativeRelay.strip.ready')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <NativeAgentModelPicker
            label={t('chat.nativeRelay.executeModelLabel')}
            value={executionModel}
            onChange={(model) => setPickedExecution({ runId: snapshot.runId, model })}
            disabled={busyAction !== null}
          />
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={!executionModel || busyAction !== null}
            onClick={handleExecute}
          >
            {busyAction === 'execute' ? t('chat.nativeRelay.actions.executing') : t('chat.nativeRelay.actions.execute')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busyAction !== null}
            onClick={handleDismiss}
          >
            {t('chat.nativeRelay.actions.dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  const isError = snapshot.status === 'failed';
  const isPaused = snapshot.status === 'paused_needs_user';
  const iconName = isError ? 'close-circle' : isPaused ? 'error-warning' : 'stop';
  const iconClass = isError
    ? 'text-[var(--status-error)]'
    : isPaused
      ? 'text-[var(--status-warning)]'
      : 'text-muted-foreground';
  const title = isError
    ? t('chat.nativeRelay.strip.failed')
    : isPaused
      ? t('chat.nativeRelay.strip.pausedNeedsUser')
      : snapshot.pauseReason === 'interrupted_restart'
        ? t('chat.nativeRelay.strip.stoppedRestart')
        : t('chat.nativeRelay.strip.stopped');
  const detailText = isError
    ? snapshot.error
    : snapshot.pauseReason && snapshot.pauseReason !== 'interrupted_restart'
      ? snapshot.pauseReason
      : undefined;

  return (
    <div role="status" data-native-relay-strip={snapshot.status} className="border-b border-edge">
      <div className="flex oc-composer-row min-w-0 items-center gap-2 ps-3 pe-1.5">
        <Icon name={iconName} className={cn('size-3.5 shrink-0', iconClass)} />
        {detailText ? (
          <button
            type="button"
            onClick={() => setExpandedState({ runId: snapshot.runId, open: !expandedReason })}
            className="min-w-0 flex-1 truncate text-start text-sm text-foreground hover:opacity-80"
            title={detailText}
          >
            {title}
            <span className="text-muted-foreground"> · {detailText}</span>
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-sm text-foreground">{title}</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busyAction !== null}
          onClick={() => handleResume('retry')}
          className="shrink-0 text-foreground"
        >
          {isError ? t('chat.nativeRelay.actions.retry') : t('chat.nativeRelay.actions.resume')}
        </Button>
        {isError ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => handleResume('skip')}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            {t('chat.nativeRelay.actions.skip')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busyAction !== null}
          onClick={handleSynthesize}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          {t('chat.nativeRelay.actions.synthesizeNow')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busyAction !== null}
          onClick={handleDismiss}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          {t('chat.nativeRelay.actions.dismiss')}
        </Button>
      </div>
      {expandedReason && detailText ? (
        <div className="px-3 pb-2 text-xs text-muted-foreground whitespace-pre-wrap break-words max-h-32 overflow-y-auto">
          {detailText}
        </div>
      ) : null}
    </div>
  );
});

NativeRelayStrip.displayName = 'NativeRelayStrip';
