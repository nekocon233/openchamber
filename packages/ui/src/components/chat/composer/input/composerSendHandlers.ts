import { appendWithLineBreaks } from '../../composer/text';
import type { Dependencies } from './composerSubmissionDependencies';
import type React from 'react';
import type { SubmitOptions } from './chatInputProps';

type Preparations = Map<string | null, { presetText?: string }>;

export type ComposerSendHandlers = {
    preparationsRef: React.RefObject<Preparations>;
    handleSubmitRef: React.RefObject<(options?: SubmitOptions) => Promise<void>>;
    handleQueueMessageRef: React.RefObject<(startedInDraft?: string | null) => Promise<boolean>>;
};

export const beginPreparation = (preparations: Preparations, key: string | null, presetText?: string): () => void => {
    const preparation = { presetText };
    preparations.set(key, preparation);
    return () => {
        if (preparations.get(key) === preparation) preparations.delete(key);
    };
};

export const prepareComposerSubmission = ({ draftKey, preparations, getCurrentInputSnapshot, setMessage, submitComposer }: {
    draftKey: string | null;
    preparations: Preparations;
    getCurrentInputSnapshot: Dependencies['sendAvailability']['getCurrentInputSnapshot'];
    setMessage: Dependencies['draftText']['setMessage'];
    submitComposer: (options: SubmitOptions | undefined, endPreparation: () => void) => Promise<void>;
}) => {
    const handleSubmit = async (options?: SubmitOptions) => {
        if (options?.startedInDraft !== undefined && options.startedInDraft !== draftKey) return;
        const presetText = options?.presetText;
        const preparationKey = options?.queuedOnly ? JSON.stringify([draftKey, options.queuedMessageId ?? null]) : draftKey;
        const preparing = preparations.get(preparationKey);
        if (preparing) {
            if (presetText !== undefined && presetText !== preparing.presetText) {
                const draft = getCurrentInputSnapshot().message;
                setMessage(presetText.includes(draft.trim()) ? presetText : appendWithLineBreaks(draft, presetText));
            }
            return;
        }
        const endPreparation = beginPreparation(preparations, preparationKey, presetText);
        try {
            await submitComposer(options, endPreparation);
        } finally {
            endPreparation();
        }
    };

    return handleSubmit;
};
