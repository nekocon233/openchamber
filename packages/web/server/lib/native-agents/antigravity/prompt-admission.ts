import { sessionBusyError } from '../errors.js';
import { withInstructions, type NativePromptInput } from '../prompt-parts.js';
import type { AntigravityBackend } from './backend-contract.js';
import type { createAntigravityDecisions } from './decisions.js';

export const createAgyPromptAdmission = ({ backend, beforePrompt }: {
  backend: Pick<AntigravityBackend, 'commandParts' | 'prompt'>;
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
        const parts = withInstructions(commandParts, request.instructions);
        await backend.prompt(sessionId, { ...request, parts }, admissionSignal);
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
