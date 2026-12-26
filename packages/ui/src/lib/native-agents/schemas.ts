// Boundary schemas for the native CLI session API (/api/native/*). The server
// projects native sessions into its own Session/Message/Part records; these
// schemas adapt that protocol to the shared UI domain, and `satisfies`
// keeps each schema's output assignable to the type the stores hold.

import type { SessionBackgroundTask } from '@/lib/opencode/events';
import type { Message, Part, Session, SessionStatus } from '@/lib/opencode/model';
import { z } from 'zod';

import { isNativeSessionId, nativeBackendSchema } from './ids';

const metadataSchema = z.record(z.string(), z.json());
const nativeSessionIdSchema = z.string().min(1).refine(isNativeSessionId);
const tokenUsageSchema = z.object({
  input: z.number(), output: z.number(), reasoning: z.number(),
  cache: z.object({ read: z.number(), write: z.number() }),
});
export const nativeMessageTokensSchema = tokenUsageSchema.extend({ total: z.number().optional() });

export const nativeSessionSchema = z.object({
  id: nativeSessionIdSchema,
  projectID: z.string(),
  directory: z.string().min(1),
  parentID: z.string().optional(),
  title: z.string(),
  agent: z.string().optional(),
  model: z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() }).optional(),
  cost: z.number().default(0),
  tokens: tokenUsageSchema.default(() => ({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })),
  time: z.object({ created: z.number(), updated: z.number(), archived: z.number().optional() }),
  metadata: metadataSchema.optional(),
  // A revert the next prompt has not committed yet: the UI hides the messages
  // from this one on and offers them back.
  revert: z.object({ messageID: z.string().min(1) }).optional(),
}) satisfies z.ZodType<Session>;

const userMessageSchema = z.object({
  id: z.string().min(1),
  sessionID: nativeSessionIdSchema,
  role: z.literal('user'),
  time: z.object({ created: z.number() }),
  agent: z.string(),
  model: z.object({ providerID: z.string(), modelID: z.string(), variant: z.string().optional() }),
  metadata: metadataSchema.optional(),
});

export const nativeMessageErrorSchema = z.discriminatedUnion('name', [
  z.object({ name: z.literal('MessageAbortedError'), data: z.object({ message: z.string() }) }),
  z.object({ name: z.literal('UnknownError'), data: z.object({ message: z.string() }) }),
]).transform((error) => ({
  type: error.name === 'MessageAbortedError' ? 'aborted' : error.name,
  message: error.data.message,
}));

const assistantMessageSchema = z.object({
  id: z.string().min(1),
  sessionID: nativeSessionIdSchema,
  role: z.literal('assistant'),
  metadata: metadataSchema.optional(),
  time: z.object({ created: z.number(), completed: z.number().optional() }),
  error: nativeMessageErrorSchema.optional(),
  parentID: z.string().min(1),
  modelID: z.string(),
  providerID: z.string(),
  mode: z.string(),
  agent: z.string(),
  path: z.object({ cwd: z.string(), root: z.string() }),
  summary: z.boolean().optional(),
  cost: z.number().optional(),
  tokens: nativeMessageTokensSchema.optional(),
  contextWindow: z.number().int().positive().optional(),
  contextCompaction: z.object({ used: z.number().int().nonnegative(), threshold: z.number().int().positive() }).optional(),
  variant: z.string().optional(),
  finish: z.enum(['stop', 'length', 'tool-calls', 'content-filter', 'error', 'unknown']).catch('unknown').optional(),
});

const compactionMessageSchema = z.object({
  id: z.string().min(1), sessionID: nativeSessionIdSchema, role: z.literal('compaction'),
  time: z.object({ created: z.number() }),
  status: z.enum(['running', 'completed', 'failed']), reason: z.enum(['auto', 'manual']),
  summary: z.string(), error: nativeMessageErrorSchema.optional(),
});

export const nativeMessageSchema = z.discriminatedUnion('role', [userMessageSchema, assistantMessageSchema, compactionMessageSchema]) satisfies z.ZodType<Message>;

const partBase = {
  id: z.string().min(1),
  sessionID: nativeSessionIdSchema,
  messageID: z.string().min(1),
};

const toolStateSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('running'),
    input: metadataSchema,
    title: z.string().optional(),
    metadata: metadataSchema.optional(),
    time: z.object({ start: z.number() }),
  }),
  z.object({
    status: z.literal('completed'),
    input: metadataSchema,
    output: z.string(),
    title: z.string(),
    metadata: metadataSchema,
    time: z.object({ start: z.number(), end: z.number() }),
  }),
  z.object({
    status: z.literal('error'),
    input: metadataSchema,
    error: z.string(),
    metadata: metadataSchema.optional(),
    time: z.object({ start: z.number(), end: z.number() }),
  }),
]);

