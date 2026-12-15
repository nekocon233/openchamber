import type { Message, Part } from "@/lib/opencode/model"
import { olderMessagesCursor } from "@/lib/opencode/messageCursor"
import { isPendingInboxMessage } from "./optimistic"

export const INITIAL_USER_TURNS = 10
export const MAX_MESSAGE_PAGE_SIZE = 200

export type FetchedPage = {
  session: Message[]
  partsByMessageID: Map<string, Part[]>
  cursor: string | undefined
  complete: boolean
}

export const isUserMessage = (message: Message): boolean => message.role === "user"

export const hasUserMessage = (messages: Message[]): boolean => messages.some(isUserMessage)

const countUserMessages = (messages: Message[]): number => {
  let turns = 0
  for (const message of messages) if (isUserMessage(message)) turns += 1
  return turns
}

export const hasInitialTurns = (messages: Message[]): boolean => countUserMessages(messages) >= INITIAL_USER_TURNS

export const findHistoryTrimIndex = (messages: Message[], maxRecords: number): number => {
  let prompts = 0
  let cut = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (!isUserMessage(messages[index]) || isPendingInboxMessage(messages[index])) continue
    prompts += 1
    if (prompts >= INITIAL_USER_TURNS || messages.length - index >= maxRecords) {
      cut = index
      break
    }
  }
  while (cut > 0 && messages[cut - 1].role === "synthetic" && !isPendingInboxMessage(messages[cut - 1])) cut -= 1
  return cut > 0 ? cut : -1
}

type WindowGoal = {
  isSatisfied: (window: FetchedPage) => boolean
  targetTurns: number
}

export const refreshWindowGoal = (
  previousCoverage: { cursor: string | undefined; complete: boolean } | null,
  joinIDs: ReadonlySet<string>,
  firstCachedID: string | undefined,
): WindowGoal => {
  if (previousCoverage) {
    return {
      isSatisfied: (candidate) => candidate.session.some((message) => joinIDs.has(message.id)) || hasInitialTurns(candidate.session),
      targetTurns: INITIAL_USER_TURNS,
    }
  }
  if (firstCachedID) {
    return {
      isSatisfied: (candidate) => hasUserMessage(candidate.session)
        && (candidate.session.some((message) => message.id === firstCachedID) || hasInitialTurns(candidate.session)),
      targetTurns: INITIAL_USER_TURNS,
    }
  }
  return { isSatisfied: (candidate) => hasUserMessage(candidate.session), targetTurns: 1 }
}

export function trimToColdWindow(page: FetchedPage, keepNewest: number): FetchedPage {
  let prompts = 0
  let promptCut = 0
  for (let index = page.session.length - 1; index >= 0; index -= 1) {
    if (!isUserMessage(page.session[index])) continue
    prompts += 1
    if (prompts >= INITIAL_USER_TURNS) {
      promptCut = index
      break
    }
  }
  while (promptCut > 0 && page.session[promptCut - 1].role === "synthetic") promptCut -= 1
  const cut = Math.min(promptCut, Math.max(0, page.session.length - keepNewest))
  if (cut <= 0) return page
  const session = page.session.slice(cut)
  const kept = new Set(session.map((message) => message.id))
  const partsByMessageID = new Map([...page.partsByMessageID].filter(([messageID]) => kept.has(messageID)))
  return { ...page, session, partsByMessageID, cursor: olderMessagesCursor(session[0].id), complete: false }
}
