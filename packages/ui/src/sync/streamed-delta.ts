import type { Part } from "@/lib/opencode/model"

export function appendNonOverlappingDelta(existingValue: string | undefined, delta: string) {
  if (!existingValue || delta.length === 0) return (existingValue ?? "") + delta
  if (existingValue.endsWith(delta)) return existingValue

  const maxOverlap = Math.min(existingValue.length, delta.length)
  for (let overlap = maxOverlap; overlap > 0; overlap--) {
    if (existingValue.endsWith(delta.slice(0, overlap))) {
      return existingValue + delta.slice(overlap)
    }
  }

  return existingValue + delta
}

export function getUpdatedDeltaFields(previous: Part, next: Part): string[] {
  if (previous.type !== next.type) return []
  if (next.type !== "text" && next.type !== "reasoning") return []
  if (previous.type !== "text" && previous.type !== "reasoning") return []
  const previousValue = previous.text
  const nextValue = next.text
  if (previousValue.length === 0 || nextValue.length === 0) return []
  if (nextValue === previousValue || nextValue.startsWith(previousValue) || previousValue.startsWith(nextValue)) {
    return ["text"]
  }
  return []
}
