import type { NativeAgentModel } from './combinations';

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
