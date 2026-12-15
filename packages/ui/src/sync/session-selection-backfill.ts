import type { Message, Session } from "@/lib/opencode/model"

export function backfillSessionSelectionFromMessage(session: Session, info: Message): Session {
  if (info.role !== "assistant") return session
  const needsAgent = !session.agent && Boolean(info.agent)
  const needsModel = !session.model && Boolean(info.providerID && info.modelID)
  if (!needsAgent && !needsModel) return session
  const next: Session = { ...session }
  if (needsAgent) next.agent = info.agent
  if (needsModel) {
    next.model = info.variant
      ? { providerID: info.providerID, id: info.modelID, variant: info.variant }
      : { providerID: info.providerID, id: info.modelID }
  }
  return next
}
