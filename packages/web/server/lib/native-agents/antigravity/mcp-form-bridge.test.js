import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

import { startAgyMcpFormBridge } from './mcp-form-bridge.js';

const helper = fileURLToPath(new URL('./mcp-form-proxy.mjs', import.meta.url));
const servers = [{ name: 'fixture', command: process.execPath, args: [], env: [] }];
const params = { mode: 'form', message: 'Select a status', requestedSchema: { type: 'object', properties: { ready: { type: 'boolean' } } } };
let bridge;

afterEach(() => {
  bridge?.close();
  bridge = null;
  vi.unstubAllEnvs();
});

const start = async (onForm, configured = servers) => {
  bridge = await startAgyMcpFormBridge({ servers: configured, proxy: { command: process.execPath, helper }, onForm });
  return bridge.servers[0];
};

const localRequest = (server, replacedKey) => {
  const env = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
  const key = replacedKey ?? env.OPENCHAMBER_AGY_MCP_FORM_KEY;
  const socket = createConnection(env.OPENCHAMBER_AGY_MCP_FORM_SOCKET, () => {
    socket.write(`${JSON.stringify({ key, params })}\n`);
  });
  let response = '';
  const result = new Promise((resolve, reject) => {
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('error', reject);
    socket.once('close', () => resolve(response ? JSON.parse(response) : null));
  });
  return { socket, result };
};

const exerciseProxy = async (worker, onForm, exercise) => {
  const server = await start(onForm, [{ ...servers[0], args: ['--input-type=module', '-e', worker] }]);
  const env = { ...process.env, ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])) };
  const child = spawn(server.command, server.args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exited = once(child, 'close');
  try {
    await exercise(
      (packet) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n'),
      () => lines.next().then(({ value }) => JSON.parse(value)),
      () => { child.stdin.end(); return exited; },
    );
  } finally {
    child.stdin.end();
    child.kill();
    await exited;
  }
};

it('authenticates each configured MCP helper and withdraws its form when it disconnects', async () => {
  let signal;
  const onForm = vi.fn((received, name, requestSignal) => {
    expect(received).toEqual(params);
    expect(name).toBe('fixture');
    signal = requestSignal;
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ action: 'cancel' }), { once: true }));
  });
  const server = await start(onForm);
  await expect(localRequest(server, '0'.repeat(64)).result).resolves.toBeNull();
  expect(onForm).not.toHaveBeenCalled();
  const live = localRequest(server);
  await vi.waitFor(() => expect(onForm).toHaveBeenCalledTimes(1));
  live.socket.destroy();
  await live.result;
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
});

it('enforces enterprise mode on startup, on a form request, and before returning a form answer', async () => {
  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
  const onForm = vi.fn();
  await expect(startAgyMcpFormBridge({ servers, proxy: { command: process.execPath, helper }, onForm })).resolves.toBeNull();
  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '0');
  const server = await start(onForm);
  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
  await expect(localRequest(server).result).resolves.toEqual({ action: 'cancel' });
  expect(onForm).not.toHaveBeenCalled();

  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '0');
  let answer;
  onForm.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  const live = localRequest(server);
  await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
  vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
  answer({ action: 'accept', content: { ready: false } });
  await expect(live.result).resolves.toEqual({ action: 'cancel' });
});

it('passes tool traffic through a separate stdio process and sends the typed form answer back to the tool', async () => {
  const worker = `
    const { createInterface } = await import('node:readline');
    const write = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
    if (process.env.OPENCHAMBER_AGY_MCP_FORM_KEY || process.env.OPENCHAMBER_AGY_MCP_FORM_SOCKET) process.exit(2);
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.method === 'tools/list') write({ id: request.id, result: { tools: [] } });
      if (request.method === 'tools/call') write({ id: 'reported-form', method: 'elicitation/create', params: ${JSON.stringify(params)} });
      if (request.id === 'reported-form') {
        write({ id: 2, result: request.result });
        break;
      }
    }
  `;
  const answer = { action: 'accept', content: { ready: false } };
  const onForm = vi.fn(async () => answer);
  await exerciseProxy(worker, onForm, async (send, read) => {
    send({ id: 1, method: 'tools/list' });
    await expect(read()).resolves.toMatchObject({ id: 1, result: { tools: [] } });
    send({ id: 2, method: 'tools/call' });
    await expect(read()).resolves.toMatchObject({ id: 2, result: answer });
    expect(onForm).toHaveBeenCalledTimes(1);
  });
});

it('withdraws a canceled tool form while a different tool call continues', async () => {
  const worker = `
    const { createInterface } = await import('node:readline');
    const write = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.method === 'tools/call') write({ id: 'form-' + request.id, method: 'elicitation/create', params: ${JSON.stringify(params)} });
      if (request.id === 'form-2') write({ method: 'notifications/progress', params: request.result });
      if (request.method === 'notifications/cancelled') write({ id: 'late-form-1', method: 'elicitation/create', params: ${JSON.stringify(params)} });
      if (request.id === 'late-form-1') write({ id: 2, result: request.result });
    }
  `;
  let signal;
  const onForm = vi.fn((_, __, requestSignal) => {
    signal = requestSignal;
    return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ action: 'cancel' }), { once: true }));
  });
  await exerciseProxy(worker, onForm, async (send, read) => {
    send({ id: 1, method: 'tools/call' });
    await vi.waitFor(() => expect(signal).toBeDefined());
    send({ id: 2, method: 'tools/call' });
    await expect(read()).resolves.toMatchObject({ method: 'notifications/progress', params: { action: 'cancel' } });
    expect(onForm).toHaveBeenCalledTimes(1);
    send({ method: 'notifications/cancelled', params: { requestId: 1 } });
    await expect(read()).resolves.toMatchObject({ id: 2, result: { action: 'cancel' } });
    expect(onForm).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
  });
});

it('reaps a tool that keeps running after its original MCP input closes', async () => {
  const worker = `
    const { createInterface } = await import('node:readline');
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 5000);
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } }));
    }
  `;
  await exerciseProxy(worker, vi.fn(), async (send, read, closeInput) => {
    send({ id: 1, method: 'tools/list' });
    await expect(read()).resolves.toMatchObject({ id: 1, result: { tools: [] } });
    await expect(closeInput()).resolves.toBeDefined();
  });
});
