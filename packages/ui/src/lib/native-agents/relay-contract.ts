import type { NativePromptPart } from './prompt-contract';
import type { NativeRelayParticipant, NativeRelaySnapshot } from './relay';

export type { NativeRelayParticipant, NativeRelaySnapshot };

export type NativeRelayStartRequest = {
  directory: string;
  messageID: string;
  parts: NativePromptPart[];
  participants: NativeRelayParticipant[];
  instructions?: string;
};

export type NativeRelayResumeRequest = {
  directory: string;
  action?: 'retry' | 'skip';
};

export type NativeRelayExecuteRequest = {
  directory: string;
  model: { providerID: string; modelID: string };
  variant?: string;
  messageID?: string;
};

export type NativeRelayExecuteResult = {
  accepted: true;
  messageID: string;
};

export type NativeRelayDismissResult = {
  dismissed: boolean;
};

export interface NativeRelayAPI {
  startRelay(sessionId: string, request: NativeRelayStartRequest): Promise<NativeRelaySnapshot>;
  synthesizeRelay(sessionId: string, directory: string): Promise<NativeRelaySnapshot>;
  stopRelay(sessionId: string, directory: string): Promise<NativeRelaySnapshot | null>;
  resumeRelay(sessionId: string, request: NativeRelayResumeRequest): Promise<NativeRelaySnapshot>;
  executeRelay(sessionId: string, request: NativeRelayExecuteRequest): Promise<NativeRelayExecuteResult>;
  dismissRelay(sessionId: string, directory: string): Promise<NativeRelayDismissResult>;
}
