import type { JsonObject } from '../../shared/json-values.js';
import { antigravityChecklistSnapshot } from '../antigravity/checklist.js';
import { invalidRequestError, NativeAgentError, sessionBusyError } from '../errors.js';
import { isUnifiedNativeSessionId as isConversationId, nativeBackendOfProviderId } from '../ids.js';
import type { NativeBackend } from '../ids.js';
import type { NativeChecklistSnapshot } from '../publisher.js';
import type { ConversationCodexCommandInput, ConversationDeepseekCommandInput } from './command-inputs.js';
import { readConversationSegment } from './history.js';
import type { ConversationHistory, ConversationNativeHistoryReader } from './history.js';
import type { ConversationManifest, ConversationSegment } from './store.js';

export interface ConversationTaskViewNative extends ConversationNativeHistoryReader {
  commands: (backend: NativeBackend, directory: string, sessionId?: string) => Promise<{ commands: Array<{ name: string; description: string; argumentHint?: string | undefined }> }>;
  codexCommand: (input: ConversationCodexCommandInput) => Promise<JsonObject>;
  deepseekCommand: (input: ConversationDeepseekCommandInput) => Promise<JsonObject>;
  checklist: (sessionId: string, directory: string) => Promise<NativeChecklistSnapshot>;
  plan: (sessionId: string, directory: string) => Promise<JsonObject>;
  codexTodos: (sessionId: string, directory: string) => Promise<JsonObject>;
  sessionTasks: (sessionId: string, directory: string) => Promise<JsonObject>;
  taskOutput: (sessionId: string, directory: string, taskId: string, generation: string) => Promise<JsonObject>;
  stopTask: (sessionId: string, directory: string, taskId: string, generation: string) => Promise<JsonObject>;
}

export interface ConversationTaskViewsOptions {
  native: ConversationTaskViewNative;
  load: () => Promise<void>;
  locked: <Result>(id: string, work: () => Promise<Result>) => Promise<Result>;
  assertStandalone: (id: string) => void;
  checkPolicy: () => void;
  assertQuiet: (manifest: ConversationManifest) => Promise<void>;
  sourceFor: (id: string, directory: string) => Promise<{ manifest: ConversationManifest; segment: ConversationSegment | undefined }>;
  historyOf: (manifest: ConversationManifest) => Promise<ConversationHistory>;
  checklistIdentity: (manifest: ConversationManifest, segment: ConversationSegment) => string;
  now: () => number;
}

