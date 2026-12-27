import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toOneByteSource } from '../../web/scripts/one-byte-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const updaterE2eBuild = process.env.OPENCHAMBER_UPDATER_E2E_BUILD === '1';
const repositoryPart = (name, fallback) => {
  const value = process.env[name]?.trim() || fallback;
  if (!/^[A-Za-z0-9_.-]+$/.test(value)) {
    throw new Error(`${name} must be a GitHub owner or repository name`);
  }
  return value;
};
const updateOwner = repositoryPart('OPENCHAMBER_UPDATE_OWNER', 'nekocon233');
const updateRepo = repositoryPart('OPENCHAMBER_UPDATE_REPO', 'openchamber');

const buildOptions = {
  outdir: path.join(root, 'dist-bundle'),
  target: 'node',
  format: 'esm',
  external: [
    'electron',
    '@openchamber/web',
    '@openchamber/web/*',
    'bun-pty',
    'node-pty',
    'zod',
    './main.mjs',
    './early-startup.mjs',
    './linux-window-blur-start.mjs',
    './service.mjs',
  ],
  minify: false,
  sourcemap: 'none',
  naming: '[name].mjs',
  define: {
    __OPENCHAMBER_UPDATER_E2E_BUILD__: updaterE2eBuild ? 'true' : 'false',
    __OPENCHAMBER_UPDATE_OWNER__: JSON.stringify(updateOwner),
    __OPENCHAMBER_UPDATE_REPO__: JSON.stringify(updateRepo),
  },
};

const builds = await Promise.all([
  Bun.build({
    ...buildOptions,
    entrypoints: [
      path.join(root, 'entry.mjs'),
      path.join(root, 'main.mjs'),
      path.join(root, 'early-startup.mjs'),
      path.join(root, 'linux-window-blur-start.mjs'),
      path.join(root, 'server-service', 'agent.mjs'),
    ],
  }),
  Bun.build({ ...buildOptions, entrypoints: [path.join(root, 'server-service', 'service.mjs')] }),
]);

const failed = builds.find((build) => !build.success);
if (failed) {
  for (const msg of failed.logs) console.error(msg);
  process.exit(1);
}
const result = { outputs: builds.flatMap((build) => build.outputs) };

const transpiler = new Bun.Transpiler({ loader: 'js' });
for (const output of result.outputs) {
  const code = await output.text();
  const oneByte = toOneByteSource(code, transpiler);
  if (oneByte) await fs.writeFile(output.path, oneByte.code);
}

console.log(`[electron] main process bundled -> dist-bundle/{entry,main,early-startup,linux-window-blur-start,service,agent}.mjs (updater=${updateOwner}/${updateRepo}, E2E=${updaterE2eBuild})`);

const { serverBuildHash } = await import('./server-build-hash.mjs');
const { unbundledServerView } = await import('./server-build-view.mjs');
const webServer = path.resolve(root, '../web/build/server');
const sdkDist = path.resolve(root, '../sdk/dist');
const server = await serverBuildHash({
  roots: [webServer, sdkDist, path.join(root, 'resources', 'opencode-server')],
  files: [path.resolve(root, '../../bun.lock'), path.resolve(root, '../web/scripts/bundle-server-runtime.mjs')],
  view: (relative, content, hashedRoot) => (hashedRoot === webServer ? unbundledServerView(relative, content) : content),
});

if (process.argv.includes('--bundle-web-server')) {
  const { bundleServerRuntime } = await import('../../web/scripts/bundle-server-runtime.mjs');
  await bundleServerRuntime(
    webServer,
    await Promise.all(result.outputs.map((output) => output.text())),
  );
}

await fs.writeFile(path.join(root, 'dist-bundle', 'server-build.json'), `${JSON.stringify({ server })}\n`);
console.log(`[electron] server build ${server} -> dist-bundle/server-build.json`);
