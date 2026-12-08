import { isEnterpriseMode } from '../../enterprise-mode.js';
import { isRecord } from '../../shared/guards.js';
import { sessionBusyError } from '../errors.js';
import { NATIVE_BACKEND_ANTIGRAVITY } from '../ids.js';
import { withInstructions, type NativePromptInput } from '../prompt-parts.js';
import type { NativeMemorySharing } from '../runtime.js';
import type { AntigravityBackend } from './backend-contract.js';
import type { createAntigravityDecisions } from './decisions.js';

export const createAgyPromptAdmission = ({ backend, memory, beforePrompt }: {
  backend: Pick<AntigravityBackend, 'commandParts' | 'prompt'>;
  memory: Pick<NativeMemorySharing, 'context' | 'release'> | null;
  beforePrompt: ReturnType<typeof createAntigravityDecisions>['beforePrompt'];
}) => {
  const preparations = new Map<string, AbortController>();
  return {
    async send(sessionId: string, request: NativePromptInput, steering: boolean, signal?: AbortSignal): Promise<void> {
      signal?.throwIfAborted();
      if (!steering) await beforePrompt(sessionId, request.messageID);
      if (preparations.has(sessionId)) throw sessionBusyError();
      const preparation = new AbortController();
      preparations.set(sessionId, preparation);
      const admissionSignal = signal ? AbortSignal.any([signal, preparation.signal]) : preparation.signal;
      try {
        const commandParts = await backend.commandParts(request.parts, request.directory);
        admissionSignal.throwIfAborted();
        const knowledge = !steering && memory && !isEnterpriseMode() ? await memory.context({
          backend: NATIVE_BACKEND_ANTIGRAVITY, sessionId, directory: request.directory, delivery: 'managed',
        }).catch(() => null) : null;
        const parts = withInstructions(commandParts, [request.instructions, knowledge?.text].filter(Boolean).join('\n\n') || undefined);
        await backend.prompt(sessionId, { ...request, parts }, admissionSignal);
      } catch (error) {
        if (!steering && (!isRecord(error) || error.code !== 'NATIVE_PROMPT_OUTCOME_UNKNOWN')) memory?.release(sessionId);
        throw error;
      } finally {
        if (preparations.get(sessionId) === preparation) preparations.delete(sessionId);
      }
    },
    abort(sessionId: string): boolean {
      const preparation = preparations.get(sessionId);
      preparation?.abort();
      return Boolean(preparation);
    },
    abortAll(): void {
      for (const preparation of preparations.values()) preparation.abort();
    },
  };
};
