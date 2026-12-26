import { z } from 'zod';
import { broadcastOwner } from '@/stores/messageQueueServer';

const upstreamIdSchema = z.string().regex(/^[0-9a-f]{12}$/);
const terminalSessionsChangedSchema = z.object({
  spaceId: upstreamIdSchema.optional(),
  nodeId: upstreamIdSchema.optional(),
}).refine(({ spaceId, nodeId }) => spaceId === undefined || nodeId === undefined);

export const terminalSessionOwner = (properties: unknown) => {
  const parsed = terminalSessionsChangedSchema.safeParse(properties ?? {});
  return parsed.success ? broadcastOwner(parsed.data.spaceId, parsed.data.nodeId) : null;
};
