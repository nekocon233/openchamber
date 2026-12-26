import { NativeAgentError } from '../errors.js';
import type { NativeBackend } from '../ids.js';
import { prepareConversationContext, type ContextCatalogModel, type ContextSmallModelService } from './context.js';
import type { ConversationHistoryEntry } from './history.js';
import type { ConversationCheckpoint, ConversationManifest, ConversationSelection } from './store.js';

interface PreparationCatalogPartition {
  status: string;
  models?: ReadonlyArray<ContextCatalogModel> | undefined;
}

interface PreparationEntry {
  controller: AbortController;
  dispatched: boolean;
  sourceSettled: boolean;
}

export const createConversationPreparations = () => {
  const active = new Map<string, PreparationEntry>();
  const handoffs = new Set<string>();

  return {
    begin(id: string, signal: AbortSignal | undefined, isHandoff: boolean) {
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      active.set(id, { controller, dispatched: false, sourceSettled: false });
      if (isHandoff) handoffs.add(id);
      return {
        controller,
        markDispatched: () => {
          const entry = active.get(id);
          if (entry) entry.dispatched = true;
        },
        release: (state: { accepted: boolean; dispatched: boolean; refused: boolean; activeBusy: boolean }) => {
          signal?.removeEventListener('abort', abort);
          const entry = active.get(id);
          active.delete(id);
          handoffs.delete(id);
          if (!(state.refused || (!state.accepted && !state.dispatched)) || entry?.sourceSettled || state.activeBusy) return null;
          return {
            sessionID: id,
            status: { type: 'idle' },
            turnOutcome: controller.signal.aborted ? 'aborted' : 'error',
            preparation: true,
          };
        },
      };
    },
    has: (id: string) => active.has(id),
    isHandoff: (id: string) => handoffs.has(id),
    markSourceSettled: (id: string) => {
      const entry = active.get(id);
      if (entry?.dispatched) entry.sourceSettled = true;
    },
    abort: (id: string, reason: string): boolean => {
      const entry = active.get(id);
      if (!entry) return false;
      entry.controller.abort(new Error(reason));
      return true;
    },
    abortAll: (reason: string) => {
      for (const { controller } of active.values()) controller.abort(new Error(reason));
    },
  };
};

export const prepareHandoffInstructions = async ({
  manifest,
  entries,
  backend,
  target,
  readCatalog,
  smallModels,
  signal,
  saveCheckpoint,
  relayHandoff = false,
  extraInstructionBytes = 0,
}: {
  manifest: ConversationManifest;
  entries: ReadonlyArray<ConversationHistoryEntry>;
  backend: NativeBackend;
  target: ConversationSelection;
  readCatalog: (backend: NativeBackend) => Promise<PreparationCatalogPartition | undefined>;
  smallModels: () => Promise<ContextSmallModelService>;
  signal: AbortSignal;
  saveCheckpoint: (checkpoint: ConversationCheckpoint) => Promise<void>;
  relayHandoff?: boolean | undefined;
  extraInstructionBytes?: number | undefined;
}): Promise<string | undefined> => {
  if (entries.length === 0) return undefined;
  const catalog = await readCatalog(backend);
  if (catalog?.status !== 'ok' || !catalog.models) {
    throw new NativeAgentError('The selected native model catalog is unavailable. Retry after reconnecting the backend.', {
      status: 503,
      code: 'NATIVE_CONVERSATION_MODEL_UNAVAILABLE',
    });
  }
  const instructions = await prepareConversationContext({
    manifest,
    entries,
    target,
    catalog: { models: catalog.models },
    smallModels,
    signal,
    saveCheckpoint,
    relayHandoff,
    extraInstructionBytes,
  });
  signal.throwIfAborted();
  return instructions;
};
