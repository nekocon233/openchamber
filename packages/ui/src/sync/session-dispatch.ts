import type { ContextPartMetadata } from "@/lib/messages/contextParts";
import type { Metadata, Session } from "@/lib/opencode/model";
import { opencodeClient, type SkillMentions } from "@/lib/opencode/client";
import { buildSkillMentionInstruction } from "@/lib/skillMentionInstruction";
import { filesForModel } from "./model-attachment-paths";
import { parseLeadingSlash } from "./slash-invocation";
import { resolveSlashRoute } from "./slash-route";
import type { MessageIds, SlashRoute } from "./send-message-options";
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore";
import { normalizePath } from "@/lib/pathNormalization";
import { getSyncSessions, getAllSyncSessions, getSyncSessionDirectory } from "./sync-refs";
import { resolveCheckedSendSelection } from "./session-selection";
import { optimisticSend, commitStagedRevert, commitSessionRevert, waitForPendingRevert } from "./session-actions";
import { captureRuntimeInstance, getRuntimeEndpointGeneration, getRuntimeKey, RuntimeContextChangedError } from "@/lib/runtime-switch";
import type { NativeAgentModel } from "@/lib/native-agents/combinations";
import type { NativeRelayParticipant } from "@/lib/native-agents/relay";
import type { NativeRelayStartRequest } from "@/lib/api/types";
import { nativePromptRequest, nativeSendMessageId, sendNativePrompt } from "./native-send";
import { getRegisteredRuntimeAPIs } from "@/contexts/runtimeAPIRegistry";
import { NativeAgentsUnsupportedError } from "@/lib/native-agents/errors";
import { isNativeSessionId } from "@/lib/native-agents/ids";

export type ExpectedRuntimeContext = { runtimeKey: string; generation: number }

export const assertExpectedRuntimeContext = (expected?: ExpectedRuntimeContext): void => {
  if (
    expected
    && (
      getRuntimeKey() !== expected.runtimeKey
      || getRuntimeEndpointGeneration() !== expected.generation
    )
  ) throw new RuntimeContextChangedError()
}

