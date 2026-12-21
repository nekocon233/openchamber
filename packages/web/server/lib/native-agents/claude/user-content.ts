import { z } from 'zod';

import type { JsonValue } from '../../shared/json-values.js';
import { userFilePartId, userTextPartId } from '../ids.js';
import {
  promptTextAttachmentFile,
  readPromptTextBlock,
  savedCopyNoteFilename,
  type ClaudePromptBlock,
} from '../prompt-parts.js';
import {
  buildFilePart,
  buildTextPart,
  type NativeFilePart,
  type NativeTextPart,
} from '../records.js';

const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

const textBlock = z.object({ type: z.literal('text'), text: z.string() }).passthrough();
const imageBlock = z.object({
  type: z.literal('image'),
  source: z.object({ type: z.literal('base64'), media_type: z.string(), data: z.string() }).passthrough(),
}).passthrough();
const documentBlock = z.object({
  type: z.literal('document'),
  source: z.object({ type: z.literal('base64'), media_type: z.string(), data: z.string() }).passthrough(),
  title: z.string().optional(),
}).passthrough();

const byteLengthOfBase64 = (data: string): number => Math.floor((data.length * 3) / 4);

export const claudeUserPromptParts = ({
  sessionId,
  messageId,
  content,
  time,
  allowLegacy,
}: {
  sessionId: string;
  messageId: string;
  content: { kind: 'text'; text: string } | { kind: 'blocks'; blocks: ReadonlyArray<JsonValue | ClaudePromptBlock> };
  time: number;
  allowLegacy: boolean;
}) => {
  const parts: Array<NativeTextPart | NativeFilePart> = [];
  let textIndex = 0;
  let fileIndex = 0;
  const identity = { sessionID: sessionId, messageID: messageId };
  const isBlocks = content.kind === 'blocks';
  const blocks = isBlocks ? content.blocks : [{ type: 'text', text: content.text }];
  let unnamedImageIndex: number | null = null;
  for (const block of blocks) {
    const text = textBlock.safeParse(block).data?.text;
    if (text !== undefined) {
      const part = isBlocks ? readPromptTextBlock(text, allowLegacy) : { type: 'text' as const, text };
      if (part === null) continue;
      if (part.type === 'file') {
        const savedName = unnamedImageIndex !== null ? savedCopyNoteFilename(part) : null;
        if (savedName !== null && unnamedImageIndex !== null) {
          const previous = parts[unnamedImageIndex];
          if (previous?.type === 'file') parts[unnamedImageIndex] = { ...previous, filename: savedName };
        }
        unnamedImageIndex = null;
        const id = userFilePartId(identity.messageID, fileIndex++);
        parts.push(buildFilePart({ ...identity, ...promptTextAttachmentFile(part), id }));
        continue;
      }
      unnamedImageIndex = null;
      parts.push(buildTextPart({
        ...identity,
        id: userTextPartId(identity.messageID, textIndex++),
        text: part.text,
        start: time,
        end: time,
      }));
      continue;
    }
    const media = imageBlock.safeParse(block).data ?? documentBlock.safeParse(block).data;
    if (!media) {
      unnamedImageIndex = null;
      continue;
    }
    const tooLarge = byteLengthOfBase64(media.source.data) > MAX_INLINE_IMAGE_BYTES;
    const part = buildFilePart({
      ...identity,
      id: userFilePartId(identity.messageID, fileIndex),
      mime: media.source.media_type,
      url: tooLarge ? '' : `data:${media.source.media_type};base64,${media.source.data}`,
      filename: media.type === 'document' ? (media.title ?? 'document') : `image-${fileIndex + 1}`,
    });
    unnamedImageIndex = media.type === 'image' ? parts.length : null;
    parts.push(part);
    fileIndex += 1;
  }
  return parts;
};
