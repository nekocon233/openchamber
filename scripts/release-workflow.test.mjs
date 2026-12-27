import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';

const readWorkflow = (name) => yaml.parse(fs.readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8'));
const workflow = readWorkflow('release.yml');
const canary = readWorkflow('canary.yml');
const sharedWeb = readWorkflow('build-shared-web.yml');

test('manifests combine after partial build failures while publication stays strict', () => {
  assert.equal(
    workflow.jobs['combine-electron-manifests'].if,
    "${{ !cancelled() && github.event.inputs.dry_run != 'true' && needs.create-release.result == 'success' }}",
  );

  const finalize = workflow.jobs['finalize-release'];
  const expression = finalize.if.trim().slice(3, -2);
  const canPublish = ({ needs = {}, dryRun = 'false', wasCancelled = false } = {}) => runInNewContext(expression, {
    github: { repository: 'nekocon233/openchamber', event: { inputs: { dry_run: dryRun } } },
    cancelled: () => wasCancelled,
    failure: () => finalize.needs.some((job) => needs[job]?.result === 'failure'),
  });

  // A dry run never publishes, and any failure or cancellation leaves the
  // release as a draft.
  assert.equal(canPublish({ dryRun: 'true' }), false);
  assert.equal(canPublish({ wasCancelled: true }), false);
  const success = Object.fromEntries(finalize.needs.map((job) => [job, { result: 'success' }]));
  for (const job of finalize.needs) {
    assert.equal(canPublish({ needs: { ...success, [job]: { result: 'failure' } } }), false, job);
  }

  // Jobs this distribution skips, and a finishing run's skipped builds, count
  // as done instead of blocking the Desktop release.
  assert.equal(canPublish({
    needs: {
      ...success,
      'publish-npm': { result: 'skipped' },
      'mobile-release': { result: 'skipped' },
      'build-desktop-electron-windows': { result: 'skipped' },
      'build-desktop-electron-linux': { result: 'skipped' },
    },
  }), true);
});

test('publication stays with upstream, so this fork publishes Desktop artifacts only', () => {
  // The finalizer counts skipped jobs as done, so the fork's policy rests on
  // every publication the fork does not run keeping its own repository guard.
  const expression = workflow.jobs['publish-npm'].if.trim().slice(3, -2);
  const canPublishNpm = (repository, inputs = {}) => runInNewContext(expression, {
    github: { repository, event: { inputs } },
  });
  assert.equal(canPublishNpm('nekocon233/openchamber'), false);
  assert.equal(canPublishNpm('openchamber/openchamber'), true);
  assert.equal(canPublishNpm('openchamber/openchamber', { finish_published_release: 'true' }), false);
  assert.equal(canPublishNpm('openchamber/openchamber', { skip_npm: 'true' }), false);
  assert.match(workflow.jobs['mobile-release'].if, /github\.repository == 'openchamber\/openchamber'/);

  const finalizeSteps = workflow.jobs['finalize-release'].steps;
  const discord = finalizeSteps.find((step) => step.name === 'Send release to Discord');
  assert.match(discord.if, /github\.repository == 'openchamber\/openchamber'/);
  const website = finalizeSteps.find((step) => step.name === 'Trigger openchamber-website site refresh (optional)');
  assert.equal(website.if, "${{ github.repository == 'openchamber/openchamber' }}");
});

test('macOS packaging targets this distribution in both signed and unsigned builds', { skip: process.platform === 'win32' }, () => {
  const job = workflow.jobs['build-desktop-electron-macos'];
  const step = job.steps.find(({ name }) => name === 'Package signed and notarized Electron app');
  const run = step.run.replaceAll('${{ matrix.arch }}', 'arm64');
  for (const dryRun of ['true', 'false']) {
    const build = spawnSync('bash', ['-ec', [
      'bunx() { echo "${CSC_IDENTITY_AUTO_DISCOVERY-unset}" "$@"; }',
      run,
    ].join('\n')], { encoding: 'utf8', env: { PATH: process.env.PATH, DRY_RUN: dryRun, RELEASE_OWNER: 'owner', RELEASE_REPO: 'fork' } });
    assert.equal(build.status, 0, build.stderr);
    const signing = dryRun === 'true' ? 'false' : 'unset';
    const notarize = dryRun === 'true' ? ' -c.mac.notarize=false' : '';
    assert.equal(build.stdout.trim(), `${signing} electron-builder --mac --arm64 --publish=never${notarize} --config.publish.owner=owner --config.publish.repo=fork`);
  }
});

const needsOf = (job) => [job.needs ?? []].flat();
const stepIndex = (job, matches) => job.steps.findIndex(matches);

test('Windows and Linux builds start beside the shared web build and wait for it before using it', () => {
  // await-shared-web looks the producer up by the name GitHub gives it: caller job / called job.
  const { inputs } = yaml.parse(fs.readFileSync(fileURLToPath(new URL('../.github/actions/await-shared-web/action.yml', import.meta.url)), 'utf8'));
  assert.equal(inputs.job_name.default, `shared-web / ${Object.keys(sharedWeb.jobs)[0]}`);

  const builds = [
    [workflow, 'build-desktop-electron-windows'], [workflow, 'build-desktop-electron-linux'],
    [canary, 'build-windows'], [canary, 'build-linux'],
  ];
  for (const [{ jobs }, name] of builds) {
    const job = jobs[name];
    assert.ok(jobs['shared-web'], name);
    assert.ok(!needsOf(job).includes('shared-web'), name);
    assert.deepEqual(needsOf(jobs['shared-web']), needsOf(job), name);
    assert.equal(job.permissions.actions, 'read', name);
    const restored = stepIndex(job, (step) => step.uses === './.github/actions/await-shared-web');
    const staged = stepIndex(job, (step) => step.run?.includes('build:web-assets'));
    assert.ok(restored >= 0 && restored < staged, name);
  }
});

test('nothing is published before every platform is built', () => {
  const upstream = (jobs, name, seen = new Set()) => {
    for (const need of needsOf(jobs[name])) if (!seen.has(need)) upstream(jobs, need, seen.add(need));
    return seen;
  };
  const release = upstream(workflow.jobs, 'finalize-release');
  for (const name of ['build-desktop-electron-macos', 'build-desktop-electron-windows', 'build-desktop-electron-linux', 'publish-npm', 'shared-web']) assert.ok(release.has(name), name);
  const night = upstream(canary.jobs, 'publish');
  for (const name of ['build-macos', 'build-windows', 'build-linux', 'build-android', 'publish-npm']) assert.ok(night.has(name), name);
});

test('the cross-built Intel Mac app still runs before it is uploaded', () => {
  const job = workflow.jobs['build-desktop-electron-macos'];
  const intelNode = stepIndex(job, (step) => step.uses?.startsWith('actions/setup-node@') && step.with.architecture === 'x64');
  const verified = stepIndex(job, (step) => step.run?.includes('verify-opencode-server.mjs --packaged'));
  const uploaded = stepIndex(job, (step) => step.uses?.startsWith('softprops/action-gh-release@'));
  assert.ok(intelNode >= 0 && intelNode < verified && verified < uploaded);
});
