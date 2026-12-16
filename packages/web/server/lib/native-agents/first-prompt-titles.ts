import { setTimeout as delay } from 'node:timers/promises';

import type { ClaudeSdkModule } from './claude/sdk.js';
import type { CodexRequestTitleInput } from './codex/auto-title.js';
import { titleSourceText } from './conversations/auto-title.js';
import { NATIVE_BACKEND_CLAUDE, NATIVE_BACKEND_CODEX, decodeNativeSessionId } from './ids.js';
import type { PromptPart } from './prompt-parts.js';
import type { NativeSessionRecord } from './records.js';
import type { NativeRegistry } from './registry.js';

const CLAUDE_TITLE_POLL_MS = 2_000;
const CLAUDE_TITLE_POLLS = 60;

export interface FirstPromptTitlesOptions {
  registry: Pick<NativeRegistry, 'getSession'>;
  loadSdk: () => Promise<Pick<ClaudeSdkModule, 'getSessionInfo'>>;
  publishSession: (sessionId: string, directory: string) => Promise<NativeSessionRecord | null>;
  codexTitles: { generateFromRequest: (input: CodexRequestTitleInput) => Promise<boolean> };
  sleep?: ((milliseconds: number) => Promise<void>) | undefined;
}

export const createFirstPromptTitles = ({
  registry,
  loadSdk,
  publishSession,
  codexTitles,
  sleep = async (milliseconds) => { await delay(milliseconds); },
}: FirstPromptTitlesOptions) => {
  const running = new Map<string, { controller: AbortController; done: Promise<void> }>();

  const publishClaudeTitle = async (sessionId: string, sessionUuid: string, directory: string, signal: AbortSignal): Promise<void> => {
    const sdk = await loadSdk();
    for (let poll = 0; poll < CLAUDE_TITLE_POLLS; poll += 1) {
      await sleep(CLAUDE_TITLE_POLL_MS);
      if (signal.aborted) return;
      if ((await sdk.getSessionInfo(sessionUuid, { dir: directory }))?.customTitle) {
        await publishSession(sessionId, directory);
        return;
      }
    }
  };

  const titleFirstPrompt = async (sessionId: string, directory: string, parts: readonly PromptPart[], signal: AbortSignal): Promise<void> => {
    const entry = await registry.getSession(sessionId);
    if (!entry || entry.confirmedAt !== undefined || entry.title !== undefined || signal.aborted) return;
    const decoded = decodeNativeSessionId(sessionId);
    if (decoded?.backend === NATIVE_BACKEND_CLAUDE && decoded.toolUseId === null) {
      await publishClaudeTitle(sessionId, decoded.sessionUuid, directory, signal);
    } else if (decoded?.backend === NATIVE_BACKEND_CODEX) {
      await codexTitles.generateFromRequest({ sessionId, directory, request: titleSourceText(parts), initialSession: entry });
    }
  };

  return {
    afterPrompt(sessionId: string, directory: string, parts: readonly PromptPart[]): Promise<void> {
      const existing = running.get(sessionId);
      if (existing) return existing.done;
      const controller = new AbortController();
      const done = titleFirstPrompt(sessionId, directory, parts, controller.signal).catch((error) => {
        console.warn('[native-agents] could not show the first title early:', sessionId, error instanceof Error ? error.message : error);
      }).finally(() => {
        if (running.get(sessionId)?.controller === controller) running.delete(sessionId);
      });
      running.set(sessionId, { controller, done });
      return done;
    },
    stop(): void {
      for (const { controller } of running.values()) controller.abort();
      running.clear();
    },
  };
};
