import type { Message, Part } from '@/lib/opencode/model';

export type FetchedPage = {
  session: Message[]
  partsByMessageID: Map<string, Part[]>
  cursor: string | undefined
  complete: boolean
  metadataComplete?: boolean
  historyUnavailable?: boolean
  historyRevision?: number
}