export async function routeMessage(params: {
  runtimeKey?: string
  isCurrentRuntime?: () => boolean
  sessionId: string
  directory?: string | null
  content: string
  providerID: string
  modelID: string
  agent?: string
  agentMentionName?: string
  variant?: string | null
  keepSessionModel?: boolean
  keepSessionAgent?: boolean
  shownModelFallback?: boolean
  messageIds?: MessageIds
  slashRoute?: SlashRoute
  inputMode?: "normal" | "shell"
  files?: Array<{ type: "file"; mime: string; url: string; filename: string }>
  additionalParts?: Array<{ id?: string; text: string; synthetic?: boolean; metadata?: ContextPartMetadata; files?: Array<{ type: "file"; mime: string; url: string; filename: string }>; systemContext?: 'session-knowledge' | 'feature-instructions' }>
  appendSubmissions?: () => void
  delivery?: 'steer' | 'queue'
  preserveModelSelection?: boolean
  interruptAntigravity?: boolean
  expectedNativeSource?: string
  subagentModel?: NativeAgentModel | null
  relayParticipants?: NativeRelayParticipant[]
  messageId?: string
  expectedRuntime?: ExpectedRuntimeContext
  skills?: SkillMentions
  metadata?: Metadata
  sessionKnowledge?: Promise<string | void>
  ready?: Promise<unknown>;
  beforeSend?: () => void | Promise<void>;
  onMessageMinted?: (messageId: string) => void;
  markBusy?: boolean
}): Promise<'command' | 'prompt' | 'shell'> {
  const requestRuntimeKey = params.runtimeKey ?? params.expectedRuntime?.runtimeKey
  const isCurrentRuntime = params.isCurrentRuntime ?? captureRuntimeInstance()
  const assertRuntimeCurrent = () => {
    assertExpectedRuntimeContext(params.expectedRuntime)
    if (requestRuntimeKey !== undefined && requestRuntimeKey !== getRuntimeKey()) {
      throw new Error("Message was not sent because the runtime changed.")
    }
    if (!isCurrentRuntime()) {
      throw new Error("Message was not sent because the runtime changed.")
    }
  }
  assertRuntimeCurrent()
  if (params.delivery === 'queue') throw new Error('Queue delivery must be handled by the OpenChamber follow-up queue')
  if (isNativeSessionId(params.sessionId)) return routeNativeMessage(params)
  const requestDirectory = params.directory ?? undefined
  const sendDirectory = () => getAuthoritativeSessionDirectory(params.sessionId) ?? requestDirectory
  const sendSelection = () => resolveCheckedSendSelection(params.sessionId, sendDirectory(), {
    providerID: params.providerID,
    modelID: params.modelID,
    variant: params.variant,
    agent: params.agent,
    keepSessionModel: params.keepSessionModel,
    shownModelFallback: params.shownModelFallback,
    keepSessionAgent: params.keepSessionAgent,
  })
  const contextItems = (params.additionalParts ?? [])
    .filter((part) => part.text.trim().length > 0)
    .map((part) => ({ id: part.id, text: part.text, metadata: part.metadata }))
  const skillInstructionContext = (): Array<{ id?: string; text: string }> => {
    const text = params.skills?.names.length ? params.skills.instructionFor(params.skills.names) : null
    return text ? [{ id: params.messageIds?.skillInstruction(params.skills!.names), text }] : []
  }
  if (params.inputMode === "shell") {
    await params.ready
    assertRuntimeCurrent()
    await params.beforeSend?.()
    await commitStagedRevert(params.sessionId, sendDirectory())
    await opencodeClient.shellSession({
      runtimeKey: requestRuntimeKey,
      sessionId: params.sessionId,
      directory: sendDirectory(),
      command: params.content,
    })
    return 'shell'
  }

  const sendFiles = await filesForModel(
    params,
    [...(params.files ?? []), ...(params.additionalParts ?? []).flatMap((part) => part.files ?? [])],
    requestDirectory,
    isCurrentRuntime,
  )

  let promptContent = params.content
  let skills = params.skills
  const parsedSlash = parseLeadingSlash(params.content)
  if (parsedSlash) {
    const slashRoute = params.slashRoute ?? await resolveSlashRoute(params.content, requestDirectory)
    if (slashRoute.kind === "command") {
      await params.ready
      assertRuntimeCurrent()
      await waitForPendingRevert(params.sessionId, sendDirectory())
      assertRuntimeCurrent()
      params.appendSubmissions?.()
      const knowledge = await params.sessionKnowledge
      assertRuntimeCurrent()
      const commandContext = [...(knowledge ? [{ text: knowledge }] : []), ...contextItems, ...skillInstructionContext()]
      const revertStaged = getSyncSessions(sendDirectory()).some((session) => session.id === params.sessionId && session.revert)
      await opencodeClient.sendCommand({
        runtimeKey: requestRuntimeKey,
        id: params.sessionId,
        resolveSelection: sendSelection,
        command: slashRoute.name,
        arguments: parsedSlash.argumentsText,
        files: sendFiles,
        context: commandContext.length > 0 ? commandContext : undefined,
        delivery: params.delivery,
        directory: sendDirectory(),
        beforeSend: params.beforeSend,
        commitRevert: revertStaged ? () => commitSessionRevert(params.sessionId, sendDirectory()) : undefined,
      })
      return 'command'
    }

    if (slashRoute.kind === "skill") {
      promptContent = `/${slashRoute.name}${parsedSlash.rest}`
      skills = {
        names: [...new Set([slashRoute.name, ...(params.skills?.names ?? [])])],
        instructionFor: params.skills?.instructionFor ?? buildSkillMentionInstruction,
      }
    }
  }

  const sendSkills = skills
    ? { ...skills, instructionId: params.messageIds?.skillInstruction }
    : undefined

  await optimisticSend({
    messageId: params.messageId,
    messageIds: params.messageIds,
    expectedRuntime: params.expectedRuntime,
    runtimeKey: requestRuntimeKey,
    sessionId: params.sessionId,
    content: promptContent,
    directory: requestDirectory,
    files: sendFiles,
    context: contextItems,
    ready: params.ready,
    leadingContext: params.sessionKnowledge?.then((text) => text ? { text } : null),
    markBusy: params.markBusy,
    steer: params.delivery === 'steer',
    appendSubmissions: params.appendSubmissions,
    onOptimisticInsert: params.onMessageMinted,
    send: async (messageID, context, commitRevert) => {
      assertRuntimeCurrent()
      return opencodeClient.sendMessage({
        runtimeKey: requestRuntimeKey,
        id: params.sessionId,
        providerID: params.providerID,
        resolveSelection: sendSelection,
        text: promptContent,
        agentMentions: params.agentMentionName ? [{ name: params.agentMentionName }] : undefined,
        files: sendFiles,
        context: context.length > 0 ? context : undefined,
        metadata: params.metadata,
        delivery: params.delivery,
        messageId: messageID,
        directory: sendDirectory(),
        skills: sendSkills,
        beforeSend: params.beforeSend,
        commitRevert,
      }).then(() => {})
    },
  })
  return 'prompt'
}

