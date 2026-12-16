import { act } from 'react';
import { expect, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from "@opencode/client"
import { type ToolPart as ToolPartData } from "@/lib/opencode/model"
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { useUIStore } from '@/stores/useUIStore';
import { useSkillsStore } from '@/stores/useSkillsStore';

// Bun does not implement Vite's worker asset-query imports.
plugin({
  name: 'tool-concise-worker-url',
  setup(build) {
    build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
      contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`,
      loader: 'js',
    }));
  },
});

const { default: ToolPart } = await import('./ToolPart');
const { StaticToolRow } = await import('./ProgressiveGroup');

const unexpectedThemeChange = (): never => { throw new Error('Rendering must not change the theme'); };
const theme = getDefaultTheme(false);
const themeContext: ThemeContextValue = {
  currentTheme: theme,
  availableThemes: [theme],
  setTheme: unexpectedThemeChange,
  customThemesLoading: false,
  reloadCustomThemes: unexpectedThemeChange,
  importTheme: unexpectedThemeChange,
  deleteImportedTheme: unexpectedThemeChange,
  customThemeIds: [],
  isSystemPreference: false,
  setSystemPreference: unexpectedThemeChange,
  themeMode: 'light',
  setThemeMode: unexpectedThemeChange,
  lightThemeId: theme.metadata.id,
  darkThemeId: getDefaultTheme(true).metadata.id,
  setLightThemePreference: unexpectedThemeChange,
  setDarkThemePreference: unexpectedThemeChange,
};

const toolPart = (id: string, tool: string, state: ToolPartData['state']): ToolPartData => ({
  id, sessionID: 'ses_concise', messageID: 'msg_concise', type: 'tool', tool, callID: `call_${id}`, state,
});

const bash = toolPart('prt_bash', 'bash', {
  status: 'completed',
  input: { command: 'ls -la' },
  output: 'total 8\nnotes.txt\nhello.txt\n',
  title: 'ls -la',
  metadata: {},
  time: { start: 1, end: 2 },
});

const edit = toolPart('prt_edit', 'edit', {
  status: 'completed',
  input: { filePath: 'hello.txt', oldString: 'hello', newString: 'hello there' },
  output: 'Edit applied.',
  title: 'hello.txt',
  metadata: { diff: '--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-hello\n+hello there\n' },
  time: { start: 1, end: 2 },
});

const nativeEdit = toolPart('prt_native_edit', 'edit', {
  status: 'completed', input: { filePath: 'hello.txt' }, output: 'Edit applied.', title: 'hello.txt',
  metadata: { nativeBackend: 'antigravity', nativeDiffScope: 'replacement',
    diff: '--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-hello\n+hello there\n' },
  time: { start: 1, end: 2 },
});

const replacementPath = '/tmp/an-isolated-worktree-with-a-long-name/packages/ui/src/example.ts';
const replacementPatch = `--- ${replacementPath}\n+++ ${replacementPath}\n@@ -1,3 +1,3 @@\n-unchanged before\n-old value\n-unchanged after\n+unchanged before\n+new value\n+unchanged after\n`;
const replacementEdit = toolPart('prt_replacement', 'edit', {
  status: 'completed', input: { filePath: replacementPath, oldString: 'unchanged before\nold value\nunchanged after\n', newString: 'unchanged before\nnew value\nunchanged after\n' },
  output: '', metadata: { nativeBackend: 'antigravity', nativeDiffScope: 'replacement',
    files: [{ filePath: replacementPath, type: 'update', diff: replacementPatch }], diff: replacementPatch },
  time: { start: 1, end: 2 },
});

const failed = toolPart('prt_failed', 'bash', {
  status: 'error',
  input: { command: 'ls /missing' },
  error: 'ls: /missing: No such file or directory\nexit code 1',
  time: { start: 1, end: 2 },
});

const checklistState: Extract<ToolPartData['state'], { status: 'completed' }> = {
  status: 'completed',
  input: { todos: [
    { id: 'research', content: 'Read the current implementation', status: 'completed' },
    { id: 'implement', content: 'Update the checklist display', status: 'in_progress' },
    { id: 'verify', content: 'Verify desktop and mobile', status: 'pending' },
  ] },
  output: '{"openchamberChecklist":1,"digest":"internal-receipt"}',
  metadata: { nativeBackend: 'antigravity', openchamberToolSource: 'mcp' },
  time: { start: 1, end: 2 },
};
const checklist = toolPart('prt_checklist', 'openchamber_checklist_update_checklist', checklistState);

// Commands whose file changes Claude Code recorded, as the native server
// projects them: the diffs it kept, and the files it named without one.
const recordedDiff = '--- /p/src/a.cs\n+++ /p/src/a.cs\n@@ -1,1 +1,1 @@\n-old line\n+new line\n';
const commandWithDiff = toolPart('prt_command_diff', 'bash', {
  status: 'completed',
  input: { command: 'python3 edit.py', description: 'Rewrite the parser' },
  output: 'done\n',
  metadata: {
    files: [{ filePath: '/p/src/a.cs', type: 'update', diff: recordedDiff, additions: 1, deletions: 1 }],
    diff: recordedDiff,
    recordedFileChanges: { withoutDiff: [], unnamed: 0 },
  },
  time: { start: 1, end: 2 },
});
const commandNamesOnly = toolPart('prt_command_names', 'bash', {
  status: 'completed',
  input: { command: 'cat > /p/src/Big.cs' },
  output: '',
  metadata: { recordedFileChanges: { withoutDiff: ['/p/src/Big.cs'], unnamed: 0 } },
  time: { start: 1, end: 2 },
});
const commandManyNames = toolPart('prt_command_many', 'bash', {
  status: 'completed',
  input: { command: 'python3 gen.py' },
  output: 'done\n',
  metadata: { recordedFileChanges: { withoutDiff: [1, 2, 3, 4, 5, 6].map((index) => `/p/gen/${index}.txt`), unnamed: 0 } },
  time: { start: 1, end: 2 },
});

test('the concise transcript shows a call as Name(argument) over one result line, details folded', async () => {
  const happyWindow = new Window({ url: 'http://localhost' });
  const globals = {
    window: happyWindow,
    document: happyWindow.document,
    navigator: happyWindow.navigator,
    localStorage: happyWindow.localStorage,
    customElements: happyWindow.customElements,
    Node: happyWindow.Node,
    Text: happyWindow.Text,
    NodeList: happyWindow.NodeList,
    Element: happyWindow.Element,
    HTMLElement: happyWindow.HTMLElement,
    SVGElement: happyWindow.SVGElement,
    requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
    cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
    getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
    MutationObserver: happyWindow.MutationObserver,
    ResizeObserver: happyWindow.ResizeObserver,
    // Expanding a row dispatches a CustomEvent on it.
    CustomEvent: happyWindow.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const sdk = OpenCode.make({
    baseUrl: 'http://localhost',
    fetch: async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } }),
  });
  const toggled: string[] = [];
  const render = async (part: ToolPartData, isExpanded = false) => {
    await act(async () => {
      root.render(
        <SyncProvider sdk={sdk} directory="/workspace">
          <I18nProvider>
            <ThemeSystemContext.Provider value={themeContext}>
              <ToolPart part={part} isExpanded={isExpanded} isMobile={false} onToggle={(id) => { toggled.push(id); }} />
            </ThemeSystemContext.Provider>
          </I18nProvider>
        </SyncProvider>,
      );
    });
    // Let the row's timers and deferred mounts land inside act.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  };
  const row = () => container.querySelector<HTMLElement>('[role="button"][aria-expanded]');
  const originalSkills = useSkillsStore.getState().skills;

  try {
    useUIStore.setState({ chatTranscriptStyle: 'claude-code' });

    await render(bash);
    expect(row()?.textContent).toBe('Bash(ls -la)3 lines');
    expect(row()?.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('notes.txt');
    await act(async () => { row()?.click(); });
    expect(toggled).toEqual(['prt_bash']);

    const completed = { status: 'completed', time: { start: 1, end: 2 }, output: 'OK' } as const;
    await render(toolPart('task-create', 'TaskCreate', { ...completed, input: { subject: 'Prepare patch', description: 'Longer instructions' } }));
    expect(row()?.textContent).toBe('TaskCreate(Prepare patch)');
    await render(toolPart('task-update', 'TaskUpdate', { ...completed, input: { taskId: '41', status: 'completed' } }));
    expect(row()?.textContent).toBe('TaskUpdate(41 · Completed)');
    await render(toolPart('task-stop', 'TaskStop', { ...completed, input: { task_id: 'build-07' } }));
    expect(row()?.textContent).toBe('TaskStop(build-07)');
    const script = "cd ../branch && python3 - <<'PY'\nopen('notes.md', 'w').write('new')\nPY";
    const external = toolPart('cross-worktree', 'bash', { ...completed, input: { command: script, description: 'Update notes.md' } });
    await render(external);
    expect(row()?.textContent).toBe('Write(../branch/notes.md)');
    expect(container.textContent).toContain('+new');
    await render(external, true);
    expect(container.textContent).toContain('Bash');
    expect(container.textContent).toContain("open('notes.md', 'w')");
    for (const [command, expected] of [
      ['touch "src/new file.ts"', 'Write(src/new file.ts)'],
      ["cd ../feature && sed -i 's/red/green/' src/style.css", 'Edit(../feature/src/style.css)'],
      ['git -C ../feature rm -- obsolete.ts', 'Delete(../feature/obsolete.ts)'],
      ['printf %s value > config.json', 'Write(config.json)'],
      ['cp -r results ../report 2>&1', 'Copy(results → ../report)'],
      ['mv src/old.ts dst/new.ts', 'Move(src/old.ts → dst/new.ts)'],
      ['rm old.log 2>/dev/null', 'Delete(old.log)'],
      ['touch path\\ with\\ spaces.ts', 'Write(path with spaces.ts)'],
      ['sed -i -e "s/red/blue/" app.ts 2>&1', 'Edit(app.ts)'],
      ["sed -i '' 's/a/b/' app.ts", 'Edit(app.ts)'],
      ["python3 - <<'PY' | sort\nopen('data.txt', 'x').write(text)\nPY", 'Write(data.txt)'],
      ['mv src/a.ts src/b.ts archive/', 'Patch(src/a.ts → archive/a.ts, src/b.ts → archive/b.ts)'],
      ['S=/tmp/claude-0/s/abc123/scratchpad; gh run view 42 --log > $S/inspect.log; cd ../feature && sed -i s/a/b/ src/app.ts', 'Edit(../feature/src/app.ts)'],
      ["node -e \"fs.writeFileSync('app.ts', data)\"", 'Write(app.ts)'],
      ["python3 - <<'PY'\np = 'src/app.py'\nopen(p, 'w').write(data)\nPY", 'Write(src/app.py)'],
      ["python -c \"Path('obsolete.txt').unlink()\"", 'Delete(obsolete.txt)'],
      ["apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: demo.ts\n+value\n*** End Patch\nEOF", 'Patch(demo.ts)'],
    ]) {
      await render(toolPart('shell-edit', 'bash', { ...completed, input: { command } }));
      expect(row()?.textContent).toBe(expected);
    }
    await render(toolPart('shell-many', 'bash', { ...completed, input: { command: 'rm old.ts test.ts && touch new.ts' } }));
    expect(container.textContent).toContain('Delete old.ts');
    expect(container.textContent).toContain('Delete test.ts');
    expect(container.textContent).toContain('Create new.ts');
    const batch = "cd ../feature && python3 - <<'PY'\ndef edit(path, pairs):\n    text = open(path).read()\n    open(path, 'w').write(text)\nedit('src/one.ts', [])\nedit('src/two.ts', [])\nprint('not a path')\nPY";
    await render(toolPart('shell-batch', 'bash', { ...completed, input: { command: batch } }));
    expect(row()?.textContent).toBe('Patch(../feature/src/one.ts, ../feature/src/two.ts)');
    expect(container.textContent).toContain('Edit ../feature/src/one.ts');
    expect(container.textContent).toContain('Edit ../feature/src/two.ts');
    expect(container.textContent).not.toContain('not a path');
    const source = "cd ../feature && cat > src/style.css <<'EOF'\n.main { color: green; }\nEOF";
    const inputWrite = toolPart('shell-source', 'bash', { ...completed, input: { command: source } });
    await render(inputWrite);
    expect(row()?.textContent).toBe('Write(../feature/src/style.css)');
    expect(container.textContent).toContain('Command preview');
    expect(container.textContent).toContain('+.main { color: green; }');
    expect(container.textContent).not.toContain('1+.main');
    expect(container.querySelector('[aria-label="Open file"]')).toBeNull();
    await render(inputWrite, true);
    expect(container.textContent).toContain('cat > src/style.css');
    expect(container.textContent).toContain('OK');
    const pattern = String.raw`r"<<<<<<< HEAD\n(.*?)=======\n(.*?)>>>>>>> main\n"`;
    const inspect = [
      'git show :1:README.md > /tmp/check/doc-base.md',
      "python3 -I - <<'PY'",
      'import re',
      'text=open("/repo/README.md").read()',
      `for m in re.finditer(${pattern}, text, re.S):`,
      "    print('---OURS---'); print(m.group(1)[:50]); print('---THEIRS---'); print(m.group(2)[:50])",
      'PY',
    ].join('\n');
    const resolve = [
      "python3 -I - <<'PY'",
      'import re',
      'path="/repo/README.md"',
      'text=open(path).read()',
      `blocks=list(re.finditer(${pattern}, text, re.S)); assert len(blocks)==1`,
      "left=blocks[0].group(1).rstrip('\\n')+'\\n\\n'",
      'text=text[:blocks[0].start()]+left+blocks[0].group(2)+text[blocks[0].end():]',
      "assert '<<<<<<<' not in text",
      "open(path,'w').write(text)",
      "print('ok')",
      'PY',
      'git add README.md',
    ].join('\n');
    const observed = '---OURS---\nfirst\n\n---THEIRS---\nsecond\nShell cwd was reset to /workspace';
    const inspection = { ...toolPart('inspect', 'bash', { ...completed, input: { command: inspect }, output: observed }), messageID: 'msg_read' };
    const resolution = toolPart('resolve', 'bash', { ...completed, time: { start: 3, end: 4 }, input: { command: resolve }, output: 'ok\n0' });
    const store = getSyncChildStores().ensureChild('/workspace', { bootstrap: false });
    const message = { sessionID: 'ses_concise', role: 'assistant' as const, parentID: 'usr_1', agent: 'build', modelID: 'test', providerID: 'test' };
    const showInspection = async (part: ToolPartData, parentID = 'usr_1', current = resolution) => {
      await act(async () => {
        store.setState({
          message: { ses_concise: [
            { ...message, id: 'msg_read', parentID, time: { created: 1 } },
            { ...message, id: 'msg_concise', time: { created: 3 } },
          ] },
          part: { msg_read: [part], msg_concise: [current] },
        });
      });
    };
    await render(resolution);
    expect(container.textContent).not.toContain('Command preview');
    await showInspection(inspection);
    expect(container.textContent).toContain('Command preview');
    expect(container.textContent).toContain('-<<<<<<< HEAD');
    expect(container.textContent).toContain('-=======');
    expect(container.textContent).toContain('->>>>>>> main');
    expect(container.textContent).toContain('first');
    expect(container.textContent).toContain('second');
    expect(container.textContent).not.toContain('Shell cwd');
    const beforeRawOutput = container.textContent;
    await showInspection({ ...inspection, state: { ...completed, input: { command: inspect },
      output: '---OURS---\nfirst\n\n---THEIRS---\nsecond\n\n' } });
    expect(container.textContent).toBe(beforeRawOutput);
    await showInspection({ ...inspection, state: { ...completed, input: { command: inspect },
      output: '---OURS---\nfirst\n\n---THEIRS---\n' + 'x'.repeat(48) + '\n\n' } });
    expect(container.textContent).toContain('x'.repeat(48));
    await showInspection(inspection);
    await render(resolution, true);
    expect(container.textContent).toContain('Command preview');
    expect(container.textContent).toContain('git add README.md');
    await render(resolution);
    await showInspection(inspection, 'other-turn');
    expect(container.textContent).not.toContain('Command preview');
    for (const previous of [
      { ...completed, input: { command: inspect.replace('README.md"', 'different.md"') }, output: observed },
      { ...completed, input: { command: inspect }, output: observed.replace('second', 'x'.repeat(50)) },
      { ...completed, input: { command: inspect }, output: observed, metadata: { nativeOutputTruncated: true } },
      { ...completed, input: { command: inspect }, output: observed + '\n' + observed },
      { ...completed, input: { command: inspect }, output: '' },
    ]) {
      await showInspection({ ...inspection, state: previous });
      expect(container.textContent).not.toContain('Command preview');
    }
    await showInspection(inspection);
    for (const command of [
      resolve.replace('group(2)', 'group(2).upper()'),
      resolve.replace('==1', '==2'),
      resolve.replace('>>>>>>> main', '>>>>>>> other'),
      resolve + '\nsed -i /second/d /repo/README.md',
      resolve + '\ngit diff --output=/repo/README.md',
    ]) {
      await render({ ...resolution, state: { ...completed, time: { start: 3, end: 4 }, input: { command }, output: 'ok' } });
      expect(container.textContent).not.toContain('Command preview');
    }
    for (const command of ["printf '%s\\n' 'hello' > greeting.txt", "echo hello > greeting.txt", "node -e \"fs.writeFileSync('greeting.txt', 'hello')\""]) {
      await render(toolPart('shell-literal', 'bash', { ...completed, input: { command } }));
      expect(row()?.textContent).toBe('Write(greeting.txt)');
      expect(container.textContent).toContain('+hello');
    }
    const slice = [
      "python3 - <<'PY'",
      'from pathlib import Path',
      "p = Path('src/helpers.ts')",
      's = p.read_text()',
      "s = s.replace('beforeOne', 'afterOne')",
      "start = s.index('const oldHelper')",
      "end = s.index('export function', start)",
      's = s[:start] + r"""const newHelper = () => true;',
      '""" + s[end:]',
      "s = s.replace('beforeTwo', 'afterTwo')",
      'p.write_text(s)',
      'PY',
    ].join('\n');
    const slicePart = toolPart('slice-edit', 'bash', {
      ...completed, input: { command: slice, workdir: '/repo' }, time: { start: 3, end: 9 },
    });
    const previousRead = { ...completed, input: { command: "cat src/helpers.ts | sed -n '1,20p'", workdir: '/repo' },
      output: 'const oldHelper = () => false;\nexport function main() {}\n' };
    await showInspection({ ...inspection, state: previousRead }, 'usr_1', slicePart);
    await render(slicePart);
    expect(row()?.textContent).toBe('Edit(/repo/src/helpers.ts)');
    expect(container.textContent).toContain('-beforeOne+afterOne');
    expect(container.textContent).toContain('-const oldHelper = () => false;+const newHelper = () => true;');
    expect(container.textContent).toContain('-beforeTwo+afterTwo');
    for (const previous of [
      { ...previousRead, input: { ...previousRead.input, workdir: '/another' } },
      { ...previousRead, input: { ...previousRead.input, command: "cat src/helpers.ts | sed 's/true/false/'" } },
      { ...previousRead, input: { ...previousRead.input, command: "cat src/helpers.ts >/dev/null; printf 'example'" } },
      { ...previousRead, input: { ...previousRead.input, command: 'tail -n 2 /tmp/tool.log; cat src/helpers.ts' },
        output: previousRead.output + 'unrelated\n' },
      { ...previousRead, output: previousRead.output.replace('false', 'beforeOne') },
      { ...previousRead, time: { start: 1, end: 4 } },
      { ...previousRead, metadata: { nativeOutputTruncated: true } },
      { ...previousRead, output: previousRead.output.repeat(2) },
    ]) {
      await showInspection({ ...inspection, state: previous }, 'usr_1', slicePart);
      expect(container.textContent).not.toContain('oldHelper');
      expect(container.textContent).not.toContain('newHelper');
      expect(container.textContent).toContain('-beforeTwo+afterTwo');
    }
    await showInspection({ ...inspection, state: previousRead }, 'other-turn', slicePart);
    expect(container.textContent).not.toContain('oldHelper');
    expect(container.textContent).toContain('-beforeOne+afterOne');
    await showInspection({ ...inspection, state: { ...previousRead,
      input: { ...previousRead.input, command: "git status --short --branch; date -Is; tail -n 1 /tmp/check.log; cat src/helpers.ts | sed -n '1,20p'; stat -c '%y' index.html; git diff --check" },
      output: '## main\n M other.ts\n2026-01-01T00:00:00+00:00\nconst oldHelper (log)\n' + previousRead.output + '2026-01-01 00:00:00.000000000 +0000\n',
    } }, 'usr_1', slicePart);
    expect(container.textContent).toContain('-const oldHelper = () => false;');
    expect(container.textContent).not.toContain('(log)');
    const readInTurn = toolPart('inspect-in-turn', 'bash', { ...previousRead, time: { start: 3, end: 9 } });
    const intervening = toolPart('rewrite', 'bash', { ...completed, input: {}, metadata: {
      files: [{ filePath: '/repo/other.ts', diff: '@@ -1 +1 @@\n-a\n+b' }],
      recordedFileChanges: { withoutDiff: ['/repo/src/helpers.ts'], unnamed: 0 },
    } });
    await act(async () => { store.setState({
      message: { ses_concise: [{ ...message, id: 'msg_concise', time: { created: 4, completed: 9 }, providerID: 'codex-native' }] },
      part: { msg_concise: [readInTurn, slicePart] },
    }); });
    expect(container.textContent).toContain('-const oldHelper');
    await act(async () => { store.setState({ part: { msg_concise: [readInTurn, intervening, slicePart] } }); });
    expect(container.textContent).not.toContain('oldHelper');
    await render(toolPart('scoped-write', 'bash', { ...completed, input: { command: "cat > message.txt <<'EOF'\nfirst\\\nsecond\nEOF", workdir: '/other/tree' } }));
    expect(row()?.textContent).toBe('Write(/other/tree/message.txt)');
    expect(container.textContent).toContain('+first\\+second');
    await render(toolPart('partial-batch', 'bash', { ...completed, input: { command: 'rm old.ts "$target"', description: 'Remove generated files' } }));
    expect(row()?.textContent).toContain('Remove generated files');
    expect(row()?.textContent).not.toContain('Files: 1');
    await render(toolPart('move-and-patch', 'bash', { ...completed, input: { command: "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: old.ts\n*** Move to: new.ts\n@@\n-before\n+after\n+\n*** End Patch\nPATCH" } }));
    expect(row()?.textContent).toBe('Patch(new.ts)');
    expect(container.textContent).toContain('-before+after+');
    const pairs = "python3 - <<'PY'\ndef edit(path, pairs):\n    s = open(path).read()\n    for old,new in pairs:\n        s = s.replace(old,new,1)\n    open(path,'w').write(s)\nedit('a.ts', [('''before''', '''after''')])\nedit('b.ts', [('old', 'new')])\nPY";
    await render(toolPart('shell-pairs', 'bash', { ...completed, input: { command: pairs } }));
    expect(row()?.textContent).toBe('Patch(a.ts, b.ts)');
    expect(container.textContent).toContain('-before+after');
    expect(container.textContent).toContain('-old+new');
    const countedPairs = pairs.replace('old,new in pairs', 'old,new,*counts in pairs').replace("'old', 'new'", "'old', 'new', 2");
    await render(toolPart('shell-counted-pairs', 'bash', { ...completed, input: { command: countedPairs } }));
    expect(container.textContent).toContain('-old+new');
    expect(row()?.textContent).not.toContain('+2');
    const pyVarMulti = [
      "python3 - <<'EOF'",
      'p = "src/one.ts"',
      's = open(p, encoding="utf-8").read()',
      "old = '''alpha'''",
      "new = '''beta'''",
      'assert old in s',
      's = s.replace(old, new, 1)',
      'open(p, "w", encoding="utf-8").write(s)',
      'p = "src/two.ts"',
      's = open(p, encoding="utf-8").read()',
      'anchor = "## End"',
      'add = "Note\\n"',
      's = s.replace(anchor, add + anchor, 1)',
      'open(p, "w", encoding="utf-8").write(s)',
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-vars', 'bash', { ...completed, input: { command: pyVarMulti } }));
    expect(row()?.textContent).toBe('Patch(src/one.ts, src/two.ts)');
    expect(container.textContent).toContain('Command preview');
    expect(container.textContent).toContain('-alpha+beta');
    expect(container.textContent).toContain('+Note ## End');
    const pyGlobalRep = [
      "python3 - <<'EOF'",
      "p = 'src/app.ts'",
      "s = open(p, encoding='utf-8').read()",
      'def rep(a, b):',
      '    global s',
      '    s = s.replace(a, b)',
      "rep('beforeVal', 'afterVal')",
      "open(p, 'w').write(s)",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-rep-helper', 'bash', { ...completed, input: { command: pyGlobalRep } }));
    expect(row()?.textContent).toBe('Edit(src/app.ts)');
    expect(container.textContent).toContain('-beforeVal+afterVal');
    const pyInlineAndPath = [
      "python3 - <<'EOF'",
      "import pathlib",
      "p = pathlib.Path('src/cfg.ts')",
      "s = p.read_text(encoding='utf-8')",
      "old = r'foo\\bar'",
      "p.write_text(s.replace(old, 'baz'), encoding='utf-8')",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-inline-replace', 'bash', { ...completed, input: { command: pyInlineAndPath } }));
    expect(row()?.textContent).toBe('Edit(src/cfg.ts)');
    expect(container.textContent).toContain('-foo\\bar+baz');
    const pyWithBlock = [
      "python3 - <<'EOF'",
      "p = 'src/with.ts'",
      "s = open(p).read()",
      "s = s.replace('oldW', 'newW')",
      "with open(p, 'w') as fh:",
      '    fh.write(s)',
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-with', 'bash', { ...completed, input: { command: pyWithBlock } }));
    expect(row()?.textContent).toBe('Edit(src/with.ts)');
    expect(container.textContent).toContain('-oldW+newW');
    const pyEdgePositives = [
      "python3 - <<'EOF'",
      "p = 'src/edge.ts'",
      "s = open(p).read()",
      "old = r'foo\\\\'",
      "note = '''a\\'''b'''",
      'log(',
      "    old='kwarg',",
      ')',
      "s = s.replace(old, 'bar')",
      "with open(p, 'w') as fh:",
      "    fh.write(s.replace('w1', 'w2'))",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-edge-positives', 'bash', { ...completed, input: { command: pyEdgePositives } }));
    expect(row()?.textContent).toBe('Edit(src/edge.ts)');
    expect(container.textContent).toContain('-foo\\\\+bar');
    expect(container.textContent).toContain('-w1+w2');
    const pyHelperGaps = [
      "python3 - <<'EOF'",
      'from pathlib import Path',
      'def edit3(path, old, new):',
      '    s = open(path, encoding="utf-8").read()',
      '    assert s.count(old) == 1',
      '    open(path, "w", encoding="utf-8").write(s.replace(old, new))',
      'def edit_cnt(p, pairs):',
      '    s = open(p).read()',
      '    for old, new, cnt in pairs:',
      '        assert s.count(old) == cnt',
      '        s = s.replace(old, new)',
      '    open(p, "w").write(s)',
      'def patch_path(name, pairs):',
      '    p = Path(name); s = p.read_text()',
      '    for old, new in pairs:',
      '        assert s.count(old) == 1',
      '        s = s.replace(old, new)',
      '    p.write_text(s)',
      'def patch_direct(name, old, new):',
      '    s = Path(name).read_text()',
      '    Path(name).write_text(s.replace(old, new))',
      "p = 'src/a.ts'",
      "edit3(p, 'old3', 'new3')",
      "edit_cnt('src/b.ts', [('oldCnt', 'newCnt', 1)])",
      "patch_path('src/c.ts', [('oldPath', 'newPath')])",
      "patch_direct('src/d.ts', 'oldDirect', 'newDirect')",
      "q = 'src/e.ts'",
      's = Path(q).read_text()',
      "Path(q).write_text(s.replace('oldTop', 'newTop'))",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-helper-gaps', 'bash', { ...completed, input: { command: pyHelperGaps } }));
    expect(row()?.textContent).toBe('Patch(src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts)');
    expect(container.textContent).toContain('-old3+new3');
    expect(container.textContent).toContain('-oldCnt+newCnt');
    expect(container.textContent).toContain('-oldPath+newPath');
    expect(container.textContent).toContain('-oldDirect+newDirect');
    expect(container.textContent).toContain('-oldTop+newTop');
    const pyTopLevelPairs = [
      "python3 - <<'EOF'",
      "p = 'src/pairs.ts'",
      "s = open(p, encoding='utf-8').read()",
      'pairs = [',
      "    ('firstOld', 'firstNew'),",
      "    ('secondOld', 'secondNew'),",
      ']',
      'for old, new in pairs:',
      '    assert s.count(old) == 1',
      '    s = s.replace(old, new)',
      "open(p, 'w', encoding='utf-8').write(s)",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-pairs-loop', 'bash', { ...completed, input: { command: pyTopLevelPairs } }));
    expect(row()?.textContent).toBe('Edit(src/pairs.ts)');
    expect(container.textContent).toContain('-firstOld+firstNew');
    expect(container.textContent).toContain('-secondOld+secondNew');
    const pyGuardedPairs = [
      "cd /opt/proj/scripts && python3 -I - <<'EOF'",
      'from pathlib import Path',
      "p = Path('metrics.py'); s = p.read_text()",
      'rep = [',
      "    ('''line_a''', '''line_b'''),",
      "    ('''line_c''', '''line_d'''),",
      ']',
      'for old, new in rep:',
      '    n = s.count(old)',
      '    if n != 1:',
      "        raise SystemExit(f'pattern count {n}: {old[:80]}')",
      '    s = s.replace(old, new)',
      "p.write_text(s); print('patched', len(rep))",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-guarded-pairs', 'bash', { ...completed, input: { command: pyGuardedPairs } }));
    expect(row()?.textContent).toBe('Edit(/opt/proj/scripts/metrics.py)');
    expect(container.textContent).toContain('-line_a+line_b');
    expect(container.textContent).toContain('-line_c+line_d');
    const pyGuardedHelper = [
      "python3 - <<'EOF'",
      'import sys',
      'def edit(path, pairs):',
      '    s = open(path).read()',
      '    for old, new in pairs:',
      '        if old not in s:',
      '            print(old)',
      '            sys.exit(1)',
      '        s = s.replace(old, new)',
      "    open(path, 'w').write(s)",
      "edit('src/guarded.ts', [('guardBefore', 'guardAfter')])",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-guarded-helper', 'bash', { ...completed, input: { command: pyGuardedHelper } }));
    expect(row()?.textContent).toBe('Edit(src/guarded.ts)');
    expect(container.textContent).toContain('-guardBefore+guardAfter');
    const pyGuardedGlobalRep = [
      "python3 - <<'EOF'",
      "p = 'src/rep-guard.ts'",
      's = open(p).read()',
      'def rep(a, b):',
      '    global s',
      "    if a not in s: raise ValueError(f'missing: {a}')",
      '    s = s.replace(a, b)',
      "rep('oldRep', 'newRep')",
      "open(p, 'w').write(s)",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-guarded-global', 'bash', { ...completed, input: { command: pyGuardedGlobalRep } }));
    expect(row()?.textContent).toBe('Edit(src/rep-guard.ts)');
    expect(container.textContent).toContain('-oldRep+newRep');
    const pyReadWithThenWrite = [
      "python3 - <<'EOF'",
      "with open('src/with-rw.ts', encoding='utf-8') as f:",
      '    s = f.read()',
      "with open('src/with-rw.ts', 'w', encoding='utf-8') as f:",
      '    f.write(s.upper())',
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-with-rw', 'bash', { ...completed, input: { command: pyReadWithThenWrite } }));
    expect(row()?.textContent).toBe('Edit(src/with-rw.ts)');
    const pyReadPlusThenWrite = [
      "python3 - <<'EOF'",
      "with open('src/rplus.ts', 'r+') as f:",
      '    s = f.read()',
      "open('src/rplus.ts', 'w').write(s.upper())",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-rplus', 'bash', { ...completed, input: { command: pyReadPlusThenWrite } }));
    expect(row()?.textContent).toBe('Edit(src/rplus.ts)');
    const pyReadThenOverwriteLiteral = [
      "python3 - <<'EOF'",
      "s = open('src/overwrite.ts').read()",
      "open('src/overwrite.ts', 'w').write('fresh literal')",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-py-read-overwrite', 'bash', { ...completed, input: { command: pyReadThenOverwriteLiteral } }));
    expect(row()?.textContent).toBe('Write(src/overwrite.ts)');
    expect(container.textContent).toContain('+fresh literal');
    const pyMergeSameFile = [
      "python3 - <<'EOF'",
      'def edit(path, pairs):',
      '    s = open(path).read()',
      '    for old, new in pairs:',
      '        s = s.replace(old, new)',
      '    open(path, "w").write(s)',
      "edit('src/svc.ts', [('keepBefore', 'keepAfter')])",
      "s = open('src/svc.ts').read()",
      'head, tail = s.split("marker", 1)',
      "open('src/svc.ts', 'w').write(head + tail)",
      'EOF',
    ].join('\n');
    await render(toolPart('shell-merge-same-file', 'bash', { ...completed, input: { command: pyMergeSameFile } }));
    expect(row()?.textContent).toBe('Edit(src/svc.ts)');
    expect(container.textContent).toContain('-keepBefore+keepAfter');
    await render(toolPart('shell-sed-multi-same', 'bash', {
      ...completed,
      input: { command: "sed -i 's/one/two/' a.ts && sed -i 's/three/four/' a.ts" },
    }));
    expect(container.textContent).toContain('-one+two');
    expect(container.textContent).toContain('-three+four');
    await render(toolPart('shell-sed-advanced', 'bash', {
      ...completed,
      input: {
        command: [
          `sed -i '3s/"0\\.40\\.0"/"0.41.0"/' package.json`,
          `sed -i 's/^| \`a\\/b\` |$/| \`a\\/c\` |/' docs.md`,
          `sed -i 's|^location ^~ /\${id}/ {$|location ^~ /\${next}/ {|; s|^  rewrite ^ /a last;$|  rewrite ^ /b last;|' nginx.conf`,
          `sed -i '3s/  foo,/  foo,\\n  bar,/' app.ts`,
        ].join(' && '),
      },
    }));
    expect(container.textContent).toContain('-"0.40.0"+"0.41.0"');
    expect(container.textContent).toContain('-| `a/b` |+| `a/c` |');
    expect(container.textContent).toContain('-location ^~ /${id}/ {+location ^~ /${next}/ {');
    expect(container.textContent).toContain('-  rewrite ^ /a last;+  rewrite ^ /b last;');
    expect(container.textContent).toContain('+  bar,');
    await render(toolPart('shell-edit-then-delete', 'bash', {
      ...completed,
      input: { command: "sed -i 's/a/b/' gone.ts && rm gone.ts" },
    }));
    expect(row()?.textContent).toBe('Delete(gone.ts)');
    expect(container.textContent).not.toContain('Command preview');
    for (const command of ["sed -i 's/before/after/g' a.ts", "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: a.ts\n@@\n-before\n+after\n*** End Patch\nPATCH"]) {
      await render(toolPart('shell-change', 'bash', { ...completed, input: { command } }));
      expect(container.textContent).toContain('-before+after');
      expect(container.textContent).not.toContain('1-before');
    }
    for (const command of [
      "cat > dynamic <<EOF\n$var\nEOF", "cat > truncated <<'EOF'\nnot finished",
      'echo "$value" > dynamic', "printf '%s' \"$value\" > dynamic",
      "cat <<'EOF' 2>errors.txt\nbody\nEOF", "cat <<'EOF' > a.txt >/dev/null\nbody\nEOF",
      "cat <<'EOF' | sort > sorted.txt\nbody\nEOF",
      "python - <<PY\nopen('target','w').write('$VALUE')\nPY",
      "python3 - <<'PY'\nimport re\np='a.ts'\ns=open(p).read()\ns=re.sub('x','y',s)\ns=s.replace('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\nx='v'\ns=s.replace('a', f'{x}')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\nif True:\n    s=s.replace('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ns=s.replace('a','b')\ns+='\\nextra'\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\nold='a'\nold+='b'\ns=s.replace(old,'c')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\nif cond: s=s.replace('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ns=s.replace('a','b')\nif cond: open(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\nold='a'\nif cond:\n    old='b'\ns=s.replace(old,'c')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ndef rep(a,b):\n    global s\n    s=s.replace(a,b)\nfor _ in xs: rep('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ndef rep(a,b):\n    global s\n    s=s.replace(a,b+'_x')\nrep('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ndef rep(a,b):\n    global s\n    if a not in s: return\n    s=s.replace(a,b)\nrep('a','b')\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ndef tweak():\n    global s\n    s+='x'\ns=s.replace('a','b')\ntweak()\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ns=s.replace('a','b')\nwith open(p,'w') as fh:\n    if flag:\n        fh.write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ns=s.replace('a','b')\nwith open(p,'w') as fh:\n    fh.write(s)\n    fh.writelines(extra)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\ns=s.replace('a','b',0)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\ndef edit(path, old, new):\n    s = open(path).read()\n    if old not in s:\n        return\n    open(path, 'w').write(s.replace(old, new))\nedit('a.ts', 'x', 'y')\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\npairs.append(('c','d'))\nfor old, new in pairs:\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if flag:\n        s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if s.count(old) != 1:\n        raise SystemExit(0)\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\nimport sys\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if old not in s:\n        sys.exit()\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if old not in s:\n        raise SystemExit(1 if flag else 0)\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if old not in s:\n        raise SystemExit(1)\n    else:\n        s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if (s := s.replace(old, new)) == '':\n        raise SystemExit(1)\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if f\"{(s := s.replace(old, 'other'))}\" == '':\n        raise SystemExit(1)\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\np='a.ts'\ns=open(p).read()\npairs=[('a','b')]\nfor old, new in pairs:\n    if old not in s:\n        if strict:\n            raise SystemExit(1)\n    s=s.replace(old,new)\nopen(p,'w').write(s)\nPY",
      "python3 - <<'PY'\ndef edit(path, pairs):\n    s = open(path).read()\n    try:\n        for old, new in pairs:\n            if old not in s: raise SystemExit(1)\n            s = s.replace(old, new)\n    except SystemExit:\n        pass\n    open(path, 'w').write(s)\nedit('a.ts', [('x', 'y')])\nPY",
      "python3 - <<'PY'\ns=open('other.ts').read()\ns=s.replace('a','b')\nopen('target.ts','w').write(s)\nPY",
      "apply_patch <<PATCH\n*** Begin Patch\n*** Add File: demo.ts\n+$VALUE\n*** End Patch\nPATCH",
      "sed -i 's/^start.*/end/' dynamic", "sed -Ei 's/a+b/c/g' file", "sed -i -e s/a/b/ -e s/c/d/ file",
      'sed -i "s/old/$VAR/" file', "sed -i 's/old/x&y/' file", "sed -i 's/\\(a\\)/\\1/' file", "sed -i 's/a\\|b/c/' file",
      'sed -i \'s/old/new/\' a.ts && echo "$BODY" > a.ts',
      "sed -i 's/old/new/' a.ts && cat > a.ts <<EOF\n$BODY\nEOF",
      "echo 'initial' > a.ts && node gen.mjs > a.ts",
      "python3 - <<'PY'\nopen('a.ts', 'w').write('initial')\nopen('a.ts', 'w').write(build_new())\nPY",
      'sed -i "s/old/\x60hostname\x60/" file', "python -c \"open('target', 'w').write(getData())\"",
      "python - <<'PY'\nopen('a', 'w').write('" + '\\n'.repeat(2100) + "')\nPY",
    ]) {
      await render(toolPart('shell-dynamic', 'bash', { ...completed, input: { command } }));
      expect(container.textContent).not.toContain('Command preview');
    }
    await render(toolPart('shell-truncated', 'bash', { ...completed, input: { command: source }, metadata: { nativeInputTruncated: true } }));
    expect(container.textContent).not.toContain('.main');
    await render(toolPart('shell-running', 'bash', { status: 'running', time: { start: 1 }, input: { command: source } }));
    expect(container.textContent).not.toContain('.main');
    await render(toolPart('shell-failed', 'bash', { status: 'error', time: completed.time, error: 'Denied', input: { command: source } }));
    expect(row()?.textContent).toContain('Denied');
    expect(container.textContent).not.toContain('.main');
    await render(toolPart('shell-error', 'bash', {
      status: 'error', time: completed.time, input: { command: 'rm old.ts' }, error: 'Permission denied',
    }));
    expect(row()?.textContent).toBe('Delete(old.ts)Permission denied');

    await render(edit);
    expect(row()?.textContent).toContain('Edit(hello.txt)');
    expect(row()?.textContent).toContain('+1-1');
    // What the edit did shows under it, line by line.
    expect(container.textContent).toContain('1-hello');
    expect(container.textContent).toContain('1+hello there');

    await render(nativeEdit);
    expect(container.textContent).toContain('Replacement preview without file line numbers.');
    expect(container.textContent).toContain('-hello');
    expect(container.textContent).toContain('+hello there');
    expect(container.textContent).not.toContain('1-hello');
    expect(container.textContent).not.toContain('1+hello there');
    expect(row()?.textContent).not.toContain('+1-1');

    await render(replacementEdit);
    expect(row()?.textContent).toBe(`Edit(${replacementPath})`);
    expect([...container.querySelectorAll(`[title="${replacementPath}"]`)].some((element) => element.textContent === replacementPath)).toBe(true);
    expect(container.textContent?.split('unchanged before')).toHaveLength(2);
    expect(container.querySelectorAll('[style*="--tools-edit-removed-bg"]')).toHaveLength(1);
    expect(container.querySelectorAll('[style*="--tools-edit-added-bg"]')).toHaveLength(1);
    await render(replacementEdit, true);
    expect(container.textContent?.split('unchanged before')).toHaveLength(2);
    expect(container.querySelectorAll('[style*="--tools-edit-removed-bg"]')).toHaveLength(1);
    expect(container.querySelectorAll('[style*="--tools-edit-added-bg"]')).toHaveLength(1);

    const completeWrite = toolPart('prt_write_complete', 'write', {
      status: 'completed', input: { filePath: '/workspace/src/created.ts', content: 'export const a = 1;\nexport const b = 2;' },
      output: 'Created file.', metadata: { nativeBackend: 'antigravity' }, time: { start: 1, end: 2 },
    });
    await render(completeWrite);
    expect(row()?.textContent).toBe('Write(/workspace/src/created.ts)+2');
    expect(container.textContent).toContain('1+export const a = 1;');
    expect(container.textContent).toContain('2+export const b = 2;');

    const pathOnlyWrite = toolPart('prt_write_path_only', 'write', {
      status: 'completed', input: { Path: '/workspace/src/pending.ts', filePath: '/workspace/src/pending.ts' },
      output: 'Created file.', metadata: { nativeBackend: 'antigravity' }, time: { start: 1, end: 2 },
    });
    await render(pathOnlyWrite);
    expect(row()?.textContent).toBe('Write(/workspace/src/pending.ts)');
    expect(container.querySelectorAll('[style*="--tools-edit-added-bg"]')).toHaveLength(0);
    await render(pathOnlyWrite, true);
    expect(container.textContent).not.toContain('+Path:');
    expect(container.textContent).not.toContain('File path:');
    expect(container.textContent).toContain('Created file.');

    const truncatedWrite = toolPart('prt_write_truncated', 'write', {
      status: 'completed', input: { filePath: '/workspace/src/partial.ts', content: 'partial line' },
      output: 'Created file.', metadata: { nativeBackend: 'antigravity', nativeInputTruncated: true }, time: { start: 1, end: 2 },
    });
    await render(truncatedWrite);
    expect(row()?.textContent).toBe('Write(/workspace/src/partial.ts)');
    expect(container.textContent).not.toContain('partial line');
    await render(truncatedWrite, true);
    expect(container.textContent).not.toContain('partial line');
    expect(container.textContent).toContain('Created file.');

    const failedWrite = toolPart('prt_write_failed', 'write', {
      status: 'error', input: { filePath: '/workspace/src/exists.ts', content: 'export const blocked = true;' },
      error: 'exists.ts already exists.', metadata: { nativeBackend: 'antigravity' }, time: { start: 1, end: 2 },
    });
    await render(failedWrite);
    expect(row()?.textContent).toBe('Write(/workspace/src/exists.ts)exists.ts already exists.');
    expect(row()?.textContent).not.toContain('+1');
    await render(failedWrite, true);
    expect(container.textContent).toContain('exists.ts already exists.');
    expect(container.textContent).not.toContain('--- /dev/null');

    const nativePatchPath = '/workspace/packages/ui/src/native.ts';
    const nativePatchFiles = [
      { filePath: nativePatchPath, type: 'update', diff: '--- a/native.ts\n+++ b/native.ts\n@@ -1 +1 @@\n-before\n+after\n', additions: 1, deletions: 1 },
      { filePath: '/workspace/packages/ui/src/deleted.ts', type: 'delete', diff: '', additions: 0, deletions: 1 },
    ];
    const nativePatchState: Extract<ToolPartData['state'], { status: 'completed' }> = {
      status: 'completed', input: { files: [nativePatchPath] }, output: '',
      metadata: { files: nativePatchFiles.slice(0, 1) }, time: { start: 1, end: 2 },
    };
    await render(toolPart('prt_native_patch', 'apply_patch', nativePatchState));
    expect(row()?.textContent).toBe(`Patch(${nativePatchPath})+1-1`);
    await render(toolPart('prt_native_patch_running', 'apply_patch', {
      status: 'running', input: { files: [nativePatchPath] }, time: { start: 1 },
    }));
    expect(row()?.textContent).toBe(`Patch(${nativePatchPath})`);
    await render(toolPart('prt_native_patch_failed', 'apply_patch', {
      status: 'error', input: { files: [nativePatchPath] }, error: 'Patch rejected.', time: { start: 1, end: 2 },
    }));
    expect(row()?.textContent).toBe(`Patch(${nativePatchPath})Patch rejected.`);
    await render(toolPart('prt_native_patch_deleted', 'apply_patch', {
      ...nativePatchState, metadata: { files: nativePatchFiles.slice(1) },
    }));
    expect(row()?.textContent).toContain('Patch(/workspace/packages/ui/src/deleted.ts)');
    await render(toolPart('prt_native_patch_many', 'apply_patch', {
      ...nativePatchState, metadata: { files: nativePatchFiles },
    }));
    expect(row()?.textContent).toContain(`Patch(${nativePatchPath}, /workspace/packages/ui/src/deleted.ts)`);

    // Standard headers also keep native paths when records repeat a file or
    // include a malformed sibling, rather than switching to an empty chip row.
    await act(async () => { useUIStore.setState({ chatTranscriptStyle: 'openchamber' }); });
    await render(commandWithDiff);
    expect(container.textContent).toContain('Edit File');
    expect(container.textContent).toContain('/p/src/a.cs');
    expect(container.textContent).not.toContain('Shell');
    await render(inputWrite);
    expect(container.textContent).toContain('Write File');
    expect(container.textContent).toContain('../feature/src/style.css');
    await render(bash);
    expect(container.textContent).toContain('Shell');
    for (const files of [nativePatchFiles, [nativePatchFiles[0], nativePatchFiles[0]], [nativePatchFiles[0], null],
      [{ ...nativePatchFiles[0], file: '' }, nativePatchFiles[1]]]) {
      await render(toolPart('prt_native_standard', 'apply_patch', {
        ...nativePatchState, metadata: { files },
      }));
      expect(container.querySelector('[role="button"]')?.textContent).toContain(nativePatchPath);
    }
    await act(async () => { useUIStore.setState({ chatTranscriptStyle: 'claude-code' }); });

    await render(failed);
    expect(row()?.textContent).toBe('Bash(ls /missing)ls: /missing: No such file or directory');

    // A command shows what it changed, the file named even when it is the only one.
    await render(commandWithDiff);
    expect(row()?.textContent).toBe('Edit(/p/src/a.cs)+1-1');
    expect(container.querySelector('[aria-label="Open file"]')).not.toBeNull();
    expect(container.textContent?.split('/p/src/a.cs')).toHaveLength(2);
    expect(container.textContent).toContain('1-old line');
    expect(container.textContent).toContain('1+new line');
    expect(container.textContent).not.toContain('Command preview');
    await render(commandWithDiff, true);
    expect(container.textContent).toContain('python3 edit.py');
    expect(container.textContent).toContain('done');

    await act(async () => { useUIStore.setState({ transcriptFoldFileEdits: true }); });
    await render(commandWithDiff);
    expect(row()?.textContent).toBe('Edit(/p/src/a.cs)+1-1');
    expect(container.textContent).not.toContain('1+new line');
    await render(inputWrite);
    expect(row()?.textContent).toBe('Write(../feature/src/style.css)');
    expect(container.textContent).not.toContain('.main { color: green; }');
    await render(inputWrite, true);
    expect(container.textContent).toContain('cat > src/style.css');
    await act(async () => { useUIStore.setState({ transcriptFoldFileEdits: false }); });

    const recordedFiles = [
      { filePath: 'new.ts', type: 'add', diff: '--- /dev/null\n+++ new.ts\n@@ -0,0 +1 @@\n+new\n', additions: 1, deletions: 0 },
      { filePath: 'old.ts', type: 'delete', diff: '--- old.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n', additions: 0, deletions: 1 },
    ];
    for (const files of [recordedFiles, recordedFiles.slice(0, 1), recordedFiles.slice(1)]) {
      await render(toolPart('recorded', 'bash', {
        ...completed, input: { command: 'touch unrelated.ts' },
        metadata: { files, recordedFileChanges: { withoutDiff: [], unnamed: 0 } },
      }));
      expect(container.textContent).not.toContain('unrelated.ts');
      if (files.length === 2) {
        expect(row()?.textContent).toBe('Patch(new.ts, old.ts)+1-1');
        expect(container.textContent).toContain('Delete old.ts');
      } else if (files.includes(recordedFiles[0])) {
        expect(row()?.textContent).toBe('Write(new.ts)+1');
      } else {
        expect(row()?.textContent).toBe('Delete(old.ts)-1');
        expect(container.querySelector('[aria-label="Open file"]')).toBeNull();
      }
    }
    await render(toolPart('empty-files', 'bash', {
      ...completed, input: { command: 'python3 generate.py' },
      metadata: {
        files: recordedFiles.map((file) => ({ ...file, additions: 0, deletions: 0, diff: file.diff.split('@@')[0] + '@@ -0,0 +0,0 @@\n' })),
        recordedFileChanges: { withoutDiff: [], unnamed: 0 },
      },
    }));
    expect(container.textContent).toContain('Create new.ts');
    expect(container.textContent).toContain('Delete old.ts');

    // Files a git merge brought in are not the command's own edits.
    await render(toolPart('ff-merge', 'bash', {
      ...completed, input: { command: 'git worktree prune; git fetch -q origin main && git merge --ff-only origin/main' },
      metadata: { files: recordedFiles, recordedFileChanges: { withoutDiff: [], unnamed: 0 } },
    }));
    expect(container.textContent).not.toContain('new.ts');
    expect(container.textContent).not.toContain('old.ts');
    expect(row()?.textContent).not.toContain('Patch');

    // A check says what it counted; a failed one shows its first failures too.
    await render(toolPart('check', 'bash', {
      ...completed, input: { command: 'node ./node_modules/vitest/vitest.mjs run' },
      output: ' FAIL  src/app.test.ts > rejects a bad payload\n Tests  2 failed | 27 passed (29)\n',
    }));
    expect(row()?.textContent).toBe('Tests(vitest)27 passed·2 failed');
    expect(container.textContent).toContain('FAIL  src/app.test.ts > rejects a bad payload');
    // After a reload the output stays on the server; the exit code still tells a failed check from a passed one.
    for (const [exit, outcome] of [[1, 'Failed'], [0, 'Passed']] as const) {
      await render(toolPart(`check-${exit}`, 'bash', {
        status: 'completed', time: { start: 1, end: 2 }, input: { command: 'npm test' }, output: '',
        metadata: { exit, openchamberContentShell: { chars: 900 } },
      }));
      expect(row()?.textContent).toBe(`Tests(npm test)${outcome}`);
    }
    // A pipe's exit code belongs to its last command, so it says nothing about the check.
    await render(toolPart('check-piped', 'bash', {
      status: 'completed', time: { start: 1, end: 2 }, input: { command: 'bun run lint | grep error' }, output: '',
      metadata: { exit: 1, openchamberContentShell: { chars: 0 } },
    }));
    expect(row()?.textContent).toBe('Lint(lint)');
    // Claude Code saw the tests fail behind the pipe, so the check failed whatever the exit code says.
    await render(toolPart('check-hidden-failure', 'bash', {
      status: 'completed', time: { start: 1, end: 2 }, input: { command: 'bun test 2>&1 | grep -E "pass|fail"' }, output: '',
      metadata: { hiddenRunFailure: 'tests', openchamberContentShell: { chars: 20 } },
    }));
    expect(row()?.textContent).toBe('Tests(bun test)Failed');

    // A file without a diff shows by name, and the row gives no partial total.
    await render(commandNamesOnly);
    expect(row()?.textContent).toBe('Patch(/p/src/Big.cs)');
    expect(container.textContent).toContain('Changed without a diff to show: binary, mode only or too large');
    expect(container.textContent?.split('/p/src/Big.cs')).toHaveLength(2);

    await render(commandManyNames);
    expect(container.textContent).toContain('/p/gen/5.txt');
    expect(container.textContent).not.toContain('/p/gen/6.txt');
    expect(container.textContent).toContain('+1 more file');

    await render(checklist);
    expect(row()?.textContent).toBe('Update checklist(Completed: 1 / 3)');
    expect(container.textContent).not.toContain('Read the current implementation');
    await render(checklist, true);
    expect(container.querySelectorAll('[data-checklist-item-id]')).toHaveLength(3);
    expect(container.textContent).toContain('Read the current implementation');
    expect(container.textContent).toContain('Running');
    expect(container.textContent).toContain('Pending');
    expect(container.textContent).not.toContain('internal-receipt');
    expect(container.textContent).not.toContain('openchamber_checklist_update_checklist');

    await act(async () => { await useI18nStore.getState().setLocale('zh-CN'); });
    expect(row()?.textContent).toBe('更新任务清单(已完成：1 / 3)');
    expect(container.textContent).toContain('进行中');
    expect(container.querySelectorAll('[data-checklist-item-id]')).toHaveLength(3);
    await act(async () => { await useI18nStore.getState().setLocale('en'); });

    await render({ ...checklist, state: { ...checklistState, input: { todos: [] } } }, true);
    expect(container.textContent).toContain('Checklist cleared.');
    expect(container.textContent).toContain('Completed: 0 / 0');
    await render({ ...checklist, state: { ...checklistState, input: { todos: [{ content: 'Partial task' }] } } }, true);
    expect(container.textContent).toContain('Partial task');
    expect(container.textContent).not.toContain('Completed: 0 / 0');
    expect(container.querySelector('[data-checklist-item-id]')).toBeNull();

    for (const input of [checklistState.input, { todos: [] }]) {
      await render({ ...checklist, state: { ...checklistState, input, metadata: { nativeInputTruncated: true } } }, true);
      expect(container.querySelector('[data-checklist-item-id]')).toBeNull();
      expect(container.textContent).not.toContain('Completed:');
      expect(container.textContent).not.toContain('Checklist cleared.');
    }

    await render(toolPart('prt_checklist_error', checklist.tool, {
      status: 'error', input: checklistState.input, error: 'Checklist update was rejected.',
      time: { start: 1, end: 2 },
    }), true);
    expect(container.textContent).toContain('Checklist update was rejected.');
    expect(container.textContent).not.toContain('Completed: 1 / 3');
    expect(container.querySelector('[data-checklist-item-id]')).toBeNull();

    // Turning the setting off brings back the standard row.
    await act(async () => { useUIStore.setState({ chatTranscriptStyle: 'openchamber' }); });
    await render(checklist, true);
    expect(container.textContent).toContain('Update checklist');
    expect(container.textContent).toContain('Completed: 1 / 3');
    expect(container.querySelectorAll('[data-checklist-item-id]')).toHaveLength(3);
    expect(container.textContent).not.toContain('internal-receipt');
    await render(bash);
    expect(container.textContent).toContain('Shell');
    expect(container.textContent).not.toContain('Bash(ls -la)');

    const activities = ['name-only', 'guide'].map((name, partIndex) => ({
      id: name, turnId: 'turn', messageId: 'msg_concise', kind: 'tool' as const, partIndex,
      part: toolPart(name, 'skill', {
        status: 'completed', input: { name }, output: '', time: { start: 1, end: 2 },
        metadata: name === 'guide' ? { dir: '/workspace/.claude/skills/guide' } : {},
      }),
    }));
    await act(async () => {
      useSkillsStore.setState({ skills: [{ id: 'guide', name: 'guide', path: '/other/guide/SKILL.md', source: 'opencode', scope: 'user' }] });
      root.render(
        <SyncProvider sdk={sdk} directory="/workspace">
          <I18nProvider>
            <StaticToolRow toolName="skill" activities={activities} animateTailText={false} />
          </I18nProvider>
        </SyncProvider>,
      );
    });
    for (const chatTranscriptStyle of ['openchamber', 'claude-code'] as const) {
      await act(async () => useUIStore.setState({ chatTranscriptStyle }));
      expect(container.textContent).toContain('name-only');
      expect(container.querySelector('button[title="/workspace/.claude/skills/guide/SKILL.md"]')?.textContent).toBe('guide');
    }
  } finally {
    await act(async () => { root.unmount(); });
    useSkillsStore.setState({ skills: originalSkills });
    await useI18nStore.getState().setLocale('en');
    useUIStore.setState({ chatTranscriptStyle: useUIStore.getInitialState().chatTranscriptStyle, transcriptFoldFileEdits: false });
    await happyWindow.happyDOM.abort();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