export const nativePartSchema = z.discriminatedUnion('type', [
  z.object({
    ...partBase,
    type: z.literal('text'),
    text: z.string(),
    synthetic: z.boolean().optional(),
    time: z.object({ start: z.number(), end: z.number().optional() }).optional(),
    metadata: metadataSchema.optional(),
  }),
  z.object({
    ...partBase,
    type: z.literal('reasoning'),
    text: z.string(),
    time: z.object({ start: z.number(), end: z.number().optional() }),
    metadata: metadataSchema.optional(),
  }),
  z.object({
    ...partBase,
    type: z.literal('file'),
    mime: z.string(),
    filename: z.string().optional(),
    url: z.string(),
  }),
  z.object({
    ...partBase,
    type: z.literal('compaction'),
    auto: z.boolean(),
  }),
  z.object({
    ...partBase,
    type: z.literal('tool'),
    callID: z.string(),
    tool: z.string(),
    state: toolStateSchema,
    metadata: metadataSchema.optional(),
  }),
]) satisfies z.ZodType<Part>;

// A part the schemas reject is left out; a record whose message is malformed
// is left out as a whole. The rest of the page still renders.
const nativeMessageRecordSchema = z.object({
  info: nativeMessageSchema,
  parts: z.array(z.unknown()).transform((parts) => parts.flatMap((rawPart) => {
    const part = nativePartSchema.safeParse(rawPart);
    return part.success ? [part.data] : [];
  })),
});


export const nativeMessagePageSchema = z.object({
  records: z.array(z.unknown()).transform((records) => records.flatMap((rawRecord) => {
    const record = nativeMessageRecordSchema.safeParse(rawRecord);
    return record.success ? [record.data] : [];
  })),
  cursor: z.string().nullable(),
  complete: z.boolean(),
  childSessions: z.array(nativeSessionSchema),
  metadataComplete: z.boolean().optional(),
  historyRevision: z.number().int().nonnegative().optional(),
  historyUnavailable: z.boolean().optional(),
});

const sessionPartitionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), sessions: z.array(nativeSessionSchema) }),
  z.object({ status: z.literal('error'), message: z.string() }),
]);

export const nativeSessionListSchema = z.object({
  backends: z.object({
    claude: sessionPartitionSchema,
    codex: sessionPartitionSchema,
    deepseek: sessionPartitionSchema.optional(),
    // Older servers have no Antigravity adapter or partition.
    antigravity: sessionPartitionSchema.optional(),
  }),
  unified: sessionPartitionSchema.and(z.object({ unavailable: z.array(z.string()).optional() })).optional(),
});


const nativeModelSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  contextWindow: z.number().nullable(),
  outputLimit: z.number().nullable(),
  efforts: z.array(z.string()),
  defaultEffort: z.string().nullable(),
  // Concrete native slugs retained for selections made before family grouping.
  aliases: z.array(z.object({ id: z.string().min(1), variant: z.string().min(1).optional() })).optional(),
  // Older servers report only whether Codex offers the priority tier.
  fast: z.boolean().catch(false),
  serviceTiers: z.array(z.string()).optional(),
  // A server lists these only when prompts and plan handoffs accept a speed without a pinned effort.
  defaultEffortVariants: z.array(z.string()).optional(),
  input: z.object({ image: z.boolean(), pdf: z.boolean() }),
});

export type NativeModelDescriptor = z.infer<typeof nativeModelSchema>;

const catalogPartitionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), models: z.array(nativeModelSchema) }),
  z.object({
    status: z.literal('error'),
    message: z.string(),
    // Antigravity uses this to distinguish sign-in from other catalog failures.
    reason: z.literal('unauthenticated').optional(),
  }),
]);

export const nativeCatalogSchema = z.object({
  backends: z.object({
    claude: catalogPartitionSchema,
    codex: catalogPartitionSchema,
    deepseek: catalogPartitionSchema.optional(),
    antigravity: catalogPartitionSchema.optional(),
  }),
});

export const nativeCapabilitiesSchema = z.object({
  agentCombinations: z.boolean().optional(),
  delegationBackends: z.array(nativeBackendSchema).optional(),
  supported: z.literal(true),
  sessionMetadataPatch: z.boolean().optional(),
  unifiedSessions: z.boolean().optional(),
  unifiedBackends: z.array(nativeBackendSchema).optional(),
  multiModelRelay: z.boolean().optional(),
  relayBackends: z.array(nativeBackendSchema).optional(),
  backends: z.object({
    claude: z.object({
      cli: z.boolean(),
      tasks: z.object({
        checklist: z.boolean(),
        background: z.boolean(),
        output: z.boolean(),
        stop: z.boolean(),
      }).optional(),
    }),
    codex: z.object({
      cli: z.boolean(),
      // Absent means an older server that has no Codex task views at all.
      // `todos` arrived after `plan`, so a server that has the Codex task
      // views at all may still predate it.
      tasks: z.object({
        plan: z.boolean(),
        todos: z.boolean().optional(),
        background: z.boolean().optional(),
        stop: z.boolean().optional(),
      }).optional(),
    }),
    deepseek: z.object({
      cli: z.boolean(), blockedByEnterprise: z.boolean(),
      tasks: z.object({ checklist: z.boolean() }).optional(),
      actions: z.object({ revert: z.boolean(), delete: z.boolean(), fork: z.boolean() }),
    }).optional(),
    // Antigravity can read saved command tasks; it has no task-control protocol.
    antigravity: z.object({
      cli: z.boolean(),
      tasks: z.object({ checklist: z.boolean().optional(), background: z.boolean(), output: z.boolean(), stop: z.literal(false) }).optional(),
    }).optional(),
  }),
  registry: z.object({ reset: z.boolean(), resetAt: z.number().optional() }),
});