async function routeNativeMessage(params: Parameters<typeof routeMessage>[0]): Promise<'prompt'> {
  if (params.inputMode === "shell") throw new Error("Shell mode is not available in native CLI sessions")
  const nativeAgents = getRegisteredRuntimeAPIs()?.nativeAgents
  if (!nativeAgents?.supported) throw new NativeAgentsUnsupportedError()
  const directory = params.directory
  if (!directory) throw new Error("The native session's directory is unknown")
  await optimisticSend({
    runtimeKey: params.runtimeKey ?? params.expectedRuntime?.runtimeKey,
    sessionId: params.sessionId,
    content: params.content,
    providerID: params.providerID,
    modelID: params.modelID,
    agent: params.agent,
    directory,
    files: params.files,
    appendSubmissions: params.appendSubmissions,
    messageId: nativeSendMessageId(params.sessionId, params.messageId),
    expectedRuntime: params.expectedRuntime,
    ready: params.ready,
    onOptimisticInsert: params.onMessageMinted,
    send: (messageID) => {
      assertExpectedRuntimeContext(params.expectedRuntime)
      params.beforeSend?.()
      const request = nativePromptRequest({
        directory,
        messageID,
        content: params.content,
        files: params.files,
        additionalParts: params.additionalParts,
        providerID: params.providerID,
        modelID: params.modelID,
        variant: params.variant ?? undefined,
        agent: params.agent,
        preserveSelection: params.preserveModelSelection,
        subagentModel: params.subagentModel,
      })
      if (params.relayParticipants && params.relayParticipants.length >= 2) {
        const startRequest: NativeRelayStartRequest = {
          directory,
          messageID,
          parts: request.parts,
          participants: params.relayParticipants,
        }
        if (request.instructions) startRequest.instructions = request.instructions
        return nativeAgents.startRelay(params.sessionId, startRequest).then(() => undefined)
      }
      return sendNativePrompt(nativeAgents, params.sessionId, request, params.interruptAntigravity, params.expectedNativeSource)
    },
  })
  return 'prompt'
}

export const resolveDirectoryKey = (session: Session): string | null => {
  const sessionRecord = session as Session & {
    directory?: string | null
    project?: { worktree?: string | null } | null
  }
  return normalizePath(sessionRecord.directory ?? null)
    ?? normalizePath(sessionRecord.project?.worktree ?? null)
}

export const getAuthoritativeSessionDirectory = (sessionId: string): string | null => {
  const target = getAllSyncSessions().find((s) => s.id === sessionId)
  const recordDirectory = target ? resolveDirectoryKey(target) : null
  if (recordDirectory) return normalizePath(recordDirectory)
  const globalSession = useGlobalSessionsStore.getState().entityById.get(sessionId)
  const globalDirectory = normalizePath(globalSession?.directory)
  if (globalDirectory) return globalDirectory
  const owningDirectory = getSyncSessionDirectory(sessionId)
  return owningDirectory ? normalizePath(owningDirectory) : null
}
