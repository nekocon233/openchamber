import { describe, expect, test } from 'bun:test';

import { classifyShellCommand, endsWithVerificationCommand, hasMutatingShellCommand, hasVerificationCommand, movesWorkTreeWithGit } from './shellCommands';

describe('shell command intent classification', () => {
    test('classifies git write milestones and extracts commit, branch, remote, worktree and tag details', () => {
        const commit = classifyShellCommand(
            { command: 'git commit -m "feat: add panel"' },
            '[main 1a2b3c4] feat: add panel\n 2 files changed, 10 insertions(+)',
        );
        expect(commit).toMatchObject({
            category: 'git',
            mutatesState: true,
            action: 'commit',
            commitSha: '1a2b3c4',
            branch: 'main',
            message: 'feat: add panel',
        });

        const push = classifyShellCommand({ command: 'git -C /tmp/wt push origin HEAD:main' });
        expect(push).toMatchObject({
            category: 'git',
            mutatesState: true,
            action: 'push',
            remote: 'origin',
            branch: 'main',
            path: '/tmp/wt',
        });

        const worktree = classifyShellCommand({ command: 'git worktree add /tmp/oc-wt -b feat/demo origin/main' });
        expect(worktree).toMatchObject({
            category: 'git',
            mutatesState: true,
            action: 'worktree',
            subaction: 'add',
            branch: 'feat/demo',
            path: '/tmp/oc-wt',
        });

        const merge = classifyShellCommand({ command: 'git merge --no-ff feat/demo' });
        expect(merge).toMatchObject({ category: 'git', mutatesState: true, action: 'merge', branch: 'feat/demo' });

        const tag = classifyShellCommand({ command: 'git tag -a v2.8.0 -m "Release"' });
        expect(tag).toMatchObject({ category: 'git', mutatesState: true, action: 'tag', subaction: 'create', branch: 'v2.8.0', message: 'Release' });

        // Read-only and dry-run git commands stay unclassified and non-mutating.
        for (const readonly of [
            'git status --short',
            'git diff --stat',
            'git log -n 5',
            'git branch --list',
            'git worktree list',
            'git tag -l',
            'git commit --dry-run -m "check"',
            'git push --dry-run origin main',
            'git fetch origin main',
        ]) {
            expect(classifyShellCommand({ command: readonly })).toBeNull();
            expect(hasMutatingShellCommand({ command: readonly })).toBe(false);
        }
    });

    test('classifies GitHub and GitLab write/trigger commands, extracts URLs and never exposes secret values', () => {
        const prCreate = classifyShellCommand(
            { command: 'gh pr create --title "Improve charts" --body "Details"' },
            'Creating pull request for feat/charts into main\nhttps://github.com/org/repo/pull/321\n',
        );
        expect(prCreate).toMatchObject({
            category: 'forge',
            mutatesState: true,
            provider: 'github',
            action: 'prCreate',
            title: 'Improve charts',
            url: 'https://github.com/org/repo/pull/321',
        });

        const workflow = classifyShellCommand(
            { command: 'gh workflow run release.yml --ref main -R org/repo' },
            'https://github.com/org/repo/actions/runs/99887766\n',
        );
        expect(workflow).toMatchObject({
            category: 'forge',
            mutatesState: true,
            provider: 'github',
            action: 'workflowRun',
            repo: 'org/repo',
            target: 'release.yml',
            url: 'https://github.com/org/repo/actions/runs/99887766',
        });

        for (const command of [
            'gh pr ready 42',
            'gh pr ready --undo 42',
            'gh api --method PATCH repos/org/repo/pulls/42 -F body=@"$REPORTS/body.md"',
            'gh api -XPATCH repos/org/repo/pulls/42 > "$REPORTS/pr.json"',
            'gh api --hostname github.example.test -X PATCH repos/org/repo/pulls/42',
        ]) {
            expect(classifyShellCommand({ command })).toMatchObject({ category: 'forge', action: 'prEdit', target: '#42' });
        }

        const secretSet = classifyShellCommand(
            { command: 'gh secret set PROD_TOKEN --body s3cr3t-value-do-not-leak' },
            'Set Actions secret PROD_TOKEN',
        );
        expect(secretSet).toMatchObject({
            category: 'forge',
            mutatesState: true,
            provider: 'github',
            action: 'configSet',
            target: 'PROD_TOKEN',
        });
        expect(JSON.stringify(secretSet)).not.toContain('s3cr3t-value-do-not-leak');

        const varSet = classifyShellCommand({ command: 'gh variable set PUBLIC_URL --body https://secret.example' });
        expect(varSet).toMatchObject({ category: 'forge', action: 'configSet', target: 'PUBLIC_URL' });
        expect(JSON.stringify(varSet)).not.toContain('https://secret.example');

        const mr = classifyShellCommand(
            { command: 'glab mr create --title "Add export"' },
            'https://gitlab.example.com/group/app/-/merge_requests/14',
        );
        expect(mr).toMatchObject({
            category: 'forge',
            mutatesState: true,
            provider: 'gitlab',
            action: 'mrCreate',
            url: 'https://gitlab.example.com/group/app/-/merge_requests/14',
        });

        for (const readonly of [
            'gh pr view 42',
            'gh pr list --state open',
            'gh run view 99887766 --log',
            'gh issue list',
            'gh api repos/org/repo/pulls',
            'gh api repos/org/repo/pulls/42',
            'gh pr ready --help',
            'gh secret list',
            'glab mr view 14',
        ]) {
            expect(classifyShellCommand({ command: readonly })).toBeNull();
            expect(hasMutatingShellCommand({ command: readonly })).toBe(false);
        }
    });

    test('classifies tests, typechecks, linters and builds as non-mutating and extracts counts and failures', () => {
        const bunTest = classifyShellCommand(
            { command: 'cd packages/ui && bun test src/app.test.ts' },
            [
                '✓ renders header [1.2ms]',
                '✗ rejects bad payload [3.0ms]',
                'error: expect(received).toBe(expected)',
                ' 12 pass',
                ' 2 fail',
                ' 1 skip',
            ].join('\n'),
        );
        expect(bunTest).toMatchObject({
            category: 'verification',
            mutatesState: false,
            kind: 'test',
            passed: 12,
            failed: 2,
            skipped: 1,
        });
        expect(bunTest?.category === 'verification' ? bunTest.failureLines.length : 0).toBeGreaterThan(0);
        expect(bunTest?.category === 'verification' ? bunTest.failureLines.length : 99).toBeLessThanOrEqual(3);
        expect(hasMutatingShellCommand({ command: 'bun test src/app.test.ts' })).toBe(false);

        const pytest = classifyShellCommand(
            { command: 'pytest tests/' },
            'FAILED tests/test_auth.py::test_token - AssertionError\n====== 1 failed, 18 passed, 2 skipped in 1.12s ======',
        );
        expect(pytest).toMatchObject({
            category: 'verification',
            mutatesState: false,
            kind: 'test',
            passed: 18,
            failed: 1,
            skipped: 2,
        });

        const tsc = classifyShellCommand(
            { command: 'bun run type-check' },
            'src/a.ts(10,5): error TS2322: Type string is not assignable to number.\nsrc/b.ts(22,3): error TS2304: Cannot find name foo.',
        );
        expect(tsc).toMatchObject({
            category: 'verification',
            mutatesState: false,
            kind: 'typecheck',
            errors: 2,
        });

        const nodeTest = classifyShellCommand({ command: 'npm test' }, 'not ok 3 - multiplies\n# tests 3\n# pass 2\n# fail 1\n# skipped 0\n# duration_ms 41.2');
        expect(nodeTest).toMatchObject({ category: 'verification', kind: 'test', passed: 2, failed: 1, skipped: 0, failing: true });
        const tapFailure = classifyShellCommand({ command: 'node --test' }, "not ok 1 - adds\n  ---\n  failureType: 'testCodeFailure'\n  error: |-\n    Expected values to be strictly equal\n# pass 2\n# fail 1");
        expect(tapFailure?.category === 'verification' ? tapFailure.failureLines : []).toEqual(['not ok 1 - adds']);

        const build = classifyShellCommand({ command: 'bun run build:web' }, 'built in 4.21s');
        expect(build).toMatchObject({ category: 'verification', mutatesState: false, kind: 'build' });
    });

    test('recognizes checks run through runner scripts, script names and other build tools', () => {
        const kindOf = (command: string) => {
            const insight = classifyShellCommand({ command });
            return insight?.category === 'verification' ? [insight.kind, insight.runner] : null;
        };
        expect(kindOf('cd packages/web && node ./node_modules/vitest/vitest.mjs run --reporter=dot')).toEqual(['test', 'vitest']);
        expect(kindOf('env -u OPENCODE_CONFIG_DIR NODE_ENV=development timeout 600 node ../../scripts/run-isolated-tests.mjs src')).toEqual(['test', 'scripts/run-isolated-tests.mjs']);
        expect(kindOf('node scripts/verify/run.mjs chat.draft.first-prompt > /tmp/verify.log 2>&1')).toEqual(['test', 'verify/run.mjs']);
        expect(kindOf('node --test opencode-server/*.test.mjs')).toEqual(['test', 'node --test']);
        expect(kindOf('node scripts/check-changed.mjs')).toEqual(['check', 'scripts/check-changed.mjs']);
        expect(kindOf('bun run check:changed')).toEqual(['check', 'check:changed']);
        expect(kindOf('bun run verify -- --changed')).toEqual(['test', 'verify']);
        expect(kindOf('bun x vitest run src')).toEqual(['test', 'vitest']);
        expect(kindOf('bunx tsc --noEmit -p tsconfig.json')).toEqual(['typecheck', 'tsc']);
        expect(kindOf('bun --conditions=openchamber-source scripts/build-builtin-extensions.mjs')).toEqual(['build', 'scripts/build-builtin-extensions.mjs']);
        expect(kindOf('bun run extensions:build')).toEqual(['build', 'extensions:build']);
        expect(kindOf('python3 -I -m pytest tests/')).toEqual(['test', 'pytest']);
        expect(kindOf('python3 tests/test_api.py')).toEqual(['test', 'tests/test_api.py']);
        expect(kindOf('deno test --allow-read')).toEqual(['test', 'deno test']);
        expect(kindOf('dotnet test Perohub.sln')).toEqual(['test', 'dotnet test']);
        expect(kindOf('make -j 4 build')).toEqual(['build', 'make build']);
        expect(kindOf('npx playwright test')).toEqual(['test', 'playwright']);
        expect(kindOf('cd /tmp/oc-baseline && node scripts/check-changed.mjs')).toEqual(['check', 'scripts/check-changed.mjs']);
        expect(kindOf('node /tmp/browser-check.X5cZK69f/node_modules/vitest/vitest.mjs run')).toEqual(['test', 'vitest']);
        // A probe written to Claude's scratchpad or a mktemp folder is not the project's check, whatever its name.
        expect(kindOf('S=/tmp/claude-1000/s/abc/scratchpad; node "$S/check.js"')).toBeNull();
        expect(kindOf('cd /tmp/browser-check.X5cZK69f; node test-display.mjs')).toBeNull();
        for (const command of [
            'node -e "console.log(1)"',
            'node /tmp/probe/ui-load.mjs http://localhost:3000',
            'python3 -I - <<\'EOF\'\nprint(1)\nEOF',
            'python3 -I /tmp/scripts/cc-i18n.py packages/ui',
            'python3 -m http.server',
            'node scripts/latest.mjs',
            'bun scripts/attest.ts',
            'npx playwright install chromium',
            'bun run dev',
            'make install',
            'ps aux | grep -E "vitest|bun test"',
        ]) {
            expect(kindOf(command)).toBeNull();
        }
        expect(hasVerificationCommand({ command: 'git add -A && node scripts/check-changed.mjs > log; tail -3 log' })).toBe(true);
        expect(hasVerificationCommand({ command: 'tail -5 /tmp/ui-tests.log' })).toBe(false);
        expect(endsWithVerificationCommand({ command: 'cd packages/ui && bun test src > /tmp/log 2>&1' })).toBe(true);
        expect(endsWithVerificationCommand({ command: 'bun run lint | grep error' })).toBe(false);
        expect(endsWithVerificationCommand({ command: 'npm test; echo "exit $?"' })).toBe(false);
        expect(kindOf('node tests/login.spec.mjs')).toEqual(['test', 'tests/login.spec.mjs']);
        expect(kindOf('python3 scripts/generate_openapi_spec.py')).toBeNull();
    });

    test('tells which commands replace work tree files with content from Git', () => {
        for (const command of [
            'git fetch -q origin main && git merge --ff-only origin/main',
            'for w in /tmp/a /tmp/b; do git worktree remove --force $w; done; git -C /repo pull --ff-only',
            'git rebase origin/main',
            'git checkout -b fix/demo origin/main',
            'git switch feature',
            'git stash && python3 edit.py && git stash pop',
            'git checkout main',
            'git reset --hard origin/main',
            'git cherry-pick abc1234',
        ]) {
            expect(movesWorkTreeWithGit({ command })).toBe(true);
        }
        for (const command of [
            'git commit -m "merge the checkout fixes"',
            'echo "git merge --ff-only origin/main"',
            'git reset --soft HEAD~1',
            'git status --short && git diff --stat',
            'git apply change.patch',
            'git checkout -- src/app.ts',
            'git restore src/app.ts',
            'git checkout -b topic && python3 gen.py',
            'git stash list && python3 gen.py',
            'git stash show -p',
            'sed -i s/merge/join/ docs.md',
        ]) {
            expect(movesWorkTreeWithGit({ command })).toBe(false);
        }
    });

    test('classifies native memory CLI read vs save and parses JSON output', () => {
        const save = classifyShellCommand(
            { command: 'bun /opt/openchamber/packages/web/server/lib/agent-memory/native-cli.mjs memory --port 3000 save --scope project --title "Release rule" --body-file /tmp/note.md --json' },
            JSON.stringify({ status: 'ok', replaced: true, memory: { scope: 'project', title: 'Release rule', type: 'fact', body: 'Always tag before publish.' } }),
        );
        expect(save).toMatchObject({
            category: 'memory',
            mutatesState: true,
            action: 'save',
            scope: 'project',
            title: 'Release rule',
            memoryType: 'fact',
            replaced: true,
            body: 'Always tag before publish.',
        });

        const read = classifyShellCommand(
            { command: 'bun native-cli.mjs memory --port 3000 read --title "Release rule" --json' },
            JSON.stringify({ status: 'ok', memory: { title: 'Release rule', scope: 'global', type: 'preference', body: 'Prefer dark mode.' } }),
        );
        expect(read).toMatchObject({
            category: 'memory',
            mutatesState: false,
            action: 'read',
            scope: 'global',
            title: 'Release rule',
            memoryType: 'preference',
            body: 'Prefer dark mode.',
        });
        expect(hasMutatingShellCommand({ command: 'bun native-cli.mjs memory read --title "Release rule"' })).toBe(false);
        const note = 'note=$(mktemp); openchamber memory --port 3000 read --title Notes > "$note"';
        expect(hasMutatingShellCommand({ command: note })).toBe(false);
        expect(hasMutatingShellCommand({ command: 'openchamber memory save --help' })).toBe(false);
        expect(hasMutatingShellCommand({ command: 'openchamber memory --title save read' })).toBe(false);
        expect(classifyShellCommand({ command: `${note}; openchamber memory --port 3000 save --scope project --title Notes --body-file "$note"` }))
            .toMatchObject({ category: 'memory', action: 'save', title: 'Notes' });
    });

    test('distinguishes mutating remote/service/container/database commands from read-only inspections', () => {
        const sshWrite = classifyShellCommand({ command: 'ssh prod-1 "sudo systemctl restart openchamber"' });
        expect(sshWrite).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'ssh', host: 'prod-1' });
        expect(classifyShellCommand({ command: 'ssh prod-1 "systemctl status openchamber && ls -la"' })).toBeNull();

        const svc = classifyShellCommand({ command: 'sudo systemctl restart nginx' });
        expect(svc).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'service' });
        expect(classifyShellCommand({ command: 'systemctl status nginx' })).toBeNull();

        const docker = classifyShellCommand({ command: 'docker compose up -d' });
        expect(docker).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'container' });
        expect(classifyShellCommand({ command: 'docker ps -a' })).toBeNull();

        const sqlWrite = classifyShellCommand({ command: 'psql postgres://localhost/app -c "ALTER TABLE users ADD COLUMN active boolean"' });
        expect(sqlWrite).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'database' });
        expect(classifyShellCommand({ command: 'psql -c "SELECT count(*) FROM users"' })).toBeNull();
    });

    test('classifies lark-cli domain and read vs write intent', () => {
        const write = classifyShellCommand(
            { command: 'lark-cli docs +update --doc doccn123 --markdown "# Plan"' },
            'Updated https://example.feishu.cn/docx/doccn123',
        );
        expect(write).toMatchObject({
            category: 'lark',
            mutatesState: true,
            domain: 'docs',
            action: '+update',
            url: 'https://example.feishu.cn/docx/doccn123',
        });

        const read = classifyShellCommand({ command: 'lark-cli docs +fetch --doc doccn123' });
        expect(read).toMatchObject({
            category: 'lark',
            mutatesState: false,
            domain: 'docs',
            action: '+fetch',
        });
    });

    test('prioritizes state-changing milestones in compound commands', () => {
        const compound = classifyShellCommand(
            { command: 'bun test src/app.test.ts && git commit -m "fix: ship" && git push origin main' },
            '[main abc1234] fix: ship',
        );
        expect(compound?.category).toBe('git');
        expect(compound?.mutatesState).toBe(true);
    });

    test('handles review edge cases: read-only ssh arrows, docker --env redaction, systemctl --user, wrapper flags, git tag queries', () => {
        // Read-only ssh with arrows, comparison ops, quoted verbs or /dev/null must not leak.
        for (const readonlySsh of [
            'ssh prod-1 "git log --format=\'%h -> %s\' -n 5"',
            'ssh prod-1 "grep \'=>\' /etc/nginx/conf.d/app.conf"',
            'ssh prod-1 "awk \'$3 > 100 {print}\' /var/log/app.log"',
            'ssh prod-1 "grep \'rm -rf\' /var/log/syslog"',
            'ssh prod-1 "echo ok > /dev/null"',
        ]) {
            expect(classifyShellCommand({ command: readonlySsh })).toBeNull();
        }
        expect(classifyShellCommand({ command: 'ssh prod-1 "echo hi > /etc/motd"' })).toMatchObject({
            category: 'remoteOps',
            mutatesState: true,
            kind: 'ssh',
            host: 'prod-1',
        });

        // docker run --env must not leak secret into target
        const dockerEnv = classifyShellCommand({ command: 'docker run -d --rm --env API_KEY=super-secret-value node:20 node app.js' });
        expect(dockerEnv).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'container', target: 'run node:20' });
        expect(JSON.stringify(dockerEnv)).not.toContain('super-secret-value');

        const dockerPersistent = classifyShellCommand({ command: 'docker run --env API_KEY=super-secret-value node:20 node app.js' });
        expect(dockerPersistent).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'container', target: 'run node:20' });
        expect(JSON.stringify(dockerPersistent)).not.toContain('super-secret-value');

        // Combined short flag ending in -e must consume the env value and never expose secrets
        const dockerCombinedEnv = classifyShellCommand({ command: 'docker run --rm -de API_KEY=super-secret-value node:20 node app.js' });
        expect(dockerCombinedEnv).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'container', target: 'run node:20' });
        expect(JSON.stringify(dockerCombinedEnv)).not.toContain('super-secret-value');

        // Foreground ephemeral docker run --rm is a one-shot sandbox/test run, not a persistent container mutation
        for (const ephemeralDocker of [
            'docker run --rm --network none -v /opt/ai-draw:/src -w /src ai-draw-backend:latest python -B -m unittest discover -s tests',
            'docker run --rm -v /opt/app:/app -w /app node:22-alpine sh -c "npm test && npm run build"',
            'docker run --rm -v /etc/nginx/nginx.conf:/etc/nginx/nginx.conf:ro nginx:1.27-alpine nginx -t -d',
            'docker run --rm -wbuild node:20 npm test',
            'docker run --rm -uadmin alpine id',
            'docker run --rm -lprod app:latest pytest',
        ]) {
            expect(classifyShellCommand({ command: ephemeralDocker })).toBeNull();
            expect(hasMutatingShellCommand({ command: ephemeralDocker })).toBe(false);
        }

        // Ephemeral docker run --rm executing a SQL write still surfaces as a database write
        const dockerRmSql = classifyShellCommand({
            command: 'docker run --rm -i postgres:16-bookworm psql -c "UPDATE users SET active = true"',
        });
        expect(dockerRmSql).toMatchObject({ category: 'remoteOps', mutatesState: true, kind: 'database' });

        // gh secret with -a flag must skip flag value
        const ghAppSecret = classifyShellCommand({ command: 'gh secret set -a actions DEPLOY_KEY --body ultra-secret-val' });
        expect(ghAppSecret).toMatchObject({ category: 'forge', action: 'configSet', target: 'DEPLOY_KEY' });
        expect(JSON.stringify(ghAppSecret)).not.toContain('ultra-secret-val');

        // systemctl --user is a boolean flag
        expect(classifyShellCommand({ command: 'systemctl --user restart openchamber' })).toMatchObject({
            category: 'remoteOps',
            mutatesState: true,
            kind: 'service',
            target: 'restart openchamber',
        });
        expect(classifyShellCommand({ command: 'systemctl --user daemon-reload' })).toMatchObject({
            category: 'remoteOps',
            mutatesState: true,
            kind: 'service',
            target: 'daemon-reload',
        });

        // Wrapper commands with flags (sudo -u, env -i)
        expect(classifyShellCommand({ command: 'sudo -u postgres psql -c "UPDATE users SET active = true"' })).toMatchObject({
            category: 'remoteOps',
            mutatesState: true,
            kind: 'database',
        });
        expect(classifyShellCommand({ command: 'env -i PATH=/usr/bin git commit -m "fix: env"' })).toMatchObject({
            category: 'git',
            mutatesState: true,
            action: 'commit',
            message: 'fix: env',
        });

        // Read-only git tag queries must not classify as tag writes
        for (const readonlyTag of [
            'git tag --contains HEAD',
            'git tag --points-at HEAD',
            'git tag --merged main',
            'git tag --sort=-creatordate',
        ]) {
            expect(classifyShellCommand({ command: readonlyTag })).toBeNull();
        }
    });
});
