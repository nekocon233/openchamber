import { describe, expect, test } from 'bun:test';

import type { Metadata, ToolPart } from '@/lib/opencode/model';
import { hasShellEdit, shellEditTargets } from './shellEdits';
import { attributedFileChanges, isExpandableTool, isStandaloneTool, isStaticTool, showsWithFileChangesOnly } from './toolRenderUtils';

const finished = (tool: string, metadata: Metadata = {}): Pick<ToolPart, 'tool' | 'state'> => ({
    tool,
    state: { status: 'completed', input: {}, output: '', metadata, time: { start: 1, end: 2 } },
});
const recorded = (record: Metadata['recordedFileChanges'], files: Metadata['files'] = []): Metadata => ({ files, recordedFileChanges: record });
const aDiff = { filePath: '/work/project/a.cs', type: 'update', diff: '--- /work/project/a.cs\n+++ /work/project/a.cs\n@@ -1 +1 @@\n-a\n+b\n', additions: 1, deletions: 1 };

describe('tool rendering classification', () => {
    test('keeps navigation tools compact except native image views', () => {
        expect(isStaticTool('read')).toBe(true);
        expect(isStaticTool('skill')).toBe(true);
        expect(isExpandableTool('read')).toBe(false);
        expect(isExpandableTool('skill')).toBe(false);
        expect(isStaticTool('read', { nativeImageView: true })).toBe(false);
        expect(isExpandableTool('read', { nativeImageView: true })).toBe(true);
    });

    test('expands built-in tools without direct navigation', () => {
        expect(isExpandableTool('grep')).toBe(true);
        expect(isExpandableTool('webfetch')).toBe(true);
        expect(isExpandableTool('bash')).toBe(true);
        expect(isExpandableTool('plan_exit')).toBe(true);
    });

    test('expands custom and MCP tools', () => {
        expect(isExpandableTool('linear_list_issues')).toBe(true);
        expect(isExpandableTool('my-plugin_publish')).toBe(true);
        expect(isStaticTool('linear_list_issues')).toBe(false);
    });

    test('normalizes dotted and indexed tool names', () => {
        expect(isStaticTool('runtime.read:2')).toBe(true);
        expect(isExpandableTool('runtime.custom_tool:2')).toBe(true);
    });

    test('keeps edits, task changes, checklists, coordination tools, media, questions, subagents, plan mode and skills in the simplified transcript', () => {
        for (const tool of [
            'edit', 'write', 'multiedit', 'apply_patch', 'patch', 'create', 'file_write', 'notebookedit',
            'task', 'subagent', 'question', 'plan_enter', 'plan_exit', 'skill', 'Skill', 'Edit', 'runtime.write:1',
            'TaskCreate', 'TaskUpdate', 'TaskStop', 'runtime.taskupdate:2',
            'todowrite', 'update_steps', 'openchamber_checklist_update_checklist',
            'Monitor', 'schedule', 'SendMessage', 'send_message', 'PushNotification',
            'generate_image', 'openchamber_image',
        ]) {
            expect(showsWithFileChangesOnly(finished(tool))).toBe(true);
        }
        for (const tool of ['bash', 'shell', 'Read', 'read', 'Grep', 'grep', 'Glob', 'glob', 'TaskGet', 'TaskList', 'TaskOutput', 'webfetch', 'websearch', 'linear_list_issues', 'mcp__linear__list_issues', 'unknown']) {
            expect(showsWithFileChangesOnly(finished(tool))).toBe(false);
        }
        expect(showsWithFileChangesOnly({ tool: 'manage_task', state: { status: 'completed', input: { Action: 'kill', TaskId: 't-1' }, output: '', time: { start: 1, end: 2 } } })).toBe(true);
        expect(showsWithFileChangesOnly({ tool: 'manage_task', state: { status: 'completed', input: { Action: 'send_input', TaskId: 't-1', Input: 'y' }, output: '', time: { start: 1, end: 2 } } })).toBe(true);
        expect(showsWithFileChangesOnly({ tool: 'manage_task', state: { status: 'completed', input: { Action: 'list' }, output: '', time: { start: 1, end: 2 } } })).toBe(false);
        expect(showsWithFileChangesOnly({ tool: 'manage_task', state: { status: 'completed', input: { Action: 'status', TaskId: 't-1' }, output: '', time: { start: 1, end: 2 } } })).toBe(false);
    });

    test('keeps explicitly marked MCP calls in every execution state, not unmarked namesakes', () => {
        const states: Array<Exclude<ToolPart['state'], { status: 'pending' }>> = [
            { status: 'running', input: {}, time: { start: 1 } },
            { status: 'completed', input: {}, output: 'found', time: { start: 1, end: 2 } },
            { status: 'error', input: {}, error: 'failed', time: { start: 1, end: 2 } },
        ];
        for (const state of states) {
            const tool = 'docs_search';
            expect(showsWithFileChangesOnly({ tool, state: { ...state, metadata: { openchamberToolSource: 'mcp' } } })).toBe(true);
            expect(showsWithFileChangesOnly({ tool, state })).toBe(false);
        }
    });

    test('uses explicit MCP provenance before built-in row classification', () => {
        const metadata: Metadata = { openchamberToolSource: 'mcp' };
        for (const tool of ['docs_read', 'docs_skill', 'read', 'skill', 'runtime.read:2', 'subagent']) {
            expect(isExpandableTool(tool, metadata)).toBe(true);
            expect(isStaticTool(tool, metadata)).toBe(false);
            expect(isStandaloneTool(tool, metadata)).toBe(false);
        }
        expect(isStandaloneTool('task')).toBe(true);
        expect(isStaticTool('skill', {})).toBe(true);
        expect(isExpandableTool('skill', {})).toBe(false);
    });

    test('does not infer missing or malformed provenance on cached tools', () => {
        const unmarked: Metadata[] = [{}, { openchamberToolSource: 'MCP' }, { openchamberToolSource: true }, { openchamberToolSource: { type: 'mcp' } }];
        for (const metadata of unmarked) {
            expect(showsWithFileChangesOnly(finished('docs_search', metadata))).toBe(false);
        }
        expect(showsWithFileChangesOnly({ tool: 'docs_search', state: { status: 'pending', input: {}, raw: '' } })).toBe(false);
        expect(showsWithFileChangesOnly({ tool: 'skill', state: { status: 'pending', input: {}, raw: '' } })).toBe(true);
    });

    test('keeps a command once its CLI recorded the files it changed', () => {
        expect(showsWithFileChangesOnly(finished('bash', recorded({ withoutDiff: [], unnamed: 0 }, [aDiff])))).toBe(true);
        expect(showsWithFileChangesOnly(finished('bash', recorded({ withoutDiff: ['/work/project/Big.cs'], unnamed: 0 })))).toBe(true);
        expect(showsWithFileChangesOnly(finished('bash', { output: 'done', exit: 0 }))).toBe(false);
        expect(showsWithFileChangesOnly(finished('bash', recorded({ withoutDiff: [], unnamed: 0 })))).toBe(false);
        expect(showsWithFileChangesOnly({ tool: 'bash', state: { status: 'running', input: { command: 'ls' }, time: { start: 1 } } })).toBe(false);
        // Only a command's record counts.
        expect(showsWithFileChangesOnly(finished('grep', recorded({ withoutDiff: ['/work/project/Big.cs'], unnamed: 0 })))).toBe(false);
    });

    test('leaves a CLI record to the command unless a git step replaced work tree files', () => {
        const metadata = recorded({ withoutDiff: [], unnamed: 0 }, [aDiff]);
        expect(attributedFileChanges('bash', { command: 'python3 tools/bump.py' }, metadata)).toMatchObject({ hasDiffs: true });
        expect(attributedFileChanges('bash', { command: 'git commit -am "merge notes"' }, metadata)).toMatchObject({ hasDiffs: true });
        for (const command of [
            'git worktree prune; git fetch -q origin main && git merge --ff-only origin/main',
            'git stash && python3 tools/bump.py && git stash pop',
            'git switch main && git pull --ff-only',
        ]) {
            expect(attributedFileChanges('bash', { command }, metadata)).toBeNull();
        }
        // Restoring named files is the command's own change, so its record stays.
        expect(attributedFileChanges('bash', { command: 'git checkout -- src/a.cs' }, metadata)).toMatchObject({ hasDiffs: true });
        const pulled = { tool: 'bash', state: { status: 'completed', input: { command: 'git stash && git stash pop' }, output: '', metadata, time: { start: 1, end: 2 } } } as const;
        expect(showsWithFileChangesOnly(pulled)).toBe(false);
    });

    test('keeps shell edits in another worktree when the CLI omitted the change record', () => {
        const scratch = '/tmp/claude-1000/s/abc123/scratchpad';
        const visible = (command: string) => showsWithFileChangesOnly({
            tool: 'bash',
            state: { status: 'completed', input: { command }, output: '', time: { start: 1, end: 2 } },
        });
        for (const command of [
            "cd '../work trees/feature' && sed -i 's/old/new/' src/app.ts",
            "grep -rl old packages | xargs sed -i.bak 's/old/new/'",
            "grep -rlZ old src | xargs -0 -I '{}' sed -i 's/old/new/' '{}'",
            "cd ../feature && cat > src/app.ts <<'EOF'\nexport const value = 1;\nEOF",
            'cd ../feature && cat > tests/fixtures/expected.log',
            "cd ../feature && python3 -I - <<'PY'\np = 'app.py'\nopen(p, 'w', encoding='utf-8').write(s)\nPY",
            "python3 - <<'PY'\ntext = '''// browser's settings\nexport default {}'''\nopen(p,'w').write(text)\nPY",
            "python3 - <<'PY'\nwith open(\n    Path('app.py'),\n    mode='w'\n) as dest:\n    dest.write(data)\nPY",
            "python -c \"Path('../feature/notes.md').write_text(text)\"",
            "python3 - <<'PY'\ndef edit(path):\n    open(path, 'w').write(data)\nfor name in names:\n    edit(name)\nPY",
            "node -e \"require('fs').writeFileSync('../feature/app.ts', contents)\"",
            'git -C /worktrees/feature apply change.patch',
            'printf %s new >> "../feature/file name.txt"',
            'apply_patch <<PATCH\n*** Begin Patch\n*** End Patch\nPATCH',
            'mv src/old.ts ../feature/src/new.ts',
            "S=/tmp/claude-0/s/abc/scratchpad; cat - > \"$S/edit.py\" <<'PY'\nopen('out.txt', 'w').write('done')\nPY\ncd ../feature && python \"$S/edit.py\"",
            'cd /tmp/feature && touch src/app.ts',
            'cat > docs/scratchpad/check.mts',
            `cd ${scratch} && gh run view 42 --log > inspect.log && sed -i s/old/new/ /work/other/src/app.ts`,
            `S=${scratch}; S=../feature; rm "$S/old.ts"`,
            `cd ${scratch} && touch ../../../../../worktrees/feature/file.ts`,
            `cd ../feature && git status | tee ${scratch}/status.txt && cat > src/notes.md`,
            `cd "${scratch}" && git status > status.txt && cd - && printf x > README.md`,
            `OUT=/work/feature/README.md; cd "${scratch}" && printf x > "$OUT"`,
            `S=/work/feature; (S=${scratch}; echo hello > "$S/run.log"); echo ok > "$S/README.md"`,
            `S=${scratch}; printf x > "$S/../../../../../work/feature/fixtures/output.log"`,
            `S=${scratch}; cat > "$S/edit.py" <<'PY'\nopen('/work/feature/README.md', 'w').write(text)\nPY\npython "$S/edit.py"`,
        ]) {
            expect(visible(command)).toBe(true);
        }
        for (const command of [
            "cd ../feature && grep -n -i 'writeFileSync' app.ts",
            "rg 'sed -i|apply_patch|> file' ../feature",
            'grep -n foo\\>bar app.txt',
            "cat <<'EOF'\nsed -i 's/a/b/' src/app.ts\nEOF",
            "python3 - <<'PY'\nprint(open('app.py').read())\nPY",
            "python3 - <<'PY'\n# open(p, 'w')\nprint(Path('app.py').read_text().count('write_text('))\nPY",
            "python3 -c \"reader.open('data.tsv', 'r', 'tab')\"",
            "python3 -c \"client.open('doc.txt', 'v1', 'raw')\"",
            "sed -n '1,20p' ../feature/src/app.ts",
            "git -C ../feature diff --stat && git status --short",
            'git apply --check change.patch',
            'git rm --cached notes.txt',
            'git rm --dry-run notes.txt',
            'git mv -n src.ts dst.ts',
            'git status | tee -a /tmp/verify.log',
            `cd ${scratch}/ops && for run in 1 2; do gh run view $run --log > inspect-$run.log 2>/dev/null; grep event inspect-$run.log; done`,
            `cd ${scratch} && gh run view 42 --log | tee run.log | head`,
            `cd ../feature && cat > ${scratch}/probe.mts <<'EOF'\nconsole.log('probe')\nEOF\nnode ${scratch}/probe.mts`,
            `S=${scratch}; cat > "$S/check.js" <<'JS'\nconsole.log('ok')\nJS\nnode "$S/check.js"`,
            `S=${scratch}; cd $S; gh issue view 2 > $n-x.md; cat $n-x.md`,
            `S="${scratch}"; gh run view 42 --log > "\${S}/run.log"`,
            `cd ${scratch} && python -c "open('results.json', 'w').write(data)"`,
            `cp -r test-results ${scratch}/results`,
            'cd /tmp && gh run view 42 --log > inspect.log',
            `S=${scratch}; git status > "$S"/status.txt`,
            `cd "${scratch}" && git status | tee "$name.log"`,
            `S=${scratch}; cat > "$S/probe.py" <<'PY'\nprint(open('/work/feature/README.md').read())\nPY\npython "$S/probe.py"`,
            'cat docs.md | grep -i write 2>/dev/null',
            "echo \"open(p, 'w').write(s)\"",
            'echo "Document the CLI\n\nExample <user@example.org>" && git status --short',
            'printf "%s" "first line\nrm -f example.txt"',
            'grep "file" notes.md 2>&1',
        ]) {
            expect(visible(command)).toBe(false);
        }
        // A check that sends its output to /dev/null or a temp log is a check, not a file edit.
        for (const command of ['npm test >/dev/null 2>&1 | tail -20', 'npm run test > /tmp/build.log 2>&1; tail /tmp/build.log']) {
            expect(hasShellEdit({ command })).toBe(false);
            expect(visible(command)).toBe(true);
        }
        // Quoted email angle brackets in a git commit message do not count as a shell file edit,
        // while the git commit itself still survives as a state-changing milestone.
        const quotedCommit = 'git commit -m "Document the CLI\n\nExample <user@example.org>" && git status --short';
        expect(hasShellEdit({ command: quotedCommit })).toBe(false);
        expect(visible(quotedCommit)).toBe(true);
    });

    test('keeps state-changing shell milestones and checks while hiding read-only queries', () => {
        const visible = (command: string) => showsWithFileChangesOnly({
            tool: 'bash',
            state: { status: 'completed', input: { command }, output: '', time: { start: 1, end: 2 } },
        });
        for (const command of [
            'git commit -m "feat: add panel"',
            'git push origin HEAD:main',
            'git merge feat/demo',
            'git worktree add /tmp/wt -b feat/demo origin/main',
            'git tag v1.2.3',
            'gh pr create --title "Fix crash" --body "Details"',
            'gh pr merge 42 --squash',
            'gh workflow run deploy.yml --ref main',
            'gh issue edit 18 --add-label bug',
            'gh secret set API_KEY --body top-secret',
            'glab mr create --title "Update docs"',
            'bun native-cli.mjs memory save --scope project --title "Note" --body-file note.md',
            'ssh prod-1 "sudo systemctl restart openchamber"',
            'systemctl restart nginx',
            'docker compose up -d',
            'psql -c "UPDATE users SET active = true WHERE id = 1"',
            'lark-cli docs +update --doc doccn123 --markdown "# Hi"',
            'bun test src/app.test.ts',
            'npx vitest run',
            'pytest tests/test_api.py',
            'bun run check:changed',
            'bun run type-check',
            'bun run build:web',
            'node scripts/check-changed.mjs',
            'node ./node_modules/vitest/vitest.mjs run',
        ]) {
            expect(visible(command)).toBe(true);
        }
        for (const command of [
            'git status --short',
            'git diff --stat',
            'git commit --dry-run -m "check"',
            'gh pr view 42',
            'gh run list --limit 10',
            'gh api repos/org/repo/pulls',
            'bun native-cli.mjs memory read --title "Note" --json',
            'ssh prod-1 "systemctl status nginx"',
            'psql -c "SELECT count(*) FROM users"',
            'lark-cli docs +fetch --doc doccn123',
        ]) {
            expect(visible(command)).toBe(false);
        }
    });

    test('keeps the failure of a compound edit even when a later step failed', () => {
        const input = { command: 'cd ../feature && sed -i s/old/new/ x.ts && npm test' };
        const time = { start: 1, end: 2 };
        expect(showsWithFileChangesOnly({ tool: 'runtime.shell:2', state: { status: 'error', input, error: 'Test failed', time } })).toBe(true);
        expect(showsWithFileChangesOnly({ tool: 'grep', state: { status: 'completed', input, output: '', time } })).toBe(false);
    });

    test('hides routine calls from the start and shows a file operation as soon as its input arrives', () => {
        for (const state of [
            { status: 'pending', raw: '' },
            { status: 'running', time: { start: 1 } },
        ] as const) {
            for (const tool of ['read', 'grep', 'glob', 'websearch', 'TaskGet', 'bash']) {
                expect(showsWithFileChangesOnly({ tool, state: { ...state, input: { command: 'sleep 600' } } })).toBe(false);
            }
            for (const tool of ['TaskCreate', 'TaskUpdate', 'TaskStop', 'skill', 'edit']) {
                expect(showsWithFileChangesOnly({ tool, state: { ...state, input: {} } })).toBe(true);
            }
            expect(showsWithFileChangesOnly({ tool: 'bash', state: { ...state, input: {} } })).toBe(false);
            expect(showsWithFileChangesOnly({ tool: 'bash', state: { ...state, input: { command: 'rm ../feature/old.ts' } } })).toBe(true);
        }
        expect(showsWithFileChangesOnly({ tool: 'bash', state: { status: 'error', input: {}, error: 'Interrupted', time: { start: 1, end: 2 } } })).toBe(false);
    });

    test('parses ln -s, mv --target-directory=, dot destinations, Windows basenames and wrapped rm', () => {
        expect(shellEditTargets({ command: 'ln -s target.txt link.txt' })).toEqual([
            { action: 'write', path: 'link.txt' },
        ]);
        expect(shellEditTargets({ command: 'mv --target-directory=archive/ a.ts b.ts' })).toEqual([
            { action: 'move' },
        ]);
        expect(shellEditTargets({ command: 'mv ../other/foo.ts .' })).toEqual([
            { action: 'move', from: '../other/foo.ts', path: './foo.ts' },
        ]);
        expect(shellEditTargets({ command: 'cp C:\\dir\\a.ts archive/' })).toEqual([
            { action: 'copy', from: 'C:\\dir\\a.ts', path: 'archive/a.ts' },
        ]);
        expect(shellEditTargets({ command: 'sudo -u app rm -rf cache/' })).toEqual([
            { action: 'delete', path: 'cache/', recursive: true },
        ]);
    });

    test('filters scratch outputs while keeping workspace edits in the same command', () => {
        const reports = 'export REPORTS=/tmp/check-42.X5cZK69f';
        const temp = '/tmp/browser-check.X5cZK69f';
        const report = `file=${temp}/$(basename "$test_file").out; bun test "$test_file" > "$file" 2>&1`;
        const node = (body: string) => `node --input-type=module <<'JS'\nimport {writeFileSync} from 'node:fs';\n${body}\nJS`;
        const screen = 'Buffer.from((await client.send("Page.captureScreenshot", {format:"png",clip})).data,"base64")';
        const snap = `const snap=async name=>writeFileSync("${temp}/"+name+'.png',${screen});`;
        const capture = `writeFileSync('/mnt/data/preview.png', ${screen});`;
        const browser = `writeFileSync('${temp}/chrome.pid', String(proc.pid)); writeFileSync('${temp}/cdp', target.webSocketDebuggerUrl);`;
        const helper = "const save = name => fs.writeFileSync(name, contents);";
        const namedHelper = 'async function save(name) { await fs.writeFile(name, contents); }';
        const snapshots = 'cd /work/merge && f=docs/README.md; git show :1:$f > /tmp/check/doc-base.md; git show :2:$f > /tmp/check/doc-ours.md; git show :3:$f > /tmp/check/doc-theirs.md';
        for (const scratchOnly of [
            node(snap + 'await client.connect();'),
            `curl -fsS -X POST http://localhost:4000/api/session > "${temp}/session.json"`,
            `D=${temp}; curl -fsS -X POST http://localhost:4000/api/session | tee "$D/session.json"`,
            node(snap + 'await snap("before")'),
            node(snap.replace('browser-check.', 'check.') + "await snap('test');"),
            node(snap + 'const sample = "const snap=async ..."; await snap("after")'),
            node(snap + `writeFileSync('${temp}/proof.png',${screen});`),
            node(snap + capture),
            node(browser),
            node(helper + 'console.log("checking");'),
            node(namedHelper + 'console.log("checking");'),
            node('const screenshot = async filename => writeFileSync(filename, await page.screenshot()); await client.connect();'),
            node('const screenshot = async filename => writeFileSync(filename, await page . screenshot()); console.log(`screenshot ready`);'),
            'D=$(mktemp -d /tmp/claude-0/diag.XXXXXX); gh run download 42 -D "$D"; rm -rf "$D"',
            `cd ${temp}; node check.mjs final mobile zh-CN > final-mobile.log 2>&1`,
            `cd ${temp}; node --no-warnings check.mjs final mobile zh-CN > final-mobile.log 2>&1`,
            snapshots,
            `${snapshots}; rm /tmp/check/doc-ours.md`,
            'git show :2:src/app.ts > /private/tmp/merge/app.ours.ts; git show :3:src/app.ts > /private/tmp/merge/app.theirs.ts',
            `${reports}; gh api repos/org/repo/actions/runs > "$REPORTS/runs.json" 2>"$REPORTS/gh-hint"`,
            `${reports}; gh api jobs | tee "\${REPORTS}/jobs-$id.json"`,
            `${reports}; if gh api jobs > "$REPORTS/latest.json"; then cp "$REPORTS/latest.json" "$REPORTS/jobs-$id.json"; rm "$REPORTS/jobs-$id.json"; fi`,
            'gh run view 42 > /private/tmp/check-42.X5cZK69f/status.json',
            'note=$(mktemp); echo done > "$note"; rm "$note"',
            'D=$(mktemp -d); gh run view 42 > "$D/status.json"; rm -rf "$D"',
            `${reports}; cat > "$REPORTS/body.md" <<'EOF'\nnotes\nEOF`,
            'D="$(mktemp -d)"; gh run view 42 > "$D/run.json"',
            'D=$(mktemp -d); gh api jobs > "$D/jobs.json"; rm "$D/jobs.json"',
            'D=$(mktemp -d /var/tmp/check.XXXXXX); gh api jobs | tee "$D/jobs.json"',
            'L=/tmp/claude-0/-tmp-magpie-claude-work-0/69265505-5c48-4690-b16c-dd73d5403774/scratchpad/promote.log; gh run view 1 > "$L" 2>"$L.err"',
            'S=/tmp/claude-0/-opt-perohub/adfdca26-b34a-4bce-87c3-0a57033a727a/scratchpad; D=$S/ui; rm -rf $D; mkdir -p $D',
            "S=/tmp/claude-0/-tmp-magpie-claude-work-0/3f38351f-2fa9-4fc1-af54-bf78fae48593/scratchpad; cat > \"$S/body.md\" <<'EOF'\nhello\nEOF",
            'cp src/App.tsx /tmp/claude-0/App.tsx.keep',
            'mkdir -p /tmp/claude-0/preflight && gh api repos/a/b > /tmp/claude-0/preflight/vars.json',
        ]) {
            expect(shellEditTargets({ command: scratchOnly })).toEqual([]);
            expect(showsWithFileChangesOnly({ tool: 'bash', state: { status: 'completed', input: { command: scratchOnly }, output: '', metadata: {}, time: { start: 1, end: 2 } } })).toBe(false);
        }
        // A check whose output lands in a scratch file stays listed as a check and edits nothing.
        for (const check of [
            report,
            `${reports}; node --test >"$REPORTS/workflows.log" 2>&1`,
            'D=$(mktemp -d); bun test > "$D/test.log"',
            'D=$(mktemp -d); pnpm test > "$D/check.json"',
            'node scripts/check.mjs >/tmp/claude-0/pn.txt 2>&1',
        ]) {
            expect(shellEditTargets({ command: check })).toEqual([]);
            expect(showsWithFileChangesOnly({ tool: 'bash', state: { status: 'completed', input: { command: check }, output: '', metadata: {}, time: { start: 1, end: 2 } } })).toBe(true);
        }

        // Moving a workspace file into Claude's temp directory records the workspace removal without leaking the temp path.
        expect(shellEditTargets({ command: 'mv src/old.ts /tmp/claude-0/old.ts.bak' })).toEqual([
            { action: 'delete', path: 'src/old.ts' },
        ]);

        // Real workspace edit alongside a project-slug scratchpad redirect keeps only the workspace edit.
        const mixed = 'S=/tmp/claude-0/-tmp-magpie-claude-work-0/abc/scratchpad; gh run view 42 > "$S/out.log"; cd ../feature && sed -i s/a/b/ src/app.ts';
        expect(shellEditTargets({ command: mixed }).map((e) => ({ action: e.action, path: e.path }))).toEqual([
            { action: 'edit', path: '../feature/src/app.ts' },
        ]);
        const check = `${reports}; gh api jobs > "$REPORTS/jobs.json"`;
        const mixedBrowser = node(snap + capture + browser + "writeFileSync('src/app.ts', 'updated');");
        const realFiles = shellEditTargets({ command: mixedBrowser, workdir: '/repo' });
        expect(realFiles.map((edit) => edit.path)).toEqual(['/repo/src/app.ts']);
        expect(realFiles[0].preview?.()).toEqual([{ before: '', after: 'updated' }]);
        const conditional = node('const mode="check"; switch(mode) { case "build": log(); writeFileSync("src/app.ts", "built"); break; }');
        expect(shellEditTargets({ command: conditional })).toEqual([{ action: 'write', path: 'src/app.ts' }]);
        expect(showsWithFileChangesOnly({ tool: 'bash', state: {
            status: 'completed', input: { command: node(browser) }, output: '', time: { start: 1, end: 2 },
            metadata: recorded({ withoutDiff: [temp + '/cdp'], unnamed: 0 }),
        } })).toBe(true);
        expect(hasShellEdit({ command: node(browser), workdir: temp })).toBe(true);
        expect(hasShellEdit({ command: node(capture), workdir: '/mnt/data' })).toBe(true);
        expect(hasShellEdit({ command: 'node check.mjs > fixtures/expected.log', workdir: temp })).toBe(true);
        expect(hasShellEdit({ command: 'node check.mjs final mobile > final-mobile.log', workdir: temp })).toBe(false);
        expect(hasShellEdit({ command: 'node test.js > expected.log', workdir: '/tmp/project.A1B2C3' })).toBe(true);
        expect(hasShellEdit({ command: 'node test.js final mobile > expected-mobile.log', workdir: '/tmp/project.A1B2C3' })).toBe(true);
        expect(hasShellEdit({ command: 'node check.mjs mobile > expected.log', workdir: temp })).toBe(true);
        expect(hasShellEdit({ command: 'node check.mjs > expected.log', workdir: '/tmp/project.release' })).toBe(true);
        for (const status of ['pending', 'running', 'error'] as const) {
            const state = { status, input: { command: node(snap) }, raw: '', error: 'Stopped', time: { start: 1, end: 2 } };
            expect(showsWithFileChangesOnly({ tool: 'bash', state })).toBe(false);
        }
        expect(hasShellEdit({ command: 'cd docs && git show :2:guide.md > ../ours.md', workdir: '/tmp/project' })).toBe(true);
        expect(hasShellEdit({ command: 'cd /work && git show :2:a > /tmp/project/ours.md; git show :3:a > /tmp/project/theirs.md', workdir: '/tmp/project' })).toBe(true);
        expect(hasShellEdit({ command: 'cd docs; git show :2:a > /tmp/./project/ours.md; git show :3:a > /tmp/./project/theirs.md', workdir: '/tmp/project' })).toBe(true);
        expect(shellEditTargets({ command: `${snapshots}; sed -i s/one/two/ docs/README.md` }).map((edit) => edit.path))
            .toEqual(['/work/merge/docs/README.md']);
        expect(showsWithFileChangesOnly({ tool: 'bash', state: {
            status: 'completed', input: { command: snapshots }, output: '', time: { start: 1, end: 2 },
            metadata: recorded({ withoutDiff: ['/tmp/check/doc-base.md'], unnamed: 0 }),
        } })).toBe(true);
        expect(shellEditTargets({ command: `${check}; sed -i s/a/b/ /tmp/feature/src/app.ts` }).map((edit) => edit.path))
            .toEqual(['/tmp/feature/src/app.ts']);
        for (const command of [
            `${reports}; REPORTS=./fixtures; gh api jobs > "$REPORTS/jobs.json"`,
            node(helper + 'save("app.ts");'),
            `curl -s "$api/session" > "${temp}/config.json"`,
            `curl -fsSL https://example.com/fixtures/session.json > "${temp}/session.json"`,
            `jq -S . fixtures/input.json | tee ${temp}/session.json`,
            `curl -s http://localhost:4000/api/session | jq . | tee ${temp}/session.json`,
            `curl -s http://localhost:4000/api/session | tee ${temp}/session.json fixtures/session.json`,
            'curl -s "$api/session" > /tmp/feature.X5cZK69f/session.json',
            'file=fixtures/$(basename "$test_file").out; bun test > "$file"',
            `file=${temp}/fixture.out; cat data > "$file"`,
            `${report}; echo change > src/app.ts`,
            node(helper + 'files.forEach(save);'),
            node(namedHelper + 'await save("app.ts");'),
            node("writeFileSync('/mnt/data/preview.png', renderArtwork());"),
            node(`writeFileSync('tests/fixture.png', ${screen});`),
            node(`writeFileSync('/tmp/other-worktree/assets/preview.png', ${screen});`),
            node(`writeFileSync('/tmp/other-worktree.X5cZK69f/preview.png', ${screen});`),
            node(`writeFileSync('/tmp/project-browser.X5cZK69f/preview.png', ${screen});`),
            node(`writeFileSync('/tmp/other-worktree.X5cZK69f/chrome.pid', String(proc.pid));`),
            node(`writeFileSync('${temp}/../other/screen.png', ${screen});`),
            node(`const name = '../repo/baseline'; writeFileSync('${temp}/' + name + '.png', ${screen});`),
            node(snap + "await snap('../repo/baseline')"),
            node(snap + "const name='../repo/baseline'; await snap(name)"),
            node(`writeFileSync('${temp}/chrome.pid', 'fixture');`),
            node(`writeFileSync('${temp}/cdp', config);`),
            node(`writeFileSync('${temp}/proof.png', data); ${capture}`),
            node(`writeFileSync(unknownPath, ${screen});`),
            'node check.mjs > expected.log',
            'git show :2:src/app.ts > /tmp/feature/src/app.ts',
            'git show :2:guide.md > /tmp/project/ours.md',
            'git show :2:a > /tmp/project/ours.md; git show :3:b > /tmp/project/theirs.md',
            'git show :2:a > /tmp/project/ours.md; git show :3:a > /tmp/other/theirs.md',
            `${snapshots}; echo changed > /tmp/check/doc-ours.md`,
            'git show :3:src/app.ts > /tmp/check/doc-ours.md',
            'git show HEAD:src/app.ts > /tmp/check/doc-base.md',
            'git show :2:src/app.ts > docs/ours.md',
            'cd /tmp/feature && git show :2:docs/ours.md > docs/ours.md',
            'git show :2:src/app.ts >> /tmp/check/doc-ours.md',
            `${snapshots}; git restore --worktree -- "$f"`,
            `${reports}; echo changed > "$REPORTS/../feature/app.ts"`,
            `${reports}; cp "$REPORTS/jobs.json" fixtures/jobs.json`,
            'echo changed > /tmp/feature.X5cZK69f/src/app.ts',
            'echo changed > /tmp/feature.X5cZK69f/package.json',
            'D=$(mktemp -d); printf hello > "$D/app.ts"',
            'D=$(mktemp -d); cd "$D"; git show HEAD:main.ts > main.ts',
            'git show HEAD:src/main.ts > /tmp/project.release/main.ts',
            'jq . defaults.json > /tmp/project.release/config.json',
            'note=$(mktemp); printf hello > \'$note\'',
            'REPORTS=/opt/project; REPORTS=/tmp/check-42.X5cZK69f cat template.md > "$REPORTS/README.md"',
            "echo contents > '$(mktemp)'",
            `${reports}; cat > "$REPORTS/edit.py" <<'PY'\nopen("app.ts","w").write("ok")\nPY\npython "$REPORTS/edit.py"`,
            'D=$(mktemp -d); gh api jobs > "$D/jobs.json"; git restore --worktree -- "${snapshots[@]}"',
            'note=$(mktemp); note=./notes.md; printf hello > "$note"',
            'note=$(mktemp ./local.XXXXXX); printf hello > "$note"',
            'D=$(mktemp -d); gh api jobs > "$D/jobs.json"; D=fixtures; rm "$D/jobs.json"',
            'sed -i s/a/b/ /tmp/feature.X5cZK69f/state.json',
            'gh api jobs > "$REPORTS/jobs.json"',
            'D=$(mktemp -d); echo changed > "$D/../feature/app.ts"',
        ]) expect(hasShellEdit({ command })).toBe(true);

        const scripts = `A=$(mktemp); B=$(mktemp)
cat > "$A" <<'PY'
open('out.txt', 'w').write('done')
PY
cat > "$B" <<'PY'
print('hello')
PY`;
        expect(shellEditTargets({ command: `${scripts}\npython "$A"` }).map((edit) => edit.path)).toEqual(['out.txt']);
        expect(hasShellEdit({ command: `${scripts}\npython "$B"` })).toBe(false);
        const nested = `${scripts}\n(A=$(mktemp); cat > "$A" <<'PY'\nprint('other')\nPY\n)\npython "$A"`;
        expect(shellEditTargets({ command: nested }).map((edit) => edit.path)).toEqual(['out.txt']);
        const workdir = '/tmp/feature.X5cZK69f';
        for (const command of ['jq . defaults.json > config.json', 'printf "{}" | tee config.json', 'cp defaults.json config.json']) {
            expect(hasShellEdit({ command, workdir })).toBe(true);
            expect(hasShellEdit({ command: `cd ${workdir}; ${command}` })).toBe(true);
            const external = command.replace(/\w+\.json/g, (file) => `${workdir}/${file}`);
            expect(hasShellEdit({ command: external, workdir: '/opt/project' })).toBe(true);
        }

        for (const status of ['pending', 'running', 'error'] as const) {
            const state = { status, input: { command: check }, raw: '', error: 'Interrupted', time: { start: 1, end: 2 } };
            expect(showsWithFileChangesOnly({ tool: 'bash', state })).toBe(false);
        }
        expect(showsWithFileChangesOnly({ tool: 'bash', state: {
            status: 'completed', input: { command: check }, output: '', time: { start: 1, end: 2 },
            metadata: recorded({ withoutDiff: ['/tmp/check-42.X5cZK69f/jobs.json'], unnamed: 0 }),
        } })).toBe(true);
    });

    test('hides single-step file operations when hideFileOperations is on while keeping tasks, milestones and MCP', () => {
        const opts = { hideFileOperations: true };
        for (const tool of ['edit', 'multiedit', 'write', 'apply_patch', 'patch', 'create', 'file_write', 'notebookedit']) {
            expect(showsWithFileChangesOnly(finished(tool), opts)).toBe(false);
        }
        expect(showsWithFileChangesOnly(finished('bash', recorded({ withoutDiff: ['/work/a.ts'], unnamed: 0 })), opts)).toBe(false);
        expect(showsWithFileChangesOnly({
            tool: 'bash',
            state: { status: 'completed', input: { command: "sed -i 's/a/b/' src/app.ts" }, output: '', metadata: {}, time: { start: 1, end: 2 } },
        }, opts)).toBe(false);

        // Compound command that edits a file and commits still survives via the git milestone.
        expect(showsWithFileChangesOnly({
            tool: 'bash',
            state: { status: 'completed', input: { command: "sed -i 's/a/b/' src/app.ts && git commit -m 'fix'" }, output: '', metadata: {}, time: { start: 1, end: 2 } },
        }, opts)).toBe(true);
        // Edit + ephemeral foreground `docker run --rm` test run is hidden when hideFileOperations is on.
        expect(showsWithFileChangesOnly({
            tool: 'bash',
            state: {
                status: 'completed',
                input: { command: "sed -i 's/a/b/' src/a.ts && sed -i 's/c/d/' src/b.ts && docker run --rm --network none -v /repo:/src app:latest python -B -m unittest" },
                output: '',
                metadata: {},
                time: { start: 1, end: 2 },
            },
        }, opts)).toBe(false);
        // Non-file milestones, tasks, skills, media, and MCP calls remain visible.
        for (const tool of ['TaskCreate', 'TaskUpdate', 'TaskStop', 'update_steps', 'todowrite', 'Monitor', 'schedule', 'SendMessage', 'task', 'question', 'plan_enter', 'skill', 'generate_image']) {
            expect(showsWithFileChangesOnly(finished(tool), opts)).toBe(true);
        }
        expect(showsWithFileChangesOnly(finished('write', { openchamberToolSource: 'mcp' }), opts)).toBe(true);
    });
});
