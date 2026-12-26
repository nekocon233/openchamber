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
  '- Separate verified codebase facts from runtime or live-environment unknowns that belong in a read-only discovery step or user decision.',
  '- Do NOT call ExitPlanMode or plan-approval tools yet; other models will review and challenge your proposal next.',
  '- If a critical product or requirement ambiguity cannot be resolved from the codebase and truly requires the user before design can proceed, explain the concrete options and end with `RELAY_DECISION: needs_user`.',
].join('\n\n');

const reviewCycleRoundOf = (run: RelayRun): number => (run.turnsSpoken[run.activeIndex] ?? 0) + 1;

export const buildRelayReviewPrompt = (
  run: RelayRun,
  previous: RelayParticipant,
  next: RelayParticipant,
): string => {
  const prevLabel = relayParticipantDisplayLabel(previous);
  const nextLabel = relayParticipantDisplayLabel(next);
  const cycleRound = reviewCycleRoundOf(run);
  if (cycleRound >= 3) {
    return `[Multi-Model Relay · Round ${run.round} · Converge] ${nextLabel}, verify ${prevLabel}'s latest response against the codebase. Continue only for verified blocking defects (execution failure, data loss, or security issues) or a structural fix for one that needs verification; record non-blocking notes in the checklist and agree, or pause with needs_user if a user decision is required.`;
  }
  if (cycleRound === 2) {
    return `[Multi-Model Relay · Round ${run.round}] ${nextLabel}, verify ${prevLabel}'s latest response against the codebase, resolve concrete blocking issues, fold minor notes into the checklist, and converge the plan.`;
  }
  return `[Multi-Model Relay · Round ${run.round}] ${nextLabel}, review ${prevLabel}'s latest response in the conversation above, verify claims against the codebase, challenge weak points, answer open questions, and refine the plan.`;
};

export const buildRelayReviewInstructions = (
  run: RelayRun,
  previous: RelayParticipant,
  next: RelayParticipant,
): string => {
  const cycleRound = reviewCycleRoundOf(run);
  const convergenceRules: string[] = [];
  if (cycleRound === 1) {
    convergenceRules.push(
      '- Anti-sycophancy rule: do NOT agree out of politeness. Actively look for architectural flaws, missed edge cases, simpler alternatives, security or UX regressions, and unanswered questions.',
      '- Distinguish blocking defects (execution failure, data loss or corruption, security or policy violations, broken invariants) from minor polish or live-environment checks.',
    );
  } else if (cycleRound === 2) {
    convergenceRules.push(
      '- Anti-sycophancy with convergence discipline: stay honest, verify concrete fixes against the repository, and keep debating only blocking defects (execution failure, data loss or corruption, security or permission violations, or unverified major architectural changes).',
      '- Fold minor suggestions, optional polish, and unknowns that require live runtime or database inspection into the plan checklist and verification gates without forcing another round.',
    );
  } else {
    convergenceRules.push(
      `- Convergence phase (Round ${run.round}): do NOT expand scope, introduce speculative secondary edge cases, or keep debating polish.`,
      '- Continue ONLY for a verified blocking defect (execution failure, data loss or corruption, security or permission violation) or a structural fix for one that still needs verification.',
      '- If remaining uncertainty depends on live environment or database inspection that cannot be resolved from source code alone, capture it as a read-only discovery gate inside the plan and agree. If it requires a genuine user business or product choice, pause with `RELAY_DECISION: needs_user`.',
    );
  }

  let decisionRules: string[];
  if (cycleRound === 1) {
    decisionRules = [
      '- End your reply with EXACTLY ONE final status line on its own line:',
      '  - `RELAY_DECISION: continue` if you raised blocking critiques, major revisions, alternatives, or open questions that the next model should respond to.',
      '  - `RELAY_DECISION: agree` if you verified the latest plan and have no remaining blocking objections (minor notes can stay in your reply as checklist items).',
      '  - `RELAY_DECISION: needs_user` ONLY if there is an unresolvable product or requirement decision that only the user can make (clearly summarize the options and trade-offs right above the line).',
    ];
  } else if (cycleRound === 2) {
    decisionRules = [
      '- End your reply with EXACTLY ONE final status line on its own line:',
      '  - `RELAY_DECISION: continue` ONLY if you found a verified blocking defect (execution failure, data loss or corruption, security or permission issue) or introduced an unreviewed major architectural change that the next model must verify.',
      '  - `RELAY_DECISION: agree` if no blocking defect remains, including when you adopted the previous speaker\'s verified fixes and recorded non-blocking suggestions or runtime checks in the plan checklist.',
      '  - `RELAY_DECISION: needs_user` if a genuine product, business, or policy decision blocks planning and only the user can choose (clearly summarize the options and trade-offs right above the line).',
    ];
  } else {
    decisionRules = [
      '- End your reply with EXACTLY ONE final status line on its own line:',
      '  - `RELAY_DECISION: continue` ONLY for a verified blocking defect (execution failure, data loss or corruption, security or permission violation) or a structural fix for one that still requires verification.',
      '  - `RELAY_DECISION: agree` if no blocking defect remains, recording any non-blocking notes or live-environment checks in the plan checklist.',
      '  - `RELAY_DECISION: needs_user` if a genuine product, business, or policy decision blocks planning and only the user can choose (clearly summarize the options and trade-offs right above the line).',
    ];
  }

  return [
    `You are ${relayParticipantDisplayLabel(next)}, participating in Round ${run.round} of an automated multi-model design relay inside OpenChamber.`,
    `Participants in speaking order:\n${formatRoster(run.participants)}`,
    `The previous speaker was ${relayParticipantDisplayLabel(previous)}.`,
    'Rules for this turn:',
    '- Stay strictly in read-only Plan mode. Do NOT modify files or execute implementation changes.',
    '- Verify claims against the actual repository before accepting or rejecting them.',
    ...convergenceRules,
    '- If another participant asked you questions or challenged your earlier points, answer them directly with evidence and concrete revisions.',
    '- Do NOT call ExitPlanMode or plan-approval tools during review rounds.',
    ...decisionRules,
  ].join('\n\n');
};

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
