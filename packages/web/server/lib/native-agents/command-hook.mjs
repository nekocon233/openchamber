const [backend, phase] = process.argv.slice(2);
let input = '';
for await (const chunk of process.stdin) input += chunk;
const url = process.env.OPENCHAMBER_COMMAND_HOOK_URL;
const token = process.env.OPENCHAMBER_COMMAND_HOOK_TOKEN;
const call = url && token ? await Promise.resolve(input).then(JSON.parse).catch(() => null) : null;
if (call) {
  delete call.tool_response;
  delete call.result;
  await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ backend, phase, input: call }),
    signal: AbortSignal.timeout(50_000),
  }).catch(() => undefined);
}
if (backend === 'antigravity') process.stdout.write('{}');
