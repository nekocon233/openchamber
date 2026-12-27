import React from 'react';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { getModelDisplayName } from './mobileControlsUtils';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { useI18n } from '@/lib/i18n';
import { isAutoModel } from '@/lib/routing/autoModel';
import type { Session } from '@/lib/opencode/model';
import { Icon } from '@/components/icon/Icon';
import { useSessionSelector } from '@/sync/sync-context';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { nativeAgentConfigurationOf } from '@/lib/native-agents/combinations';
import { isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import {
    formatRelayTriggerSummary,
    isNativeRelayRunning,
    nativeRelayScopeKey,
    readNativeRelaySnapshot,
    selectRelayParticipants,
    useNativeRelaySelectionStore,
} from '@/lib/native-agents/relay';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { agentCombinationDraftKey, useAgentCombinationDrafts, type AgentCombinationDraftTarget } from '@/lib/native-agents/combination-drafts';
import { spaceOfferAllows, useActiveSpaceTarget, useSpaceModelOffer } from '@/lib/spaces/space-model-offer';
import { useModelMissingFromCatalog } from './agentAvailability';
import { useChatSessionSelection } from './chatColumnSession';

const selectCombinationName = (session: Session | undefined) => nativeAgentConfigurationOf(session?.metadata)?.combination?.name;
const selectMetadata = (session: Session | undefined) => session?.metadata;

interface MobileModelButtonProps {
    onOpenModel: () => void;
    className?: string;
    model?: { providerId: string; modelId: string } | null;
}

export const MobileModelButton: React.FC<MobileModelButtonProps> = ({ onOpenModel, className, model }) => {
    const { t } = useI18n();
    const { sessionId, directory } = useChatSessionSelection();
    const combinationSessionId = model === undefined && sessionId && isUnifiedNativeSessionId(sessionId) ? sessionId : undefined;
    const savedCombinationName = useSessionSelector(combinationSessionId, directory ?? undefined, selectCombinationName);
    const sessionMetadata = useSessionSelector(combinationSessionId, directory ?? undefined, selectMetadata);
    const draftId = useSessionUIStore((state) => model === undefined && !sessionId && state.newSessionDraft.open ? state.newSessionDraft.draftId : undefined);
    const relayScopeKey = model === undefined ? nativeRelayScopeKey(getRuntimeKey(), sessionId, draftId, directory) : null;
    const relaySelected = useNativeRelaySelectionStore(
        React.useMemo(() => selectRelayParticipants(relayScopeKey), [relayScopeKey]),
    );
    const relayServerSnapshot = readNativeRelaySnapshot(sessionMetadata);
    const relayActiveLineup = relaySelected.length >= 2
        ? relaySelected
        : (relayServerSnapshot && isNativeRelayRunning(relayServerSnapshot.status) ? relayServerSnapshot.participants : []);
    const relaySummary = relayActiveLineup.length >= 2
        ? formatRelayTriggerSummary(relayActiveLineup, (count) => t('chat.nativeRelay.trigger.count', { count }))
        : null;
    const draftTarget: AgentCombinationDraftTarget | null = draftId !== undefined ? { draftId } : directory;
    const draftCombinationName = useAgentCombinationDrafts((state) => model === undefined && !sessionId && draftTarget
        ? state.drafts.get(agentCombinationDraftKey(draftTarget))?.combination?.name : undefined);
    const combinationName = sessionId ? savedCombinationName : draftCombinationName;
    const currentModelId = useConfigStore((state) => model === undefined ? state.currentModelId : model?.modelId);
    const currentProviderId = useConfigStore((state) => model === undefined ? state.currentProviderId : model?.providerId);
    const providers = useConfigStore((state) => state.providers);
    const currentProvider = providers.find((provider) => provider.id === currentProviderId);
    const isAuto = isAutoModel(currentProviderId, currentModelId);
    const modelLabel = relaySummary ?? combinationName ?? (isAuto
        ? t('chat.modelControls.autoModel')
        : getModelDisplayName(currentProvider, currentModelId, t('chat.modelControls.selectModel')));
    const columnDirectory = directory ?? undefined;
    const modelUnavailable = useModelMissingFromCatalog(model === undefined ? undefined : columnDirectory, currentProviderId, currentModelId);
    const activeTarget = useActiveSpaceTarget();
    const spaceTarget = React.useMemo(() => {
        if (model === undefined) return activeTarget;
        return columnDirectory ? { requestId: null, directory: columnDirectory } : null;
    }, [activeTarget, columnDirectory, model]);
    const offer = useSpaceModelOffer(spaceTarget);
    const refusedBySpace = Boolean(currentProviderId) && !spaceOfferAllows(offer, currentProviderId ?? '');
    const unavailableText = refusedBySpace ? t('spaces.modelPicker.modelRefused', { model: modelLabel }) : modelUnavailable
        ? t('chat.modelControls.modelUnavailable', { model: modelLabel })
        : undefined;

    return (
        <button
            type="button"
            onClick={onOpenModel}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDownCapture={(event) => {
                if (event.pointerType === 'touch') {
                    event.preventDefault();
                }
            }}
            className={cn(
                'inline-flex h-9 -my-[5px] min-h-0 min-w-0 items-stretch',
                'rounded-lg',
                'typography-micro font-medium text-foreground/80',
                'transition-colors hover:text-foreground focus-visible:text-foreground',
                className
            )}
            title={unavailableText ?? modelLabel}
            aria-label={unavailableText}
        >
            <span className="flex h-full w-full min-w-0 items-center gap-1">
                {relayActiveLineup.length >= 2 ? (
                    <span className="inline-flex items-center shrink-0">
                        {relayActiveLineup.slice(0, 3).map((participant, index) => (
                            <ProviderLogo
                                key={`${participant.model.providerID}:${participant.model.modelID}:${participant.variant ?? ''}`}
                                providerId={participant.model.providerID}
                                className={cn('size-3.5 flex-shrink-0', index > 0 && '-ms-1')}
                            />
                        ))}
                    </span>
                ) : unavailableText ? (
                    <Icon name="error-warning" className="size-4 flex-shrink-0 text-[var(--status-warning)]" />
                ) : currentProviderId && !isAuto ? (
                    <ProviderLogo providerId={currentProviderId} className="size-4 flex-shrink-0" />
                ) : null}
                <span dir="auto" className="oc-ui-start-align truncate">{modelLabel}</span>
            </span>
        </button>
    );
};
