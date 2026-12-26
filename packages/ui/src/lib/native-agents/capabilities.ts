import { isNativeSessionId, isUnifiedNativeSessionId, nativeBackendOfSessionId, type NativeBackend } from './ids';
import { z } from 'zod';
import type { Session } from '@/lib/opencode/model';

const guardedActions = z.object({ openchamber: z.object({ native: z.object({
  actions: z.object({ revert: z.boolean(), delete: z.boolean(), fork: z.boolean().optional() }),
}) }) });

const activityMetadata = z.object({ openchamber: z.object({ native: z.object({ activityKnown: z.boolean() }) }) });

/** Servers predating backend negotiation support the original three CLIs. */
export const supportsUnifiedNativeBackend = (capabilities: { unifiedSessions?: boolean; unifiedBackends?: NativeBackend[] }, backend: NativeBackend): boolean => (
  capabilities.unifiedSessions === true && (capabilities.unifiedBackends?.includes(backend) ?? ['claude', 'codex', 'deepseek'].includes(backend))
);

export const supportsNativeRelayBackend = (
  capabilities: { multiModelRelay?: boolean; relayBackends?: NativeBackend[] },
  backend: NativeBackend,
): boolean => (
  capabilities.multiModelRelay === true && Boolean(capabilities.relayBackends?.includes(backend))
);

/** A directory's idle snapshot cannot prove that an unobserved agy child finished. */
export const hasUnknownAntigravityActivity = (session: Session): boolean =>
  Boolean(session.parentID) && nativeBackendOfSessionId(session.id) === 'antigravity'
  && activityMetadata.safeParse(session.metadata).data?.openchamber.native.activityKnown !== true;

/** Session actions that depend on OpenCode or a native backend owning the operation. */
type SessionActionSupport = { share: boolean; moveToWorktree: boolean; revert: boolean; delete: boolean; fork: boolean };

/**
 * A native CLI session lives in its CLI's store, tied to its directory: it has
 * no OpenCode share link and it cannot move to another worktree. The server
 * refuses those OpenCode routes for native ids; the menus leave them out.
 * Guarded native backends open actions only when their session metadata
 * advertises them.
 */
export const sessionActionSupport = (sessionId: string, metadata?: Session['metadata']): SessionActionSupport => {
  const native = isNativeSessionId(sessionId);
  const backend = nativeBackendOfSessionId(sessionId);
  const guarded = backend === 'deepseek' || backend === 'antigravity' || isUnifiedNativeSessionId(sessionId);
  const actions = guarded ? guardedActions.safeParse(metadata).data?.openchamber.native.actions : null;
  return {
    share: !native,
    moveToWorktree: !native,
    revert: backend !== 'antigravity' && (!guarded || actions?.revert === true),
    delete: backend !== 'antigravity' && (!guarded || actions?.delete === true),
    fork: guarded ? actions?.fork === true : true,
  };
};
