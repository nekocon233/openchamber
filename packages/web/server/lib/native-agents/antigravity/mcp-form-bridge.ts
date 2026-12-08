import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { isEnterpriseMode } from '../../enterprise-mode.js';
import type { JsonObject } from '../../shared/json-values.js';
import type { AgyAcpMcpServer } from './acp-mcp.js';

export type AgyMcpFormResult = { action: 'accept'; content: JsonObject } | { action: 'cancel' | 'decline' };
export interface AgyMcpFormProxy {
  command: string;
  helper: string;
}

const MAX_FRAME_BYTES = 64 * 1024;
const SOCKET_ENV = 'OPENCHAMBER_AGY_MCP_FORM_SOCKET';
const KEY_ENV = 'OPENCHAMBER_AGY_MCP_FORM_KEY';
const frame = z.strictObject({ key: z.string().regex(/^[0-9a-f]{64}$/), params: z.record(z.string(), z.json()) });
const cancel: AgyMcpFormResult = { action: 'cancel' };

interface AgyMcpFormBridge {
  servers: AgyAcpMcpServer[];
  close: () => void;
}

export async function startAgyMcpFormBridge({ servers, proxy, onForm }: {
  servers: readonly AgyAcpMcpServer[];
  proxy: AgyMcpFormProxy;
  onForm: (params: JsonObject, server: string, signal: AbortSignal) => Promise<AgyMcpFormResult>;
}): Promise<AgyMcpFormBridge | null> {
  if (isEnterpriseMode() || !servers.some((server) => 'command' in server)) return null;
  const windows = process.platform === 'win32';
  const directory = windows ? null : await mkdtemp(path.join(tmpdir(), 'oc-agy-form-'));
  const address = directory === null
    ? `\\\\.\\pipe\\oc-agy-form-${randomBytes(12).toString('hex')}`
    : path.join(directory, 'mcp.sock');
  const owners = new Map<string, string>();
  const wrapped = servers.map((server): AgyAcpMcpServer => {
    if (!('command' in server)) return server;
    const key = randomBytes(32).toString('hex');
    owners.set(key, server.name);
    return {
      name: server.name,
      command: proxy.command,
      args: [proxy.helper, server.command, ...server.args],
      env: [
        ...server.env.filter(({ name }) => name.toUpperCase() !== SOCKET_ENV && name.toUpperCase() !== KEY_ENV),
        { name: SOCKET_ENV, value: address },
        { name: KEY_ENV, value: key },
      ],
    };
  });

  const connections = new Set<Socket>();
  const handle = (socket: Socket): void => {
    connections.add(socket);
    const abort = new AbortController();
    const respond = (result: AgyMcpFormResult): void => {
      if (!abort.signal.aborted) socket.end(`${JSON.stringify(isEnterpriseMode() ? cancel : result)}\n`);
    };
    socket.once('close', () => {
      connections.delete(socket);
      abort.abort();
    });
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5_000, () => socket.destroy());
    socket.setEncoding('utf8');
    let input = '';
    const read = (chunk: string): void => {
      input += chunk;
      if (Buffer.byteLength(input) > MAX_FRAME_BYTES) { socket.destroy(); return; }
      const line = input.indexOf('\n');
      if (line === -1) return;
      socket.off('data', read);
      socket.setTimeout(0);
      let candidate: unknown;
      try { candidate = JSON.parse(input.slice(0, line)); }
      catch { socket.destroy(); return; }
      const request = frame.safeParse(candidate);
      const owner = request.success ? owners.get(request.data.key) : undefined;
      if (!request.success || !owner) { socket.destroy(); return; }
      if (isEnterpriseMode()) { respond(cancel); return; }
      void onForm(request.data.params, owner, abort.signal).then(respond, () => respond(cancel));
    };
    socket.on('data', read);
  };
  const server = createServer(handle);
  server.maxConnections = 64;
  const cleanup = (): void => {
    if (directory !== null) void rm(directory, { recursive: true, force: true }).catch(() => undefined);
  };
  const close = (): void => {
    for (const socket of connections) socket.destroy();
    owners.clear();
    server.close(cleanup);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    close();
    throw error;
  }
  server.on('error', close);
  server.unref();
  return { servers: wrapped, close };
}
