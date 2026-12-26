import { formatSyntheticConflictWarning, sendSyntheticWithConflictRecovery } from './synthetic-conflict.js';
import { createMessageId } from '../dispatch-results/runtime.js';
import type { Resume, ResumeCheck, SessionState } from './session-events.js';
import {
  resumeErrorFields,
  RESTART_RESUME_GRACE_MS, RESTART_RESUME_RETRY_MS, RESTART_RESUME_ATTEMPTS,
  RESTART_RESUME_TIMEOUT_MS, RESTART_RESUME_TEXT,
} from './session-events.js';

export interface RestartResumeDependencies {
  restartResumeTimers: Map<string, ResumeCheck>;
  restartResumes: Map<string, Resume>;
  sessionStates: Map<string, SessionState>;
  isolatedSessionIds: Map<string, string>;
  buildOpenCodeUrl: ((route: string, prefix: string) => string) | undefined;
  getOpenCodeAuthHeaders: (() => Record<string, string>) | undefined;
  fetchImpl: typeof fetch;
}

export const createRestartResume = (dependencies: RestartResumeDependencies) => {
  const {
    restartResumeTimers,
    restartResumes,
    sessionStates,
    isolatedSessionIds,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    fetchImpl,
  } = dependencies;

  const cancelRestartResume = (sessionId: string) => {
    const check = restartResumeTimers.get(sessionId);
    if (!check) return;
    clearTimeout(check.timer ?? undefined);
    restartResumeTimers.delete(sessionId);
  };

  const postRestartContinuation = async (sessionId: string, id: string) => {
    if (!buildOpenCodeUrl || !getOpenCodeAuthHeaders) throw new Error('Missing restart continuation connection');
    const fetchPath = `/api/session/${encodeURIComponent(sessionId)}/synthetic`;
    const response = await fetchImpl(buildOpenCodeUrl(fetchPath, ''), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...getOpenCodeAuthHeaders(),
      },
      body: JSON.stringify({
        id,
        text: RESTART_RESUME_TEXT,
        resume: true,
        delivery: 'steer',
        metadata: { notice: 'opencode-restart' },
      }),
      signal: AbortSignal.timeout(RESTART_RESUME_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      const error: Error & { status?: number } = new Error(`OpenCode restart continuation failed with ${response.status}`);
      error.status = response.status;
      throw error;
    }
  };

  const checkRestartResume = (sessionId: string, check: ResumeCheck) => {
    if (restartResumeTimers.get(sessionId) !== check) return;
    const state = sessionStates.get(sessionId);
    if (!state || state.status === 'busy' || state.status === 'retry') {
      restartResumeTimers.delete(sessionId);
      return;
    }
    void (async () => {
      check.resume.attempted = true;
      try {
        const outcome = await sendSyntheticWithConflictRecovery(check.resume.id, {
          isCurrent: () => restartResumeTimers.get(sessionId) === check,
          send: (id) => postRestartContinuation(sessionId, id),
          rotateId: check.resume.rotated ? undefined : async () => {
            if (restartResumeTimers.get(sessionId) !== check) return null;
            check.resume.rotated = true;
            check.resume.id = createMessageId(Date.now());
            return check.resume.id;
          },
          onConflict: (event) => console.warn(formatSyntheticConflictWarning('session-runtime', { sessionID: sessionId }, event)),
        });
        if (outcome !== 'aborted' && restartResumeTimers.get(sessionId) === check) restartResumeTimers.delete(sessionId);
      } catch (error) {
        if (restartResumeTimers.get(sessionId) !== check) return;
        if (resumeErrorFields(error)?.status === 404) { restartResumeTimers.delete(sessionId); return; }
        check.attempt += 1;
        if (check.attempt >= RESTART_RESUME_ATTEMPTS) {
          restartResumeTimers.delete(sessionId);
          console.warn(`[session-runtime] could not resume interrupted session ${sessionId}:`, resumeErrorFields(error)?.message ?? error);
          return;
        }
        check.timer = setTimeout(() => checkRestartResume(sessionId, check), RESTART_RESUME_RETRY_MS);
      }
    })();
  };

  const scheduleRestartResume = (sessionId: string) => {
    cancelRestartResume(sessionId);
    if (isolatedSessionIds.has(sessionId)) return false;
    if (!buildOpenCodeUrl || !getOpenCodeAuthHeaders) return false;
    let resume = restartResumes.get(sessionId);
    if (resume?.attempted) return false;
    if (!resume) {
      resume = { id: createMessageId(Date.now()), attempted: false };
      restartResumes.set(sessionId, resume);
    }
    const check: ResumeCheck = { timer: null, attempt: 0, resume };
    restartResumeTimers.set(sessionId, check);
    check.timer = setTimeout(() => checkRestartResume(sessionId, check), RESTART_RESUME_GRACE_MS);
    return true;
  };

  return { cancelRestartResume, scheduleRestartResume };
};
