import { act } from 'react';
import { expect, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import type { ToolPart as ToolPartData } from '@/lib/opencode/model';
import { SyncProvider } from '@/sync/sync-context';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { useUIStore } from '@/stores/useUIStore';

plugin({
    name: 'tool-visualizations-worker-url',
    setup(build) {
        build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
            contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`,
            loader: 'js',
        }));
    },
});

const { default: ToolPart } = await import('./ToolPart');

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

const part = (id: string, tool: string, state: ToolPartData['state']): ToolPartData => ({
    id,
    sessionID: 'ses_vis',
    messageID: 'msg_vis',
    type: 'tool',
    callID: `call_${id}`,
    tool,
    state,
});

const done = { status: 'completed', time: { start: 1, end: 2 } } as const;

test('renders structured task, checklist, coordination, file context, shell insight and native media views', async () => {
    const happyWindow = new Window({ url: 'http://localhost' });
    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const requestFrame = (callback: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.set(id, callback);
        return id;
    };
    const cancelFrame = (id: number) => {
        rafCallbacks.delete(id);
    };
    const flushFrames = () => {
        for (let pass = 0; pass < 4 && rafCallbacks.size > 0; pass++) {
            const batch = [...rafCallbacks.values()];
            rafCallbacks.clear();
            for (const callback of batch) callback(16 * (pass + 1));
        }
    };
    Object.defineProperty(happyWindow, 'requestAnimationFrame', { configurable: true, writable: true, value: requestFrame });
    Object.defineProperty(happyWindow, 'cancelAnimationFrame', { configurable: true, writable: true, value: cancelFrame });
    const globals = {
        window: happyWindow,
        Window: happyWindow.Window,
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
        HTMLAnchorElement: happyWindow.HTMLAnchorElement,
        requestAnimationFrame: requestFrame,
        cancelAnimationFrame: cancelFrame,
        getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
        ResizeObserver: happyWindow.ResizeObserver,
        MutationObserver: happyWindow.MutationObserver,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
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

    const render = async (toolPart: ToolPartData, isExpanded = false, directory = '/opt/openchamber') => {
        await act(async () => {
            root.render(
                <SyncProvider sdk={sdk} directory={directory}>
                    <I18nProvider>
                        <ThemeSystemContext.Provider value={themeContext}>
                            <ToolPart part={toolPart} isExpanded={isExpanded} onToggle={() => {}} isMobile={false} />
                        </ThemeSystemContext.Provider>
                    </I18nProvider>
                </SyncProvider>,
            );
        });
        await act(async () => { flushFrames(); });
    };
    const row = () => container.querySelector<HTMLElement>('[role="button"][aria-expanded]');

    try {
        useUIStore.setState({ chatTranscriptStyle: 'claude-code' });

        // 1. AGY update_steps: JSON-encoded steps with skipped + failed + inline active preview
        const updateSteps = part('steps', 'update_steps', {
            ...done,
            input: {
                steps: JSON.stringify([
                    { title: 'Audit logs', status: 'done' },
                    { title: 'Build views', status: 'in_progress' },
                    { title: 'Broken check', status: 'failed' },
                    { title: 'Optional step', status: 'skipped' },
                ]),
            },
            output: 'Updated',
            metadata: {},
        });
        await render(updateSteps);
        expect(row()?.textContent).toBe('Update checklist(Completed: 1 / 4)');
        expect(container.querySelector('[data-concise-checklist-preview]')?.textContent).toContain('Build views');
        expect(container.querySelector('[data-concise-checklist-preview]')?.textContent).toContain('Broken check');
        await render(updateSteps, true);
        expect(container.querySelectorAll('[data-checklist-item-id]')).toHaveLength(4);
        expect(container.textContent).toContain('Failed');
        expect(container.textContent).toContain('Skipped');

        // 2. Claude TaskCreate, TaskUpdate (status transition) and TaskStop (command metadata + JSON fallback)
        const taskCreate = part('tc', 'TaskCreate', {
            ...done,
            input: { subject: 'Ship phase 1', description: 'Wire checklist and coordination cards', activeForm: 'Shipping phase 1' },
            output: 'Task #12 created',
            metadata: { taskCreate: { taskId: '12', subject: 'Ship phase 1' } },
        });
        await render(taskCreate);
        expect(row()?.textContent).toBe('TaskCreate(#12 · Ship phase 1)');
        expect(container.textContent).toContain('Wire checklist and coordination cards');
        await render(taskCreate, true);
        expect(container.textContent).toContain('Shipping phase 1');

        const taskUpdate = part('tu', 'TaskUpdate', {
            ...done,
            input: { taskId: '12', status: 'completed', subject: 'Ship phase 1' },
            output: 'Updated',
            metadata: { taskUpdate: { taskId: '12', statusChange: { from: 'in_progress', to: 'completed' }, updatedFields: ['status'] } },
        });
        await render(taskUpdate);
        expect(row()?.textContent).toBe('TaskUpdate(12 · Running → Completed · Ship phase 1)');

        const taskStop = part('ts', 'TaskStop', {
            ...done,
            input: { task_id: 'bg-9' },
            output: JSON.stringify({ task_id: 'bg-9', task_type: 'local_bash', command: 'bun run dev' }),
            metadata: {},
        });
        await render(taskStop);
        expect(row()?.textContent).toContain('bg-9');
        expect(row()?.textContent).toContain('bun run dev');
        await render(taskStop, true);
        expect(container.textContent).toContain('local_bash');

        // 3. Coordination tools: Monitor, schedule, SendMessage (Markdown), PushNotification
        const monitor = part('mon', 'Monitor', {
            ...done,
            input: { description: 'Watch CI run 998', command: 'gh run watch 998', timeout_ms: 120000 },
            output: 'All jobs passed',
            metadata: {},
        });
        await render(monitor);
        expect(row()?.textContent).toContain('Watch CI run 998');
        expect(row()?.textContent).toContain('2m');

        const sched = part('sch', 'schedule', {
            ...done,
            input: { DurationSeconds: 90, Prompt: 'Check deployment health', TimerCondition: 'any' },
            output: 'Scheduled',
            metadata: {},
        });
        await render(sched);
        expect(row()?.textContent).toContain('in 1m 30s');
        expect(row()?.textContent).toContain('Check deployment health');

        const msg = part('msg', 'SendMessage', {
            ...done,
            input: { to: 'reviewer', summary: 'Diff ready', message: '## Summary\n\nAll **checks** passed.' },
            output: 'Sent',
            metadata: {},
        });
        await render(msg);
        expect(row()?.textContent).toContain('reviewer');
        expect(row()?.textContent).toContain('Diff ready');
        await render(msg, true);
        expect(container.querySelector('strong')?.textContent).toBe('checks');

        const push = part('pn', 'PushNotification', {
            ...done,
            input: { message: 'Build finished on main' },
            output: 'Delivered',
            metadata: {},
        });
        await render(push);
        expect(row()?.textContent).toContain('Build finished on main');

        // 4. File context badges: worktree shortening, workflow, warning on /etc/
        const wtEdit = part('wt', 'edit', {
            ...done,
            input: { filePath: '/opt/openchamber-worktrees/feat-vis/packages/ui/src/App.tsx' },
            output: '',
            metadata: {},
        });
        await render(wtEdit);
        expect(row()?.textContent).toContain('packages/ui/src/App.tsx');
        expect(container.querySelector('[data-file-context-badges]')?.textContent).toContain('worktree feat-vis');

        const etcEdit = part('etc', 'edit', {
            ...done,
            input: { filePath: '/etc/nginx/app.conf' },
            output: '',
            metadata: {},
        });
        await render(etcEdit);
        const etcBadges = container.querySelector('[data-file-context-badges]');
        expect(etcBadges?.textContent).toBe('Config');
        expect(etcBadges?.innerHTML).toContain('--status-warning-background');

        // 5. Shell insights: Git commit, PR link, secret redaction, test failures inline, memory CLI
        const gitCommit = part('gc', 'bash', {
            ...done,
            input: { command: 'git commit -m "feat: add views"' },
            output: '[main 7e8f9a0] feat: add views\n 3 files changed',
            metadata: {},
        });
        await render(gitCommit);
        expect(row()?.textContent).toContain('Git Commit');
        expect(row()?.textContent).toContain('7e8f9a0');
        expect(row()?.textContent).toContain('feat: add views');

        const ghPr = part('ghpr', 'bash', {
            ...done,
            input: { command: 'gh pr create --title "Add visualizers"' },
            output: 'https://github.com/org/repo/pull/404\n',
            metadata: {},
        });
        await render(ghPr);
        expect(row()?.textContent).toContain('PR Create');
        expect(container.querySelector('a[href="https://github.com/org/repo/pull/404"]')).not.toBeNull();

        const ghSecret = part('ghsec', 'bash', {
            ...done,
            input: { command: 'gh secret set DEPLOY_KEY --body ultra-secret-token-xyz' },
            output: 'Set secret DEPLOY_KEY',
            metadata: {},
        });
        await render(ghSecret);
        expect(row()?.textContent).toContain('DEPLOY_KEY');
        expect(container.textContent).not.toContain('ultra-secret-token-xyz');

        const failingTest = part('ftest', 'bash', {
            status: 'error',
            input: { command: 'bun test src/app.test.ts' },
            error: '✗ rejects malformed input [2ms]\nerror: expect(received).toBe(true)\n 5 pass\n 1 fail\n',
            metadata: {},
            time: { start: 1, end: 2 },
        });
        await render(failingTest);
        expect(row()?.textContent).toContain('Tests');
        expect(row()?.textContent).toContain('5 passed');
        expect(row()?.textContent).toContain('1 failed');
        const failurePreview = container.querySelector('[data-concise-verification-failures]');
        expect(failurePreview?.textContent).toContain('rejects malformed input');
        // Failure preview owns the error lines so the generic concise error line is not duplicated.
        expect(container.textContent?.match(/rejects malformed input/g)).toHaveLength(1);

        const memorySave = part('mem', 'bash', {
            ...done,
            input: { command: 'bun /opt/openchamber/packages/web/server/lib/agent-memory/native-cli.mjs memory --port 3000 save --scope project --title "Deploy steps" --body-file /tmp/m.md --json' },
            output: JSON.stringify({ status: 'ok', memory: { scope: 'project', title: 'Deploy steps', type: 'fact', body: 'Restart service after build.' } }),
            metadata: {},
        });
        await render(memorySave);
        expect(row()?.textContent).toContain('Save memory');
        expect(row()?.textContent).toContain('Deploy steps');
        await render(memorySave, true);
        expect(container.textContent).toContain('Restart service after build.');

        // 6. Native media: AGY generate_image and Codex imageView
        const genImg = part('img', 'generate_image', {
            ...done,
            input: { ImageName: 'hero_card', Prompt: 'Clean vector badge' },
            output: 'Generated image is saved at /tmp/hero_card.png.',
            metadata: {},
        });
        await render(genImg);
        expect(row()?.textContent).toContain('generate_image');
        expect(row()?.textContent).toContain('hero_card');

        const codexView = part('cview', 'read', {
            ...done,
            input: { filePath: '/tmp/mobile-preview.png' },
            output: '',
            metadata: { nativeImageView: true },
        });
        await render(codexView);
        expect(row()?.textContent).toContain('View image');
        await render(codexView, true);
        expect(container.querySelector('[data-generated-images]')).not.toBeNull();
        expect(container.textContent).not.toContain('No output produced');
        expect(container.textContent).not.toContain('File path:');
    } finally {
        await act(async () => { root.unmount(); });
        await useI18nStore.getState().setLocale('en');
        useUIStore.setState({ chatTranscriptStyle: useUIStore.getInitialState().chatTranscriptStyle });
        await happyWindow.happyDOM.abort();
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
});
