import React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { useChatColumnDirectory, useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { guestsInScope, useGuestScopeStore } from '@/lib/guests/folders';
import { claimGuestUrl, guestLinkRulesOf } from '@/lib/guests/links';
import { useGuestsStore } from '@/lib/guests/store';
import { useI18n } from '@/lib/i18n';
import type { AttachmentOpenTarget } from '@/lib/messages/attachmentPreview';
import { getDirectoryForFilePath, isFilePathWithinDirectory } from '@/lib/path-utils';
import type { TrackerItemEvent } from '@/components/sourceBoard/openTrackerItem';
import { useUIStore } from '@/stores/useUIStore';
import { isBuiltInLink, runGuestLink } from '../markdown/guestLinkClick';
import { useOpenChatLink } from '../useOpenChatLink';
import type { ShowToolPopup } from './types';

export function useOpenAttachment(onShowPopup: ShowToolPopup | undefined) {
    const { t } = useI18n();
    const runtime = React.useContext(RuntimeAPIContext);
    const mobileActions = useMobileAppActions();
    const effectiveDirectory = useEffectiveDirectory();
    const chatDirectory = useChatColumnDirectory();
    const openChatLink = useOpenChatLink(effectiveDirectory ?? '');

    return React.useCallback((target: AttachmentOpenTarget, event?: TrackerItemEvent, trigger?: HTMLElement) => {
        if (target.kind === 'external') {
            // A plain click on a page an extension claims opens the extension, as a chat link does.
            const plain = !event?.metaKey && !event?.ctrlKey && !event?.shiftKey && !event?.altKey;
            const claim = plain && !isBuiltInLink(target.url)
                ? claimGuestUrl(guestLinkRulesOf(guestsInScope(useGuestsStore.getState().guests, useGuestScopeStore.getState().paths)), target.url)
                : null;
            if (claim?.action === 'open' && runGuestLink(claim, 'link', t)) return;
            openChatLink(target.url);
            return;
        }
        if (target.kind === 'popup') {
            const { video } = target.popup;
            if (runtime?.editor && video && 'path' in video && !isFilePathWithinDirectory(video.path, effectiveDirectory)) {
                void runtime.editor.openFile(video.path);
                return;
            }
            onShowPopup?.(target.popup, trigger);
            return;
        }
        if (runtime?.editor) {
            void runtime.editor.openFile(target.path);
            return;
        }
        const directory = effectiveDirectory || getDirectoryForFilePath(effectiveDirectory, target.path);
        useUIStore.getState().openContextFile(directory, target.path);
        mobileActions?.openFiles();
    }, [chatDirectory, effectiveDirectory, mobileActions, onShowPopup, openChatLink, runtime, t]);
}
