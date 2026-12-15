import React from 'react';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { assistantTextSegments } from '@/lib/messages/messageText';
import type { Part } from '@/lib/opencode/model';
import type { TurnGroupingContext } from '../../lib/turns/types';
import { buildTurnImageExportSource, resolveMessageImageExportWidth, saveMessageImageExport } from '../imageExport';

export const useAssistantImageShare = ({
    messageId,
    messageContentRef,
    messageTextContentRef,
    assistantTextParts,
    earlierAssistantText,
}: {
    messageId: string;
    messageContentRef: React.RefObject<HTMLDivElement | null>;
    messageTextContentRef: React.RefObject<HTMLDivElement | null>;
    assistantTextParts: Part[];
    earlierAssistantText: TurnGroupingContext['earlierAssistantText'];
}) => {
    const { t } = useI18n();
    const theme = useOptionalThemeSystem()?.currentTheme;
    const vscodeApi = useRuntimeAPIs().vscode;
    const exportingRef = React.useRef(false);

    const shareTextAsImage = React.useCallback(
        async (segments: string[]) => {
            if (exportingRef.current) return;
            exportingRef.current = true;
            try {
                const content = messageContentRef.current;
                const source = segments.length > 0
                    ? await buildTurnImageExportSource(
                        segments,
                        content?.querySelector('[data-markdown-content]')?.getAttribute('style') ?? null,
                        { width: resolveMessageImageExportWidth(content), theme },
                    )
                    : messageTextContentRef.current ?? content;
                if (!source) return;
                const result = await saveMessageImageExport({
                    source,
                    width: resolveMessageImageExportWidth(content ?? source),
                    fileName: `message-${messageId}.png`,
                    vscode: vscodeApi,
                });
                if (result === 'saved') toast.success(t('chat.messageBody.toast.imageSaved'));
            } catch (error) {
                console.error('Failed to generate image:', error);
                toast.error(t('chat.messageBody.toast.generateImageFailed'));
            } finally {
                exportingRef.current = false;
            }
        },
        [messageContentRef, messageId, messageTextContentRef, t, theme, vscodeApi]
    );
    const shareTurnAsImage = React.useCallback(
        () => shareTextAsImage([...(earlierAssistantText ?? []), ...assistantTextSegments(assistantTextParts)]),
        [assistantTextParts, earlierAssistantText, shareTextAsImage]
    );
    const shareShownMessageAsImage = React.useCallback(
        () => shareTextAsImage(assistantTextSegments(assistantTextParts)),
        [assistantTextParts, shareTextAsImage]
    );

    return { shareTurnAsImage, shareShownMessageAsImage };
};
