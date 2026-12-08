import type { JsonValue } from '../../shared/json-values.js';
import type { NativeSessionRecord } from '../records.js';
import { isUnifiedNativeSessionId } from '../ids.js';
import { withSessionMetadataField, withoutServerMetadata, type createNativeSessionMetadataWriter } from '../session-metadata.js';
import type { ConversationMetadataUpdate, ConversationSessionAssist, ConversationSessionWork } from './runtime.js';
import type { ConversationManifest, ConversationStore } from './store.js';

interface ConversationMetadataOptions {
  native: ReturnType<typeof createNativeSessionMetadataWriter>;
  load: () => Promise<void>;
  assertStandalone: (id: string) => void;
  get: (id: string, directory: string) => ConversationManifest;
  update: ConversationStore['update'];
  publish: (manifest: ConversationManifest) => NativeSessionRecord;
  recordOf: (manifest: ConversationManifest) => NativeSessionRecord;
}

export const createConversationMetadataWriter = ({
  native, load, assertStandalone, get, update, publish, recordOf,
}: ConversationMetadataOptions) => {
  const commit = async (id: string, directory: string, change: ConversationMetadataUpdate): Promise<NativeSessionRecord> => {
    await load();
    get(id, directory);
    let changed = false;
    const saved = await update(id, (current) => {
      const metadata = change(current.metadata);
      if (!metadata) return null;
      current.metadata = withoutServerMetadata(metadata);
      changed = true;
      return current;
    });
    return changed ? publish(saved) : recordOf(saved);
  };
  const setField = (id: string, directory: string, field: 'work' | 'assist', value: JsonValue) => (
    commit(id, directory, (metadata) => withSessionMetadataField(metadata, field, value))
  );

  return {
    async updateSessionMetadata(id: string, directory: string, change: ConversationMetadataUpdate): Promise<NativeSessionRecord> {
      if (isUnifiedNativeSessionId(id)) return commit(id, directory, change);
      await load();
      assertStandalone(id);
      return native.updateSessionMetadata(id, directory, change);
    },
    setSessionAssist: (id: string, directory: string, assist: ConversationSessionAssist) => isUnifiedNativeSessionId(id)
      ? setField(id, directory, 'assist', assist)
      : native.setSessionAssist(id, directory, assist),
    setSessionWork: (id: string, directory: string, work: ConversationSessionWork) => isUnifiedNativeSessionId(id)
      ? setField(id, directory, 'work', work)
      : native.setSessionWork(id, directory, work),
  };
};
