export type SetCurrentSessionOptions = {
  transition?: "submitted-draft" | "restored"
  keepSingleProject?: boolean
  confirmedDirectory?: boolean
  onSelected?: () => void
}
