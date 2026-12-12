import { z } from "zod"
import type { ToolInput } from "./model"
import { normalizeToolName, type ToolName } from "./tool-name"

export type ChecklistToolItemStatus = "pending" | "in_progress" | "completed" | "skipped" | "failed"
export type ChecklistToolItem = { id: string; content: string; status: ChecklistToolItemStatus }

const checklistToolItemSchema = z.object({
  id: z.string().min(1),
  content: z.string().refine((value) => value.trim().length > 0),
  status: z.enum(["pending", "in_progress", "completed"]),
})

const checklistToolInputSchema = z.object({
  todos: z.array(checklistToolItemSchema).max(2000)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
})

const nativeStepSchema = z.object({
  title: z.string().trim().min(1),
  status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
})

const nativeStepsArraySchema = z.union([
  z.array(nativeStepSchema).max(2000),
  z.string().transform((text, context) => {
    try {
      return JSON.parse(text)
    } catch {
      context.addIssue({ code: "custom", message: "Invalid JSON steps" })
      return z.NEVER
    }
  }).pipe(z.array(nativeStepSchema).max(2000)),
])

const nativeStepsInputSchema = z.object({ steps: nativeStepsArraySchema })

export const isChecklistTool = (toolName: ToolName): boolean => {
  const normalized = normalizeToolName(toolName)
  return normalized === "openchamber_checklist_update_checklist" || normalized === "update_steps"
}

export function checklistToolItems(input: ToolInput | undefined): ChecklistToolItem[] | null {
  const parsed = checklistToolInputSchema.safeParse(input)
  if (parsed.success) return parsed.data.todos
  const steps = nativeStepsInputSchema.safeParse(input)
  if (!steps.success) return null
  return steps.data.steps.map((step, index) => ({
    id: `step-${index + 1}`,
    content: step.title,
    status: step.status === "done" ? "completed" : step.status,
  }))
}

const AGY_GENERATED_IMAGE_PATH_RE = /^[ \t]*Generated image is saved at[ \t]+(.+?)\.?[ \t]*$/gim

export function agyGeneratedImagePaths(output: string): string[] {
  const paths: string[] = []
  for (const match of output.matchAll(AGY_GENERATED_IMAGE_PATH_RE)) {
    const target = match[1]?.trim()
    if (target) paths.push(target)
  }
  return [...new Set(paths)]
}

const generateImageInputSchema = z.object({
  ImageName: z.string().trim().min(1).optional().catch(undefined),
  Prompt: z.string().trim().min(1).optional().catch(undefined),
  prompt: z.string().trim().min(1).optional().catch(undefined),
}).catch({})

export function describeGenerateImageInput(input: ToolInput | undefined): string | undefined {
  const parsed = generateImageInputSchema.parse(input ?? {})
  const rawPrompt = parsed.Prompt ?? parsed.prompt
  const promptLine = rawPrompt ? rawPrompt.split(/\r?\n/)[0]?.trim() : undefined
  const label = [parsed.ImageName, promptLine].filter(Boolean).join(" · ")
  return label || undefined
}