export const nativeSessionStatusSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('idle') }),
  z.object({ type: z.literal('busy') }),
  z.object({ type: z.literal('retry'), attempt: z.number(), message: z.string(), next: z.number() }),
]) satisfies z.ZodType<SessionStatus>;
export const nativeStatusSnapshotSchema = z.record(nativeSessionIdSchema, nativeSessionStatusSchema);

export const nativeBackgroundTaskSchema = z.object({
  id: z.string().min(1),
  type: z.string(),
  description: z.string(),
}) satisfies z.ZodType<SessionBackgroundTask>;
export const nativeChatDirectoriesSchema = z.object({ directories: z.array(z.string().min(1)) });
export const nativeBackgroundTaskSnapshotSchema = z.record(
  nativeSessionIdSchema,
  z.object({ directory: z.string().min(1), tasks: z.array(nativeBackgroundTaskSchema) }),
);

export const nativeCommandListSchema = z.object({
  commands: z.array(z.object({ name: z.string().min(1), description: z.string(), argumentHint: z.string() })),
  warnings: z.array(z.string()).optional(),
});

export const nativeCommandResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('accepted') }),
  z.object({
    kind: z.literal('output'),
    entries: z.array(z.object({ label: z.string(), detail: z.string(), command: z.string().optional() })),
    notices: z.array(z.string()),
  }),
]);

export const nativePromptAcceptedSchema = z.object({ accepted: z.literal(true) });
export const nativeRevertResultSchema = z.object({
  session: nativeSessionSchema,
  filesRestored: z.number().int().min(0),
  // The reverted prompt ran outside OpenChamber, so no snapshot of the files
  // before it exists: only the conversation goes back.
  conversationOnly: z.boolean(),
});
export const nativeAbortResultSchema = z.object({ aborted: z.boolean() });
export const nativeDeleteResultSchema = z.object({ deleted: z.literal(true) });
export const nativeQuestionRepliedSchema = z.object({ replied: z.literal(true) });
export const nativeQuestionRejectedSchema = z.object({ rejected: z.literal(true) });

export const nativePlanExecutionChoiceSchema = z.object({
  model: z.object({ providerID: z.string().min(1), modelID: z.string().min(1) }),
  variant: z.string().min(1).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
});

const elicitationFieldBase = { key: z.string().min(1), title: z.string().optional(), description: z.string().optional(), required: z.boolean().optional() };
const elicitationOptions = z.array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() }));
const elicitationNumeric = { minimum: z.number().optional(), maximum: z.number().optional(), default: z.number().optional() };
const elicitationField = z.discriminatedUnion('type', [
  z.object({ ...elicitationFieldBase, type: z.literal('boolean'), default: z.boolean().optional() }),
  z.object({ ...elicitationFieldBase, type: z.enum(['integer', 'number']), ...elicitationNumeric }),
  z.object({ ...elicitationFieldBase, type: z.literal('string'), options: elicitationOptions.optional(), custom: z.literal(false).optional(),
    minLength: z.number().int().nonnegative().optional(), maxLength: z.number().int().nonnegative().optional(),
    format: z.enum(['email', 'uri', 'date', 'date-time']).optional(), default: z.string().optional() }),
  z.object({ ...elicitationFieldBase, type: z.literal('multiselect'), options: elicitationOptions,
    minItems: z.number().int().nonnegative().optional(), maxItems: z.number().int().nonnegative().optional(), default: z.array(z.string()).optional() }),
]);
const elicitationForm = z.object({ title: z.string(), fields: z.array(elicitationField).max(64) });
export type NativeElicitationForm = z.infer<typeof elicitationForm>;

export const nativeQuestionSchema = z.object({
  id: z.string().min(1),
  sessionID: nativeSessionIdSchema,
  kind: z.enum(['claude-plan-exit', 'codex-plan-exit', 'deepseek-plan-exit', 'antigravity-plan-exit']).optional(),
  canSelectExecutionModel: z.boolean().optional(),
  executionPending: nativePlanExecutionChoiceSchema.optional(),
  form: elicitationForm.optional(),
  questions: z.array(z.object({
    question: z.string(),
    header: z.string(),
    options: z.array(z.object({ label: z.string(), description: z.string() })),
    multiple: z.boolean().optional(),
    planApproval: z.boolean().optional(),
  })),
  tool: z.object({ messageID: z.string(), callID: z.string() }).optional(),
});
export const nativeQuestionListSchema = z.array(nativeQuestionSchema);
export const nativeQuestionSnapshotSchema = z.union([
  nativeQuestionListSchema.transform((questions) => ({ questions, unavailableSessionIds: [] })),
  z.object({ questions: nativeQuestionListSchema, unavailableSessionIds: z.array(nativeSessionIdSchema).min(1) }),
]);
