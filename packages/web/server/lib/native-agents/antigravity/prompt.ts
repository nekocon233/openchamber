import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { invalidRequestError, NativeAgentError } from '../errors.js';
import { antigravityImageReference, antigravityPromptText, type PromptFilePart, type PromptPart } from '../prompt-parts.js';
import type { RegistrySendRecordInput } from '../registry.js';

import { AGY_PLAN_QUESTION_PREFIX } from './interaction-signals.js';
import type { AgyAcpImage } from './acp-capabilities.js';

const HEADLESS_QUESTIONS = 'OpenChamber collects decisions after this headless turn ends. Use ask_question for user questions, then end your response even if the native tool reports User Skipped. The user answer arrives as a later message in this conversation. A skipped question is unanswered and never approval.';
const ACP_QUESTIONS = 'Use ask_question for clarification and continue the current turn after the user replies. A skipped question is unanswered and never approval.';
const TURN_INSTRUCTIONS = [
  `When a Plan is ready for approval, call ask_question with exactly one single-select question: question is ${JSON.stringify(AGY_PLAN_QUESTION_PREFIX)} followed by the complete final plan, options are exactly ["build", "plan"], and is_multi_select is false. Then end the response. OpenChamber displays the plan for approval. Do not implement it until a later user message approves it in Build mode. Do not write an implementation_plan.md artifact to request approval.`,
  'Background command completions arrive from the CLI; do not wait by repeatedly calling manage_task or running echo commands.',
].join('\n');

export const agyInstructions = (global: string | null | undefined, interactive: boolean, checklist: string, delegated = false): string => [
  global,
  interactive ? ACP_QUESTIONS : HEADLESS_QUESTIONS,
  TURN_INSTRUCTIONS,
  checklist,
  delegated ? 'This is a delegated subagent task. Report your findings or plan to the parent. Do not request approval to execute a plan and do not create subagents.' : null,
].filter(Boolean).join('\n\n');

const IMAGE_EXTENSIONS = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
]);

export function planAntigravityPrompt(parts: readonly PromptPart[]) {
  const images = new Map<PromptFilePart, { filename: string; bytes: Buffer; mime: string }>();
  const fingerprintText = antigravityPromptText(parts, (part, data) => {
    const extension = IMAGE_EXTENSIONS.get(data.mime);
    if (!extension) throw invalidRequestError(`Unsupported Antigravity image type: ${data.mime}`);
    const bytes = Buffer.from(data.base64, 'base64');
    if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== data.base64.replace(/=+$/, '')) {
      throw invalidRequestError('An Antigravity image attachment is malformed');
    }
    const basename = part.filename?.split(/[\\/]/).at(-1) ?? 'image';
    const stem = path.parse(basename).name.replace(/[^\p{L}\p{N}_. -]/gu, '_').slice(0, 60).trim() || 'image';
    const filename = `${images.size}-${stem}.${extension}`;
    images.set(part, { filename, bytes, mime: data.mime });
    return `Attached image: ${filename} ${createHash('sha256').update(bytes).digest('hex')}`;
  });

  return {
    fingerprintText,
    async materialize(inline = false): Promise<{ text: string; images?: AgyAcpImage[]; cleanup?: () => Promise<void> }> {
      if (!images.size) return { text: fingerprintText };
      if (inline) {
        const text = parts.filter((part) => part.type === 'text' ? part.text !== '' : !images.has(part));
        return {
          text: text.length ? antigravityPromptText(text) : '',
          images: [...images.values()].map(({ bytes, mime }) => ({ type: 'image', mimeType: mime, data: bytes.toString('base64') })),
        };
      }
      const directory = await mkdtemp(path.join(tmpdir(), 'openchamber-agy-images-'));
      const cleanup = () => rm(directory, { recursive: true, force: true });
      try {
        for (const { filename, bytes } of images.values()) {
          await writeFile(path.join(directory, filename), bytes, { flag: 'wx', mode: 0o600 });
        }
        const text = antigravityPromptText(parts, (part) => {
          const image = images.get(part);
          if (!image) throw invalidRequestError('Antigravity image attachment was not prepared');
          return antigravityImageReference(path.join(directory, image.filename));
        });
        return { text, cleanup };
      } catch (error) {
        await cleanup();
        throw error;
      }
    },
  };
}

export function canReuseAntigravitySend(receipt: RegistrySendRecordInput['antigravity'], requestFingerprint: string): boolean {
  if (receipt?.requestFingerprint && receipt.requestFingerprint !== requestFingerprint) {
    throw invalidRequestError('This message ID belongs to a different Antigravity prompt');
  }
  if (receipt?.requestFingerprint === requestFingerprint && (receipt.inputDelivery === 'written' || receipt.stepIndex !== undefined)) return true;
  if (receipt?.inputDelivery === 'not-written') return false;
  throw new NativeAgentError('The earlier Antigravity prompt could not be confirmed. Check the conversation before sending again.', {
    code: 'NATIVE_PROMPT_OUTCOME_UNKNOWN', status: 502,
  });
}
