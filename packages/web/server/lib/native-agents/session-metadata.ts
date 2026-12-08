import { z } from 'zod';

import { invalidRequestError, sessionNotFoundError } from './errors.js';
import type { RegistrySessionEntry, NativeRegistry } from './registry.js';
import type { NativeSessionRecord } from './records.js';
import type { ConversationSessionAssist, ConversationSessionWork } from './conversations/runtime.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';

const metadataSchema = z.record(z.string(), z.json());
const namespaceSchema = metadataSchema.catch({});
const namespaceOf = (metadata: JsonObject) => namespaceSchema.parse(metadata.openchamber ?? {});
export const withSessionMetadataField = (metadata: JsonObject, field: 'work' | 'assist', value: JsonValue): JsonObject => ({
  ...metadata, openchamber: { ...namespaceOf(metadata), [field]: value },
});

export const withoutServerMetadata = (metadata: JsonObject) => {
  const namespace = namespaceOf(metadata);
  delete namespace.native;
  return metadataSchema.parse({ ...metadata, openchamber: namespace });
};

export const decorateNativeSessionMetadata = (
  record: NativeSessionRecord,
  entry: RegistrySessionEntry | null,
): NativeSessionRecord => {
  const stored = entry?.metadata ?? {};
  const native = { ...record.metadata.openchamber.native };
  if (entry?.agentConfiguration) native.agents = entry.agentConfiguration;
  const base = entry?.delegation ? { ...record, parentID: entry.delegation.parentID } : record;
  return {
    ...base,
    metadata: {
      ...record.metadata,
      ...stored,
      openchamber: { ...namespaceOf(record.metadata), ...namespaceOf(stored), native },
    },
  };
};

interface NativeSessionMetadataWriterOptions {
  registry: Pick<NativeRegistry, 'updateSession'>;
  assertDelegationRoot: (id: string) => Promise<void>;
  readSession: (id: string, directory: string) => Promise<NativeSessionRecord | null>;
  adoptSession: (id: string, directory: string) => Promise<void>;
  publishSession: (id: string, directory: string) => Promise<NativeSessionRecord | null>;
}

type MetadataChange = (current: JsonObject) => JsonObject | null;

export const createNativeSessionMetadataWriter = ({
  registry, assertDelegationRoot, readSession, adoptSession, publishSession,
}: NativeSessionMetadataWriterOptions) => {
  const commit = async (id: string, directory: string, change: MetadataChange): Promise<NativeSessionRecord> => {
    await adoptSession(id, directory);
    const saved = await registry.updateSession(id, {
      updateMetadata: (stored) => {
        const metadata = change(stored ?? {});
        return metadata ? withoutServerMetadata(metadata) : undefined;
      },
    });
    if (!saved) throw sessionNotFoundError(id);
    const record = await publishSession(id, directory);
    if (!record) throw sessionNotFoundError(id);
    return record;
  };

  const setField = (id: string, directory: string, field: 'assist' | 'work', value: JsonValue) => (
    commit(id, directory, (stored) => withSessionMetadataField(stored, field, value))
  );

  return {
    async updateSessionMetadata(id: string, directory: string, change: MetadataChange): Promise<NativeSessionRecord> {
      await assertDelegationRoot(id);
      const session = await readSession(id, directory);
      if (!session) throw sessionNotFoundError(id);
      if (session.parentID) throw invalidRequestError('Subagent metadata belongs to the parent session');
      return commit(id, session.directory, change);
    },
    setSessionAssist: (id: string, directory: string, assist: ConversationSessionAssist) => setField(id, directory, 'assist', assist),
    setSessionWork: (id: string, directory: string, work: ConversationSessionWork) => setField(id, directory, 'work', work),
  };
};
