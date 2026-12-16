import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { isString } from '../shared/object-guards.js';
import { toolCallId } from './antigravity/history-projection.js';
import { createNativeCommandChanges } from './command-changes.js';
import type { NativeCommandChanges } from './command-changes.js';
import { encodeAntigravitySessionId, encodeCodexSessionId } from './ids.js';

const MAX_BODY_BYTES = 1024 * 1024;

export type CommandHookPhase = 'before' | 'after';

export interface CommandHookLaunch {
  env: Record<string, string>;
  node: string;
  script: string;
}

export interface NativeCommandHooks {
  changes: NativeCommandChanges;
  launch: () => Promise<CommandHookLaunch | null>;
  close: () => Promise<void>;
}

export interface NativeCommandHooksOptions {
  dataDir: string;
  resolveNode: () => Promise<string | null>;
}

const codexInput = z.object({
  session_id: z.string(),
  agent_id: z.string().optional(),
  cwd: z.string(),
  tool_use_id: z.string().min(1),
  tool_input: z.object({ command: z.string() }).passthrough(),
}).passthrough();

const antigravityInput = z.object({
  conversationId: z.string(),
  cwd: z.string(),
  stepIdx: z.number().int().nonnegative(),
  toolCall: z.object({ args: z.object({ CommandLine: z.string(), IsDaemon: z.boolean().optional() }).passthrough() }).passthrough(),
}).passthrough();

const phase = z.enum(['before', 'after']);
const hookRequest = z.discriminatedUnion('backend', [
  z.object({ backend: z.literal('codex'), phase, input: codexInput }),
  z.object({ backend: z.literal('antigravity'), phase, input: antigravityInput }),
]);

interface HookCall {
  sessionId: string;
  key: string;
  command: string;
  cwd: string;
  background: boolean;
}

const hookCall = (request: z.infer<typeof hookRequest>): HookCall => {
  if (request.backend === 'codex') {
    const { input } = request;
    return { sessionId: encodeCodexSessionId(input.agent_id ?? input.session_id), key: input.tool_use_id, command: input.tool_input.command, cwd: input.cwd, background: false };
  }
  const { input } = request;
  return {
    sessionId: encodeAntigravitySessionId(input.conversationId),
    key: toolCallId(input.conversationId, input.stepIdx),
    command: input.toolCall.args.CommandLine,
    cwd: input.cwd,
    background: input.toolCall.args.IsDaemon === true,
  };
};

export const createNativeCommandHooks = ({ dataDir, resolveNode }: NativeCommandHooksOptions): NativeCommandHooks => {
  const changes = createNativeCommandChanges({ dataDir });
  const token = randomBytes(32).toString('hex');
  let server: http.Server | null = null;
  let opening: Promise<string> | null = null;

  const authorized = (header: string | undefined): boolean => {
    const bearer = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    return bearer.length === token.length && timingSafeEqual(Buffer.from(bearer), Buffer.from(token));
  };

  const handle = async (body: string): Promise<void> => {
    const request = hookRequest.parse(JSON.parse(body));
    const call = hookCall(request);
    if (request.phase === 'before') {
      await changes.before(call.sessionId, call.key, { command: call.command, cwd: call.cwd, background: call.background, sessionWorktree: true });
    } else {
      await changes.after(call.key);
    }
  };

  const open = (): Promise<string> => {
    opening ??= new Promise<string>((resolve, reject) => {
      const created = http.createServer((request, response) => {
        if (request.method !== 'POST' || request.url !== '/command-hook' || request.socket.remoteAddress !== '127.0.0.1' || !authorized(request.headers.authorization)) {
          request.resume();
          response.writeHead(404).end();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        request.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BODY_BYTES) chunks.push(chunk);
        });
        request.on('end', () => {
          const work = size > MAX_BODY_BYTES ? Promise.resolve() : handle(Buffer.concat(chunks).toString('utf8'));
          void work.catch(() => undefined).finally(() => response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}'));
        });
      });
      created.once('error', reject);
      created.listen(0, '127.0.0.1', () => {
        const address = created.address();
        if (!address || isString(address)) {
          reject(new Error('Could not bind the command hook bridge'));
          return;
        }
        created.unref();
        server = created;
        resolve(`http://127.0.0.1:${address.port}/command-hook`);
      });
    });
    void opening.catch(() => { opening = null; });
    return opening;
  };

  return {
    changes,
    async launch() {
      const node = await resolveNode();
      const url = node ? await open().catch(() => null) : null;
      if (!node || !url) return null;
      const script = process.env.OPENCHAMBER_COMMAND_HOOK_PATH ?? fileURLToPath(new URL('./command-hook.mjs', import.meta.url));
      return {
        node,
        script,
        env: {
          OPENCHAMBER_COMMAND_HOOK_NODE: node,
          OPENCHAMBER_COMMAND_HOOK_SCRIPT: script,
          OPENCHAMBER_COMMAND_HOOK_URL: url,
          OPENCHAMBER_COMMAND_HOOK_TOKEN: token,
        },
      };
    },
    async close() {
      const running = server;
      server = null;
      opening = null;
      if (!running) return;
      running.closeAllConnections();
      await new Promise<void>((resolve) => { running.close(() => resolve()); });
    },
  };
};
