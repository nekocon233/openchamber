import type { FollowUpQueueAdditionalPart, FollowUpQueueAttachment, FollowUpQueueItem, FollowUpQueueSendConfig } from '@/lib/api/types';
import type { AttachedFile } from './types/sessionTypes';
import type { QueuedMessage, QueuedMessageSendConfig } from './messageQueueStore';

export type QueuedAdditionalPart = Omit<FollowUpQueueAdditionalPart, 'attachments'> & {
    attachments?: AttachedFile[];
};

const cloneAttachmentDTO = (attachment: FollowUpQueueAttachment): FollowUpQueueAttachment => ({ ...attachment });

export const toAttachmentDTO = (attachment: AttachedFile): FollowUpQueueAttachment => ({
    id: attachment.id,
    dataUrl: attachment.dataUrl,
    mimeType: attachment.mimeType,
    filename: attachment.filename,
    size: attachment.size,
    source: attachment.source,
    ...(attachment.serverPath !== undefined ? { serverPath: attachment.serverPath } : {}),
    ...(attachment.vscodePath !== undefined ? { vscodePath: attachment.vscodePath } : {}),
    ...(attachment.vscodeSource !== undefined ? { vscodeSource: attachment.vscodeSource } : {}),
});

export const toFollowUpSendConfig = (sendConfig: QueuedMessageSendConfig): FollowUpQueueSendConfig => {
    const { keepSessionModel: _keepSessionModel, keepSessionAgent: _keepSessionAgent, ...rest } = sendConfig;
    void _keepSessionModel;
    void _keepSessionAgent;
    return rest;
};

const createPlaceholderFile = (attachment: FollowUpQueueAttachment): File => {
    if (typeof File === 'function') return new File([], attachment.filename, { type: attachment.mimeType });
    return {
        name: attachment.filename,
        type: attachment.mimeType,
        size: 0,
        lastModified: 0,
    } as File;
};

const toAttachedFile = (attachment: FollowUpQueueAttachment): AttachedFile => ({
    ...cloneAttachmentDTO(attachment),
    file: createPlaceholderFile(attachment),
});

const toQueuedAdditionalPart = (part: FollowUpQueueAdditionalPart): QueuedAdditionalPart => {
    const { attachments, ...rest } = part;
    const queued: QueuedAdditionalPart = { ...rest };
    if (attachments) queued.attachments = attachments.map(toAttachedFile);
    return queued;
};

export const toAdditionalPartDTO = (part: QueuedAdditionalPart): FollowUpQueueAdditionalPart => {
    const { attachments, ...rest } = part;
    const dto: FollowUpQueueAdditionalPart = { ...rest };
    if (attachments) dto.attachments = attachments.map(toAttachmentDTO);
    return dto;
};

export const toQueuedMessage = (item: FollowUpQueueItem): QueuedMessage => {
    const { attachments, additionalParts, ...rest } = item;
    return {
        ...rest,
        ...(attachments ? {
            attachments: attachments.map(toAttachedFile),
        } : {}),
        ...(additionalParts ? {
            additionalParts: additionalParts.map(toQueuedAdditionalPart),
        } : {}),
        ...(item.sendConfig ? { sendConfig: structuredClone(item.sendConfig) } : {}),
        ...(item.claim ? { claim: { ...item.claim } } : {}),
    };
};
