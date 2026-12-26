import type { NativeMessageRecord, NativePart } from '../records.js';
import { relayParticipantDisplayLabel } from './types.js';
import type { RelayDecision, RelayParticipant, RelayRun } from './types.js';

const DECISION_LINE = /^\s*(?:[*_`>#-]+\s*)*RELAY_DECISION\s*:\s*(continue|agree|needs_user)\b(?:[*_`.\s]*)$/i;
const MAX_REASON_CHARS = 1600;

export interface ParsedRelayDecision {
  decision: RelayDecision | null;
  body: string;
  needsUserReason?: string | undefined;
}

export const parseRelayDecision = (rawText: string): ParsedRelayDecision => {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let matchIndex = -1;
  let decision: RelayDecision | null = null;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    const matched = DECISION_LINE.exec(line);
    if (matched) {
      matchIndex = index;
      const value = matched[1]?.toLowerCase();
      if (value === 'continue' || value === 'agree' || value === 'needs_user') {
        decision = value;
      }
      break;
    }
  }
  const body = matchIndex >= 0
    ? [...lines.slice(0, matchIndex), ...lines.slice(matchIndex + 1)].join('\n').trim()
    : rawText.trim();
  if (decision !== 'needs_user') {
    return { decision, body };
  }
  const trimmedBody = body || rawText.trim();
  const paragraphs = trimmedBody.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const tail = paragraphs.slice(-2).join('\n\n') || trimmedBody;
  return {
    decision,
    body,
    needsUserReason: tail.slice(0, MAX_REASON_CHARS),
  };
};

export interface TurnReplyOutcome {
  text: string;
  error?: string | undefined;
  completed: boolean;
}

export const extractTurnReply = (
  records: ReadonlyArray<NativeMessageRecord>,
  afterMessageId: string,
  fallbackPlanText?: string,
): TurnReplyOutcome => {
  const startIndex = records.findIndex((record) => record.info.role === 'user' && record.info.id === afterMessageId);
  const slice = startIndex >= 0 ? records.slice(startIndex + 1) : [];
  const assistants = slice.filter((record) => record.info.role === 'assistant');
  const last = assistants.at(-1);
  if (!last || last.info.role !== 'assistant') {
    if (fallbackPlanText?.trim()) return { text: fallbackPlanText.trim(), completed: true };
    return { text: '', completed: false };
  }
  const errorMessage = last.info.error?.data?.message;
  const text = assistants
    .flatMap((record) => record.parts)
    .filter((part): part is Extract<NativePart, { type: 'text' }> => part.type === 'text' && !part.synthetic)
    .map((part) => part.text)
    .join('\n\n')
    .trim();
  const completed = last.info.time.completed !== undefined || Boolean(errorMessage) || Boolean(text) || Boolean(fallbackPlanText?.trim());
  const resolvedText = text || fallbackPlanText?.trim() || '';
  return errorMessage
    ? { text: resolvedText, error: errorMessage, completed }
    : { text: resolvedText, completed };
};

const formatRoster = (participants: ReadonlyArray<RelayParticipant>): string => (
  participants.map((participant, index) => `${index + 1}. ${relayParticipantDisplayLabel(participant)}`).join('\n')
);

export const buildProposalInstructions = (run: RelayRun, speaker: RelayParticipant): string => [
  `You are ${relayParticipantDisplayLabel(speaker)}, acting as member #1 (initial proposer and final synthesizer) in an automated multi-model design relay inside OpenChamber.`,
  `Participants in speaking order:\n${formatRoster(run.participants)}`,
  'Rules for this turn:',
  '- Stay strictly in read-only Plan mode. Do NOT modify files, run mutating git commands, or start implementation.',
  '- Inspect the codebase as needed and write a concrete, grounded initial proposal answering the user request.',
  '- Do NOT call ExitPlanMode or plan-approval tools yet; other models will review and challenge your proposal next.',
  '- If a critical product or requirement ambiguity cannot be resolved from the codebase and truly requires the user before design can proceed, explain the concrete options and end with `RELAY_DECISION: needs_user`.',
].join('\n\n');

export const buildRelayReviewPrompt = (
  run: RelayRun,
  previous: RelayParticipant,
  next: RelayParticipant,
): string => (
  `[Multi-Model Relay · Round ${run.round}] ${relayParticipantDisplayLabel(next)}, review ${relayParticipantDisplayLabel(previous)}'s latest response in the conversation above, verify claims against the codebase, challenge weak points, answer open questions, and refine the plan.`
);

export const buildRelayReviewInstructions = (
  run: RelayRun,
  previous: RelayParticipant,
  next: RelayParticipant,
): string => [
  `You are ${relayParticipantDisplayLabel(next)}, participating in Round ${run.round} of an automated multi-model design relay inside OpenChamber.`,
  `Participants in speaking order:\n${formatRoster(run.participants)}`,
  `The previous speaker was ${relayParticipantDisplayLabel(previous)}.`,
  'Rules for this turn:',
  '- Stay strictly in read-only Plan mode. Do NOT modify files or execute implementation changes.',
  '- Verify assumptions against the actual repository instead of taking prior claims at face value.',
  '- Anti-sycophancy rule: do NOT agree out of politeness. Actively look for architectural flaws, missed edge cases, simpler alternatives, security or UX regressions, and unanswered questions.',
  '- If another participant asked you questions or challenged your earlier points, answer them directly with evidence and concrete revisions.',
  '- Do NOT call ExitPlanMode or plan-approval tools during review rounds.',
  '- End your reply with EXACTLY ONE final status line on its own line:',
  '  - `RELAY_DECISION: continue` if you raised critiques, revisions, alternatives, or follow-up questions that the next model should respond to.',
  '  - `RELAY_DECISION: agree` ONLY if you verified the latest revised plan and have zero remaining substantive objections.',
  '  - `RELAY_DECISION: needs_user` ONLY if there is an unresolvable product/requirement decision that only the user can make (clearly summarize the options and trade-offs right above the line).',
].join('\n\n');

export const buildSynthesizePrompt = (run: RelayRun, summarizer: RelayParticipant): string => (
  `[Multi-Model Relay · Final Synthesis] ${relayParticipantDisplayLabel(summarizer)}, synthesize the full multi-model discussion above into one complete, self-contained final implementation plan ready for user approval.`
);

export const buildSynthesizeInstructions = (run: RelayRun, summarizer: RelayParticipant): string => [
  `You are ${relayParticipantDisplayLabel(summarizer)}, acting as the final synthesizer for this multi-model design relay.`,
  `Participants:\n${formatRoster(run.participants)}`,
  'Rules for this synthesis turn:',
  '- Stay strictly in read-only Plan mode. Do NOT edit files yet.',
  '- Produce ONE clear, complete, execution-ready final plan in the user\'s language, incorporating every adopted critique, verified file path, edge case, and verification step from the discussion.',
  '- Briefly note any key trade-offs resolved during the cross-review.',
  '- Do NOT call ExitPlanMode or plan-approval tools; OpenChamber displays its unified execution bar once your summary completes.',
  '- Do NOT include a `RELAY_DECISION:` line.',
].join('\n\n');

export const buildExecutePrompt = (): string => (
  'The user approved the synthesized plan from the multi-model discussion. Implement it now.'
);

export const buildExecuteInstructions = (run: RelayRun): string | undefined => {
  const plan = run.finalPlan?.trim();
  if (!plan) return undefined;
  return `Execute the approved final plan below in Build mode. Follow every agreed architectural decision, edge case, and verification step:\n\n${plan}`;
};
