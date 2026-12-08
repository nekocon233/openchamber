import express from 'express';
import { z } from 'zod';

import { isNativeSessionId } from '../native-agents/ids.js';
import { asControlError, OpenChamberControlError } from '../openchamber-control/error.js';
import { directoriesAsOpenCodeReadsThem } from '../opencode/proxy-transport.js';
import { asNonEmptyString } from '../shared/guards.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { createOpenChamberSessionService } from './routes.js';
import { buildLinkedIssuesPatch, parseLinkOperation } from './session-linked-issues.js';
import { updateNativeSessionMetadata, type NativeSessionMetadata, type SessionMetadata } from './session-metadata-store.js';

type SessionMetadataService = Pick<ReturnType<typeof createOpenChamberSessionService>, 'getMetadata' | 'setMetadata' | 'setSessionLinks'>;

const bodySchema = z.looseObject({ directory: z.string().optional().catch(undefined), patch: z.unknown().optional() });
const nativeMetadataSchema = z.record(z.string(), z.json());

const nativeDirectory = (req: Request, directory?: string): string => (
  asNonEmptyString(directory)
  || asNonEmptyString(req.query.directory)
  || directoriesAsOpenCodeReadsThem(req, new URL(req.url ?? '/', 'http://localhost')).at(-1)
  || ''
);

export const registerSessionMetadataRoutes = (
  app: Application,
  service: SessionMetadataService,
  native: NativeSessionMetadata | undefined,
  sendError: (response: Response, error: OpenChamberControlError, fallback: string) => void,
): void => {
  const requireNative = (): NativeSessionMetadata => {
    if (!native) throw new OpenChamberControlError('Native session metadata is unavailable', 501);
    return native;
  };

  const route = (
    failure: string,
    operation: (req: Request, id: string) => Promise<{ metadata: SessionMetadata | undefined }>,
  ) => async (req: Request, res: Response) => {
    try {
      const id = asNonEmptyString(req.params.sessionId);
      if (!id) throw new OpenChamberControlError('a session id is required', 400);
      res.json(await operation(req, id));
    } catch (error) {
      console.error('[OpenChamberSessions] ' + failure, error);
      sendError(res, asControlError(error, failure), failure);
    }
  };

  app.get('/api/openchamber/sessions/:sessionId/metadata', route('Failed to read session metadata', async (req, id) => (
    isNativeSessionId(id)
      ? { metadata: (await requireNative().getSession(id, nativeDirectory(req))).metadata }
      : service.getMetadata(id, asNonEmptyString(req.query.directory) || '')
  )));

  app.post('/api/openchamber/sessions/:sessionId/metadata', express.json({ limit: '1mb' }), route('Failed to store session metadata', (req, id) => {
    const payload = bodySchema.safeParse(req.body).data ?? {};
    if (!isNativeSessionId(id)) return service.setMetadata(id, payload);
    const patch = nativeMetadataSchema.safeParse(payload.patch);
    if (!patch.success) throw new OpenChamberControlError('patch must be an object', 400);
    return updateNativeSessionMetadata(requireNative(), id, nativeDirectory(req, payload.directory), () => patch.data);
  }));

  app.post('/api/openchamber/sessions/:sessionId/links', express.json({ limit: '1mb' }), route('Failed to update session links', (req, id) => {
    const payload = bodySchema.safeParse(req.body).data;
    if (!isNativeSessionId(id)) return service.setSessionLinks(id, payload);
    const parsed = parseLinkOperation(payload);
    if (!parsed.ok) throw new OpenChamberControlError(parsed.error, 400);
    return updateNativeSessionMetadata(requireNative(), id, nativeDirectory(req, payload?.directory), (current) => buildLinkedIssuesPatch(current, parsed.entries, parsed.linked));
  }));
};
