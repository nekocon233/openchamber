import React from 'react';
import { toast } from '@/components/ui';
import { getChatDraftIdentityKey } from '@/lib/chatDraftPersistence';
import type { SubmitOptions } from './chatInputProps';
import type { Dependencies } from './composerSubmissionDependencies';
import { refuseSpaceModel, stoppedSpaceText } from './refuseSpaceModel';
import { stoppedSpaceOfTarget } from '@/lib/spaces/space-model-access';
import { runSpaceAction } from '@/lib/spaces/space-repair';
import { settleShownSpaceModel, toSendModel, type PendingSpaceSend } from '@/lib/spaces/space-send';
import { useSendWhenSpaceReady } from '@/hooks/useSendWhenSpaceReady';

type SpaceSubmission = {
    options?: SubmitOptions;
    providerIdToSend: string | undefined;
    modelIdToSend: string | undefined;
    composerTextAtStart: string;
    isSubmitRuntime: () => boolean;
};

export function useComposerSpaceSend({ i18n: { t }, sessionScope, selection, sendHandlers }: Pick<Dependencies, 'i18n' | 'sessionScope' | 'selection' | 'sendHandlers'>) {
    const { spaceTarget, chatDraftIdentity, isBtwActive } = sessionScope;
    const { currentProviderId, currentModelId, effectiveBtwSelection } = selection;
    const { handleSubmitRef } = sendHandlers;
    const [pendingSpaceSend, setPendingSpaceSend] = React.useState<(PendingSpaceSend & { options?: SubmitOptions }) | null>(null);
    const settlePendingSpaceSend = React.useCallback((pending: PendingSpaceSend & { options?: SubmitOptions }, send: boolean) => {
        setPendingSpaceSend(null);
        if (send) void handleSubmitRef.current({ ...pending.options, startedInDraft: pending.draftKey });
    }, [handleSubmitRef]);
    const draftKey = chatDraftIdentity ? getChatDraftIdentityKey(chatDraftIdentity) : null;
    const shownModel = toSendModel(isBtwActive ? effectiveBtwSelection.model : { providerId: currentProviderId, modelId: currentModelId });
    const pendingSpaceModel = pendingSpaceSend?.options?.queuedOnly ? pendingSpaceSend.model : shownModel;
    const readShown = useSendWhenSpaceReady(pendingSpaceSend, {
        draftKey,
        providerId: pendingSpaceModel?.providerId ?? '',
        modelId: pendingSpaceModel?.modelId ?? '',
    }, shownModel, settlePendingSpaceSend);

    const canSendToSpace = ({ options, providerIdToSend, modelIdToSend, composerTextAtStart, isSubmitRuntime }: SpaceSubmission) => {
        const queuedOnly = options?.queuedOnly === true;
        const stoppedSpace = spaceTarget ? stoppedSpaceOfTarget(spaceTarget) : null;
        const sendModel = toSendModel({ providerId: providerIdToSend, modelId: modelIdToSend });
        if (stoppedSpace) {
            toast.error(stoppedSpaceText(t, stoppedSpace.reason), stoppedSpace.start ? {
                action: {
                    label: t(sendModel ? 'spaces.actions.startAndSend' : 'spaces.actions.start'),
                    onClick: () => {
                        if (!isSubmitRuntime()) return;
                        const shown = readShown();
                        const model = queuedOnly ? sendModel : shown.model;
                        if (model && draftKey && shown.draftKey === draftKey) {
                            if (!queuedOnly && !isBtwActive) settleShownSpaceModel(model, stoppedSpace.spaceId);
                            setPendingSpaceSend({ spaceId: stoppedSpace.spaceId, directory: spaceTarget?.directory ?? null, draftKey, model, options: { ...options, composerTextAtStart, spaceSendModel: model } });
                        }
                        void runSpaceAction(stoppedSpace.spaceId, 'start');
                    },
                },
            } : undefined);
            return false;
        }

        if (!providerIdToSend || !modelIdToSend) {
            console.warn('Cannot send message: provider or model not selected');
            toast.error(t('chat.chatInput.toast.noModelSelected'));
            return false;
        }

        if (spaceTarget && refuseSpaceModel(t, spaceTarget, options?.spaceSendModel?.providerId ?? providerIdToSend)) return false;

        const heldModel = options?.spaceSendModel;
        if (heldModel && (heldModel.providerId !== providerIdToSend || heldModel.modelId !== modelIdToSend)) {
            toast.error(t('spaces.draft.modelChanged'));
            return false;
        }

        return true;
    };
    return { shownModel, draftKey, canSendToSpace };
}
