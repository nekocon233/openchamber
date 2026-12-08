import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const [command, ...args] = process.argv.slice(2);
const address = process.env.OPENCHAMBER_AGY_MCP_FORM_SOCKET;
const key = process.env.OPENCHAMBER_AGY_MCP_FORM_KEY;
if (!command || !address || !key) process.exit(1);
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => (
  !['OPENCHAMBER_AGY_MCP_FORM_SOCKET', 'OPENCHAMBER_AGY_MCP_FORM_KEY'].includes(name.toUpperCase())
)));

const worker = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const parent = createInterface({ input: process.stdin, crlfDelay: Infinity });
const child = createInterface({ input: worker.stdout, crlfDelay: Infinity });
const calls = new Set();
const canceledCalls = new Set();
const forms = new Map();
const readPacket = (line) => {
  try { return JSON.parse(line); } catch { return null; }
};
const requestId = z.union([z.number(), z.string()]);
const hasId = (value) => requestId.safeParse(value).success;

const forward = (output, line, input) => {
  if (!output.writable) return;
  if (output.write(`${line}\n`)) return;
  input.pause();
  output.once('drain', () => input.resume());
};

const removeForm = (id) => {
  const form = forms.get(id);
  forms.delete(id);
  form?.socket.destroy();
};

const closeForms = () => {
  for (const id of forms.keys()) removeForm(id);
};

const removeCall = (id) => {
  if (!calls.delete(id)) return;
  canceledCalls.delete(id);
  for (const [formId, form] of forms) {
    if (calls.size === 0 || form.call === id) removeForm(formId);
  }
};

const cancelCall = (id) => {
  if (!calls.has(id)) return;
  canceledCalls.add(id);
  for (const [formId, form] of forms) {
    if (form.call === id) removeForm(formId);
  }
};

const ask = ({ id, params }) => {
  if (forms.has(id)) return;
  if (calls.size !== 1 || canceledCalls.size > 0) {
    forward(worker.stdin, JSON.stringify({ jsonrpc: '2.0', id, result: { action: 'cancel' } }), parent);
    return;
  }
  const socket = createConnection(address, () => socket.write(`${JSON.stringify({ key, params })}\n`));
  forms.set(id, { socket, call: calls.values().next().value });
  const answer = (result) => {
    if (forms.get(id)?.socket !== socket) return;
    removeForm(id);
    forward(worker.stdin, JSON.stringify({ jsonrpc: '2.0', id, result }), parent);
  };
  socket.setEncoding('utf8');
  let data = '';
  socket.on('data', (chunk) => {
    data += chunk;
    const line = data.indexOf('\n');
    if (line < 0) return;
    const result = readPacket(data.slice(0, line));
    if (result?.action === 'accept' || result?.action === 'decline' || result?.action === 'cancel') answer(result);
    else answer({ action: 'cancel' });
  });
  socket.on('error', () => answer({ action: 'cancel' }));
  socket.once('close', () => answer({ action: 'cancel' }));
};

parent.on('line', (line) => {
  const packet = readPacket(line);
  if (packet?.method === 'tools/call' && hasId(packet.id)) calls.add(packet.id);
  if (packet?.method === 'notifications/cancelled') cancelCall(packet.params?.requestId);
  forward(worker.stdin, line, parent);
});

child.on('line', (line) => {
  const packet = readPacket(line);
  if (packet?.method === 'elicitation/create' && hasId(packet.id) && calls.size > 0
    && (packet.params?.mode === undefined || packet.params?.mode === 'form')) {
    ask(packet);
    return;
  }
  if (packet?.method === 'notifications/cancelled') removeForm(packet.params?.requestId);
  if (!packet?.method) removeCall(packet?.id);
  forward(process.stdout, line, child);
});

let stopping = false;
let gracefulTimer;
let forceTimer;
const stop = (signal) => {
  if (stopping) return;
  stopping = true;
  closeForms();
  worker.stdin.end();
  if (signal) worker.kill(signal);
  else gracefulTimer = setTimeout(() => worker.kill('SIGTERM'), 500);
  forceTimer = setTimeout(() => worker.kill('SIGKILL'), 1_500);
};

parent.once('close', () => stop());
worker.stdin.on('error', () => {});
process.stdout.on('error', () => stop('SIGTERM'));
worker.once('error', () => { process.exitCode = 1; parent.close(); process.stdin.destroy(); });
worker.once('close', (code) => {
  stopping = true;
  clearTimeout(gracefulTimer);
  clearTimeout(forceTimer);
  process.exitCode = code ?? 1;
  closeForms();
  parent.close();
  process.stdin.destroy();
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => stop(signal));
}
