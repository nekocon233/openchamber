export type ConversationCodexCommandInput =
  | { name: 'skills'; directory: string; sessionId?: string | undefined }
  | { name: 'mcp'; directory: string; sessionId: string; verbose?: boolean | undefined }
  | { name: 'ps' | 'stop'; directory: string; sessionId: string }
  | {
    name: 'review';
    directory: string;
    sessionId: string;
    model: string;
    variant?: string | undefined;
    target:
      | { type: 'uncommittedChanges' }
      | { type: 'baseBranch'; branch: string }
      | { type: 'commit'; sha: string }
      | { type: 'custom'; instructions: string };
  };

export interface ConversationDeepseekCommandInput {
  sessionId: string;
  directory: string;
  line: string;
}
