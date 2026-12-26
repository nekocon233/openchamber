import React from 'react';
import { cn } from '@/lib/utils';
import { selectConfigAgentsForDirectory, useConfigStore } from '@/stores/useConfigStore';
import { filterVisibleAgents } from '@/stores/useAgentsStore';
import { useChatSessionSelection } from './chatColumnSession';
import { useSelectionStore } from '@/sync/selection-store';
import { getAgentDisplayName } from './mobileControlsUtils';
import { useAgentColors } from '@/hooks/useAgentColors';
import { isAutoModel } from '@/lib/routing/autoModel';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { isUnifiedNativeSessionId } from '@/lib/native-agents/ids';
import {
    isNativeRelayRunning,
    nativeRelayScopeKey,
    readNativeRelaySnapshot,
    selectRelayParticipants,
    useNativeRelaySelectionStore,
} from '@/lib/native-agents/relay';
import type { Session } from '@/lib/opencode/model';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionSelector } from '@/sync/sync-context';
import { useAgentMissingFromCatalog } from './agentAvailability';
import { restingAgentColor } from '@/lib/agentColors';

const selectMetadata = (session: Session | undefined) => session?.metadata;

interface MobileAgentButtonProps {
    onCycleAgent: () => void;
    onOpenAgentPanel: () => void;
    className?: string;
}

const LONG_PRESS_MS = 500;

export const MobileAgentButton: React.FC<MobileAgentButtonProps> = ({ onCycleAgent, onOpenAgentPanel, className }) => {
    const getAgentColor = useAgentColors();
    const currentAgentName = useConfigStore((state) => state.currentAgentName);
    const currentProviderId = useConfigStore((state) => state.currentProviderId);
    const currentModelId = useConfigStore((state) => state.currentModelId);
    const { sessionId: currentSessionId, directory } = useChatSessionSelection();
    const agents = useConfigStore((state) => selectConfigAgentsForDirectory(state, currentSessionId ? directory : undefined));
    const draftId = useSessionUIStore((state) => !currentSessionId && state.newSessionDraft.open ? state.newSessionDraft.draftId : undefined);
    const relayScopeKey = nativeRelayScopeKey(getRuntimeKey(), currentSessionId, draftId, directory);
    const relayParticipants = useNativeRelaySelectionStore(
        React.useMemo(() => selectRelayParticipants(relayScopeKey), [relayScopeKey]),
    );
    const sessionMetadata = useSessionSelector(
        currentSessionId && isUnifiedNativeSessionId(currentSessionId) ? currentSessionId : undefined,
        directory ?? undefined,
        selectMetadata,
    );
    const relaySnapshot = readNativeRelaySnapshot(sessionMetadata);
    const relayPlanLocked = relayParticipants.length >= 2 || Boolean(relaySnapshot && isNativeRelayRunning(relaySnapshot.status));
    const sessionAgentName = useSelectionStore((state) =>
        currentSessionId ? state.getSessionAgentSelection(currentSessionId) : null
    );

    const { t } = useI18n();
    const uiAgentName = currentSessionId ? (sessionAgentName || currentAgentName) : currentAgentName;
    const agentLabelText = getAgentDisplayName(uiAgentName ? agents : filterVisibleAgents(agents), uiAgentName, t);
    const agentColor = getAgentColor(uiAgentName);
    const agentUnavailable = useAgentMissingFromCatalog(uiAgentName);
    const unavailableText = agentUnavailable && uiAgentName
        ? t('chat.modelControls.agentUnavailable', { agent: uiAgentName })
        : undefined;

    const longPressTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const isLongPressRef = React.useRef(false);

    const handlePointerDown = (event: React.PointerEvent) => {
        if (event.pointerType === 'touch') {
            event.preventDefault();
        }
        isLongPressRef.current = false;
        longPressTimerRef.current = setTimeout(() => {
            isLongPressRef.current = true;
            onOpenAgentPanel();
        }, LONG_PRESS_MS);
    };

    const handlePointerUp = () => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        if (!isLongPressRef.current) {
            onCycleAgent();
        }
    };

    const handlePointerLeave = () => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };

    React.useEffect(() => {
        return () => {
            if (longPressTimerRef.current) {
                clearTimeout(longPressTimerRef.current);
            }
        };
    }, []);

    if (relayPlanLocked) {
        const planLabel = getAgentDisplayName(agents, 'plan', t);
        return (
            <span
                data-native-relay-plan-locked="true"
                aria-label={t('chat.nativeRelay.planLockedTooltip')}
                className={cn(
                    'inline-flex h-9 -my-[5px] min-h-0 min-w-0 items-center gap-1 select-none',
                    'typography-micro font-medium text-muted-foreground',
                    className,
                )}
            >
                <Icon name="lock" className="size-3 flex-shrink-0" />
                <span className="truncate">{planLabel}</span>
            </span>
        );
    }

    if (isAutoModel(currentProviderId, currentModelId)) return null;

    return (
        <button
            type="button"
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerLeave}
            onContextMenu={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            className={cn(
                'inline-flex h-9 -my-[5px] min-h-0 min-w-0 items-stretch select-none',
                'rounded-lg',
                'typography-micro font-medium',
                'focus:outline-none hover:bg-[var(--interactive-hover)]',
                'touch-none',
                className
            )}
            style={unavailableText ? undefined : { color: restingAgentColor(agentColor.color) }}
            title={unavailableText ?? agentLabelText}
            aria-label={unavailableText}
        >
            <span className={cn('flex h-full w-full min-w-0 items-center', unavailableText && 'gap-1 text-foreground')}>
                {unavailableText ? <Icon name="error-warning" className="size-3.5 flex-shrink-0 text-[var(--status-warning)]" /> : null}
                <span className="truncate">{agentLabelText}</span>
            </span>
        </button>
    );
};
