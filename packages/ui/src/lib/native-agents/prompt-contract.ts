import type { NativeAgentConfigurationWrite, NativeAgentModel } from './combinations';
import type { NativeBackend } from './ids';
import type { SessionMetadataRecord } from '../sessionReviewMetadata';

export type NativePromptPart =
  | { type: 'text'; text: string }
  | { type: 'file'; mime: string; url: string; filename?: string };

/** Native prompts retain client identity; unified conversations map it to their source CLI. */
export type NativePromptRequest = {
  subagentModel?: NativeAgentModel | null;
  directory: string;
  messageID: string;
  parts: NativePromptPart[];
  model: { providerID: string; modelID: string };
  variant?: string;
  agent: 'build' | 'plan';
  /** Queued sends keep the model selected for later messages. */
  preserveSelection?: boolean;
  steer?: boolean;
  expectedSourceSessionId?: string;
  /** A feature's instructions (the btw boundary): the CLI reads them, the conversation does not show them. */
  instructions?: string;
};

export type NativeSessionSelection = Pick<NativePromptRequest, 'model' | 'variant' | 'agent'>;
export type NativePlanExecutionChoice = Pick<NativePromptRequest, 'model' | 'variant'> & { expectedRevision?: number };
export type NativeCompactRequest = { directory: string; model: { providerID: string; modelID: string }; variant?: string; agent: 'build' | 'plan'; instructions?: string };
export type NativeSessionPatch = { title?: string; archived?: boolean; metadata?: SessionMetadataRecord };
export type NativeAbortOptions = { expectedSourceSessionId: string };
export type NativeSessionCreate =
  | { backend: NativeBackend; directory: string; title?: string; kind?: 'single' }
  | { backend: NativeBackend; directory: string; title?: string; kind: 'unified'; selection: NativeSessionSelection; configuration?: NativeAgentConfigurationWrite };