export const createConversationTaskViews = ({
  native,
  load,
  locked,
  assertStandalone,
  checkPolicy,
  assertQuiet,
  sourceFor,
  historyOf,
  checklistIdentity,
  now,
}: ConversationTaskViewsOptions) => ({
  async commands(backend: NativeBackend, directory: string, id?: string) {
    if (!id || !isConversationId(id)) return native.commands(backend, directory, id);
    const { segment } = await sourceFor(id, directory);
    return native.commands(backend, directory, segment?.backend === backend ? segment.sessionId : undefined);
  },
  async codexCommand(input: ConversationCodexCommandInput): Promise<JsonObject> {
    if (!input.sessionId || !isConversationId(input.sessionId)) {
      await load();
      if (input.sessionId) assertStandalone(input.sessionId);
      return native.codexCommand(input);
    }
    const conversationId = input.sessionId;
    return locked(conversationId, async () => {
      const { manifest, segment } = await sourceFor(conversationId, input.directory);
      checkPolicy();
      if (segment?.backend !== 'codex') throw invalidRequestError('Send a message to Codex before using its session commands');
      if (input.name === 'review') {
        await assertQuiet(manifest);
        if (manifest.cut || manifest.admission) throw sessionBusyError();
      }
      return native.codexCommand({ ...input, sessionId: segment.sessionId });
    });
  },
  async deepseekCommand(input: ConversationDeepseekCommandInput): Promise<JsonObject> {
    if (!isConversationId(input.sessionId)) { await load(); assertStandalone(input.sessionId); return native.deepseekCommand(input); }
    return locked(input.sessionId, async () => {
      const { manifest, segment } = await sourceFor(input.sessionId, input.directory);
      checkPolicy();
      if (segment?.backend !== 'deepseek') throw invalidRequestError('Send a message to DeepSeek before using its session commands');
      if (manifest.cut || manifest.admission) throw sessionBusyError();
      return native.deepseekCommand({ ...input, sessionId: segment.sessionId });
    });
  },
  async checklist(id: string, directory: string): Promise<NativeChecklistSnapshot> {
    if (!isConversationId(id)) return native.checklist(id, directory);
    const { manifest, segment: active } = await sourceFor(id, directory);
    let segment = active ?? manifest.segments.at(-1);
    if (!segment) return { state: 'unavailable', reason: nativeBackendOfProviderId(manifest.selection.model.providerID) === 'antigravity' ? 'source_unknown' : 'unsupported' };
    if (segment.backend !== 'antigravity') return active
      ? native.checklist(active.sessionId, directory) : { state: 'unavailable', reason: 'unsupported' };
    let records;
    let complete;
    if (manifest.cut) {
      const history = await historyOf(manifest);
      const end = history.entries.findIndex((entry) => entry.record.info.id === manifest.cut);
      if (end === -1) throw invalidRequestError('Unknown conversation rewind point');
      const retained = history.entries.slice(0, end);
      const lastSegmentId = retained.at(-1)?.segmentId;
      segment = manifest.segments.find((entry) => entry.id === lastSegmentId);
      if (!segment || segment.backend !== 'antigravity') return { state: 'unavailable', reason: 'source_unknown' };
      const matchedSegmentId = segment.id;
      records = retained.filter((entry) => entry.segmentId === matchedSegmentId).map((entry) => entry.record);
      complete = history.metadataComplete;
    } else {
      const history = await readConversationSegment(native, manifest, segment);
      records = history.records;
      complete = history.metadataComplete;
    }
    const snapshot = antigravityChecklistSnapshot({ sessionId: segment.sessionId, records, complete, observedAt: now() });
    return snapshot.state === 'ready' ? { ...snapshot, identity: checklistIdentity(manifest, segment) } : snapshot;
  },
  async plan(id: string, directory: string): Promise<JsonObject> {
    if (!isConversationId(id)) return native.plan(id, directory);
    const { segment } = await sourceFor(id, directory);
    if (!segment) return { state: 'empty' };
    return native.plan(segment.sessionId, directory);
  },
  async codexTodos(id: string, directory: string): Promise<JsonObject> {
    if (!isConversationId(id)) return native.codexTodos(id, directory);
    const { segment } = await sourceFor(id, directory);
    if (!segment) return { state: 'unsupported', generation: null, revision: 0, todos: [] };
    return native.codexTodos(segment.sessionId, directory);
  },
  async sessionTasks(id: string, directory: string): Promise<JsonObject> {
    if (!isConversationId(id)) return native.sessionTasks(id, directory);
    const { segment } = await sourceFor(id, directory);
    if (!segment) return { state: 'unsupported', generation: null, revision: 0, tasks: [], omitted: 0 };
    return native.sessionTasks(segment.sessionId, directory);
  },
  async taskOutput(id: string, directory: string, taskId: string, generation: string): Promise<JsonObject> {
    if (!isConversationId(id)) return native.taskOutput(id, directory, taskId, generation);
    const { segment } = await sourceFor(id, directory);
    if (!segment) return { state: 'unavailable', reason: 'not_recorded' };
    return native.taskOutput(segment.sessionId, directory, taskId, generation);
  },
  async stopTask(id: string, directory: string, taskId: string, generation: string): Promise<JsonObject> {
    if (!isConversationId(id)) return native.stopTask(id, directory, taskId, generation);
    const { segment } = await sourceFor(id, directory);
    if (!segment) throw new NativeAgentError('Task stopping is unsupported', { status: 501, code: 'NATIVE_TASK_STOP_UNAVAILABLE' });
    return native.stopTask(segment.sessionId, directory, taskId, generation);
  },
});
