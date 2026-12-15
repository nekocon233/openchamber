import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import type { Part, AssistantMessage, ToolPart } from '@/lib/opencode/model';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import type { RuntimeAPIs } from '@/lib/api/types';
import { SyncProvider } from '@/sync/sync-context';
import { useUIStore } from '@/stores/useUIStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { projectTurnRecords } from '../lib/turns/projectTurnRecords';
import type { ChatMessageEntry, TurnChangedFile, TurnRecord } from '../lib/turns/types';

plugin({
    name: 'live-activity-provider-logos',
    setup(build) {
        // Expand Vite's eager asset glob into the same real file URL map for
        // Bun. This is a loader transform, not a replacement of the logo hook.
        build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
            const folder = resolve(dirname(path), '../assets/provider-logos');
            const logos = Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.svg'))
                .map((name) => [`../assets/provider-logos/${name}`, pathToFileURL(resolve(folder, name)).href]));
            const contents = readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`);
            return { contents, loader: 'ts' };
        });
    },
});

// Loaded after the plugin: its imports reach the logo glob that Bun cannot
// expand on its own.

const unavailable = (): never => { throw new Error('Activity rendering must not call runtime APIs'); };
const runtimeApis: RuntimeAPIs = {
    runtime: { platform: 'web', isDesktop: false, isVSCode: false },
    get terminal() { return unavailable(); },
    get git() { return unavailable(); },
    get sourceControl() { return unavailable(); },
    get files() { return unavailable(); },
    get settings() { return unavailable(); },
    get permissions() { return unavailable(); },
    get notifications() { return unavailable(); },
    get sidebarState() { return unavailable(); },
    get followUpQueue() { return unavailable(); },
    get nativeAgents() { return unavailable(); },
};
const unexpectedThemeChange = (): never => { throw new Error('Rendering must not change the theme'); };
const theme = getDefaultTheme(true);
const themeContext: ThemeContextValue = {
    currentTheme: theme, availableThemes: [theme], customThemeIds: [], customThemesLoading: false,
    setTheme: unexpectedThemeChange, reloadCustomThemes: unexpectedThemeChange, importTheme: unexpectedThemeChange,
    deleteImportedTheme: unexpectedThemeChange, isSystemPreference: false, setSystemPreference: unexpectedThemeChange,
    themeMode: 'dark', setThemeMode: unexpectedThemeChange, lightThemeId: getDefaultTheme(false).metadata.id,
    darkThemeId: theme.metadata.id, setLightThemePreference: unexpectedThemeChange, setDarkThemePreference: unexpectedThemeChange,
};
const sdk = OpenCode.make({ baseUrl: 'http://localhost', fetch: async () => new Response('[]', { headers: { 'Content-Type': 'application/json' } }) });
// The answer's action bar also has an aria-expanded button, the branch menu
// trigger, so the changed-file toggle is the one that opens no popup.
const changedFilesToggle = () => document.querySelector<HTMLButtonElement>('[data-fixture-message="final"] button[aria-expanded]:not([aria-haspopup])');
let MessageBody: typeof import('../message/MessageBody').default;
let LiveTurnActivity: typeof import('./LiveTurnActivity').LiveTurnActivity;

function assistant(id: string, parts: Part[], finish?: AssistantMessage['finish']): ChatMessageEntry {
    const info: AssistantMessage = {
        id, sessionID: 'session', role: 'assistant', time: { created: 2, completed: finish ? 3 : undefined },
        modelID: 'model', providerID: 'provider', agent: 'build',
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, finish,
    };
    return { info, parts };
}
function text(id: string, content: string): Part {
    return { type: 'text', id, text: content, sessionID: 'session', messageID: 'message' };
}
const readPart: Part = {
    type: 'tool', tool: 'read', id: 'read', callID: 'read', sessionID: 'session', messageID: 'progress',
    state: { status: 'completed', input: { filePath: '/project/source.ts' }, output: 'code', metadata: {}, time: { start: 1, end: 2 } },
};
function turn(messages: ChatMessageEntry[]): TurnRecord {
    return projectTurnRecords([{
        info: { id: 'user', sessionID: 'session', role: 'user', time: { created: 1 } },
        parts: [text('request', 'Request')],
    }, ...messages]).turns[0];
}

function Harness({ record, retired = false, changedFiles, isLatestTurn = true, onCopyMessage, onCopyTurn, allActivityExpanded = false }: {
    record: TurnRecord;
    retired?: boolean;
    changedFiles?: TurnChangedFile[];
    isLatestTurn?: boolean;
    onCopyMessage?: (messageId: string) => boolean;
    onCopyTurn?: () => Promise<boolean>;
    allActivityExpanded?: boolean;
}) {
    const [expanded, setExpanded] = React.useState(false);
    const renderMessage = (message: ChatMessageEntry) => (
        <div key={message.info.id} data-fixture-message={message.info.id}>
            <MessageBody
                messageId={message.info.id} parts={message.parts} isUser={false}
                isMessageCompleted={message.info.role === 'assistant' && Boolean(message.info.finish)}
                messageFinish={message.info.role === 'assistant' ? message.info.finish : undefined}
                isMobile={false} copiedCode={null} onCopyCode={() => undefined} expandedTools={new Set()}
                onToggleTool={() => undefined} onShowPopup={() => undefined} streamPhase="completed" allowAnimation={false}
                hasTextContent={message.parts.some((part) => part.type === 'text')} showReasoningTraces
                onCopyMessage={onCopyMessage ? () => onCopyMessage(message.info.id) : undefined}
                onCopyTurn={message === record.assistantMessages.at(-1) ? onCopyTurn : undefined}
                turnGroupingContext={{
                    turnId: 'user', isFirstAssistantInTurn: message === record.assistantMessages[0],
                    isLastAssistantInTurn: message === record.assistantMessages.at(-1),
                    finalPlanPartID: record.finalPlan?.messageID === message.info.id ? record.finalPlan.part.id : undefined,
                    isLatestTurn, changedFiles, isWorking: false, hasTools: record.hasTools, hasReasoning: record.hasReasoning,
                }}
            />
        </div>
    );
    return <RuntimeAPIContext.Provider value={runtimeApis}>
        <ThemeSystemContext.Provider value={themeContext}>
            <SyncProvider sdk={sdk} directory="/project">
                <I18nProvider>
                    {allActivityExpanded ? record.assistantMessages.map(renderMessage) :
                        <LiveTurnActivity turn={record} hasLaterAssistant={retired} expanded={expanded}
                            onToggle={() => setExpanded((value) => !value)} renderMessage={renderMessage} />}
                </I18nProvider>
            </SyncProvider>
        </ThemeSystemContext.Provider>
    </RuntimeAPIContext.Provider>;
}

// The first test pays for loading the real message body and for its first
// render. Under the full parallel suite that crossed the 5 second default on
// Windows; later tests take well under a second.
setDefaultTimeout(30_000);

describe('live Activity with the real message body', () => {
    let root: Root;
    let container: HTMLDivElement;
    let restore: () => void;
    beforeEach(async () => {
        const win = new Window({ url: 'http://localhost', settings: { device: { prefersReducedMotion: 'reduce' } } });
        const globals = {
            window: win, document: win.document, Event: win.Event, CustomEvent: win.CustomEvent, navigator: win.navigator, localStorage: win.localStorage,
            customElements: win.customElements,
            Node: win.Node, NodeList: win.NodeList, Element: win.Element, HTMLElement: win.HTMLElement, SVGElement: win.SVGElement,
            HTMLAnchorElement: win.HTMLAnchorElement,
            MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver,
            requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
            getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true,
        };
        const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
        for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
        // Reduced motion makes the disclosure lifecycle deterministic without
        // replacing the real component or animation module.
        restore = () => {
            for (const [name, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            }
        };
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        useUIStore.setState({
            collapsibleThinkingBlocks: false,
            showSplitAssistantMessageActions: false,
            conciseTranscript: true,
            transcriptFileChangesOnly: true,
            transcriptHideFileOperations: false,
        });
        useDirectoryStore.setState({ currentDirectory: '/project' });
        useI18nStore.getState().setLocale('en');
        MessageBody = (await import('../message/MessageBody')).default;
        LiveTurnActivity = (await import('./LiveTurnActivity')).LiveTurnActivity;
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        restore();
    });

    const proposal = (id: string): ToolPart => ({
        type: 'tool', tool: 'plan_exit', id, callID: id, messageID: 'proposal', sessionID: 'session',
        state: { status: 'completed', input: { plan: '# Final repair plan\n\nCover malformed input.' }, output: '', time: { start: 2, end: 3 } },
    });

    test('shows the final plan once outside folded activity and keeps it when activity opens', async () => {
        const progress = assistant('progress', [readPart], 'tool-calls');
        const plan = assistant('proposal', [proposal('default-expanded-plan')], 'tool-calls');
        await act(async () => root.render(<Harness record={turn([progress, plan])} retired />));
        const card = container.querySelector('[data-final-plan]');
        expect(card?.textContent).toContain('Cover malformed input.');
        expect(card?.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
        expect(container.querySelector('button[aria-controls]')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.querySelectorAll('[data-final-plan]')).toHaveLength(1);
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());
        expect(container.querySelectorAll('[data-final-plan]')).toHaveLength(1);
        expect(container.querySelector('[data-fixture-message="proposal"]')?.textContent).not.toContain('Final repair plan');
    });

    test('keeps a manual collapse through an answered question, remount and activity-mode change', async () => {
        const original = proposal('stable-plan');
        const progress = assistant('progress', [readPart], 'tool-calls');
        await act(async () => root.render(<Harness record={turn([progress, assistant('proposal', [original], 'tool-calls')])} retired />));
        await act(async () => container.querySelector<HTMLElement>('[data-final-plan] [aria-expanded]')?.click());
        expect(container.querySelector('[data-final-plan] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
        const answered: ToolPart = {
            ...original, id: 'stable-question', callID: 'ncq_stable', tool: 'question', state: {
                status: 'completed', input: { questions: [{ question: '# Final repair plan\n\nCover malformed input.', options: [{ label: 'plan' }] }] },
                metadata: { nativeQuestionKind: 'claude-plan-exit', nativePlanCallID: original.callID, questionAnswers: [['plan']], questionStatus: 'answered' },
                output: '', time: { start: 2, end: 3 },
            },
        };
        const record = turn([progress, assistant('proposal', [original, answered], 'tool-calls')]);
        await act(async () => root.render(<Harness record={record} retired />));
        expect(container.querySelector('[data-final-plan] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => root.render(<Harness key="remounted" record={record} retired />));
        expect(container.querySelector('[data-final-plan] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => root.render(<Harness key="remounted" record={record} allActivityExpanded />));
        expect(container.querySelector('[data-fixture-message="proposal"] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => container.querySelector<HTMLElement>('[data-fixture-message="proposal"] [aria-expanded]')?.click());
        expect(container.querySelector('[data-fixture-message="proposal"] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
        const newer = proposal('new-version-plan');
        await act(async () => root.render(<Harness key="remounted" record={turn([
            progress, assistant('proposal', [original, answered, newer], 'tool-calls'),
        ])} retired />));
        expect(container.querySelector('[data-final-plan]')?.getAttribute('data-final-plan')).toBe(newer.id);
        expect(container.querySelector('[data-final-plan] [aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
    });

    test('keeps active prose and tools visible; stop folds history but leaves the answer', async () => {
        const reads = Array.from({ length: 7 }, (_, index) => ({ ...readPart, id: 'read-' + index, callID: 'read-' + index }));
        const progress = assistant('progress', [text('progress-text', 'Checking the source'), ...reads], 'tool-calls');
        await act(async () => root.render(<Harness record={turn([progress])} />));
        expect(container.textContent).toContain('Checking the source');
        // The header shows from the first step, folded to the latest rows.
        expect(container.querySelector('button[aria-controls]')?.getAttribute('aria-expanded')).toBe('false');
        expect(container.textContent).toContain('Activity');
        const final = assistant('final', [text('final-text', 'The final answer')], 'stop');
        await act(async () => root.render(<Harness record={turn([progress, final])} />));
        expect(container.textContent).toContain('The final answer');
        expect(container.textContent).not.toContain('Checking the source');
        const header = container.querySelector<HTMLButtonElement>('button[aria-controls]');
        expect(header?.getAttribute('aria-expanded')).toBe('false');
        expect(header?.textContent).toContain('Explored codebase');
        await act(async () => header?.click());
        expect(header?.textContent).toContain('Explored codebase');
        expect(container.textContent).toContain('Checking the source');
        expect(container.textContent).toContain('The final answer');
        await act(async () => root.render(<Harness record={turn([progress, { ...final, parts: [...final.parts] }])} />));
        expect(header?.getAttribute('aria-expanded')).toBe('true');
    });

    test('draws a page the agent showed above the answer, outside the folded Activity', async () => {
        const pagePart = (id: string, messageID: string, ok: boolean): Part => ({
            type: 'tool', tool: 'openchamber_render', id, callID: id, sessionID: 'session', messageID,
            state: {
                status: 'completed', input: { action: 'render.page', parameters: { html: '<p>chart</p>', title: `Page ${id}` } },
                output: '{}', metadata: { openchamber: { ok } }, time: { start: 1, end: 2 },
            },
        });
        const progress = assistant('progress', [text('progress-text', 'Drawing'), readPart, pagePart('early', 'progress', true), pagePart('refused', 'progress', false)], 'tool-calls');
        const final = assistant('final', [pagePart('late', 'final', true), text('final-text', 'Here it is')], 'stop');
        await act(async () => root.render(<Harness record={turn([progress, final])} />));
        const frames = () => [...container.querySelectorAll('iframe')].map((frame) => frame.getAttribute('title'));
        // Both accepted pages sit with the answer, in the order they ran; the refused one does not.
        expect(frames()).toEqual(['Page early', 'Page late']);
        const finalMessage = container.querySelector('[data-fixture-message="final"]');
        expect(finalMessage?.textContent?.indexOf('Here it is')).toBeGreaterThan(-1);
        expect(finalMessage?.querySelectorAll('iframe')).toHaveLength(2);
        expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
        // Opening Activity shows the steps without drawing the pages a second time.
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());
        expect(container.textContent).toContain('Drawing');
        expect(frames()).toEqual(['Page early', 'Page late']);
    });

    test('keeps a page in view in a turn that ended without an answer', async () => {
        const page: Part = {
            type: 'tool', tool: 'openchamber_render', id: 'page', callID: 'page', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed', input: { action: 'render.page', html: '<p>chart</p>', title: 'Drawn page' },
                output: '{}', metadata: { openchamber: { ok: true } }, time: { start: 1, end: 2 },
            },
        };
        const record = turn([assistant('progress', [text('progress-text', 'Still working'), readPart, page], 'tool-calls')]);
        await act(async () => root.render(<Harness record={record} retired />));
        // The steps fold away; the page stays below the fold, drawn once.
        expect(container.textContent).not.toContain('Still working');
        expect([...container.querySelectorAll('iframe')].map((frame) => frame.getAttribute('title'))).toEqual(['Drawn page']);
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());
        expect(container.textContent).toContain('Still working');
        expect(container.querySelectorAll('iframe')).toHaveLength(1);
    });

    test('keeps thinking in the final message inside Activity, not outside with the answer', async () => {
        const thinking: Part = { type: 'reasoning', id: 'thinking', messageID: 'final', sessionID: 'session', text: 'Private reasoning content', time: { start: 1, end: 2 } };
        const final = assistant('final', [thinking, text('final-text', 'Public answer')], 'stop');
        await act(async () => root.render(<Harness record={turn([final])} />));
        expect(container.textContent).toContain('Public answer');
        expect(container.textContent).not.toContain('Private reasoning content');
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());
        expect(container.textContent).toContain('Private reasoning content');
        expect(container.textContent).toContain('Public answer');
    });

    test('an interrupted turn folds all prose without fabricating a final answer', async () => {
        const record = turn([assistant('progress', [text('progress-text', 'Still working'), readPart], 'tool-calls')]);
        await act(async () => root.render(<Harness record={record} />));
        expect(container.textContent).toContain('Still working');
        expect(container.textContent).toContain('Activity');
        await act(async () => root.render(<Harness record={record} retired />));
        expect(container.textContent).not.toContain('Still working');
        expect(container.textContent).toContain('Activity');
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());
        expect(container.textContent).toContain('Still working');
    });

    test('the answer copies the whole turn while each earlier step copies only itself', async () => {
        useUIStore.setState({ showSplitAssistantMessageActions: true });
        const copiedMessages: string[] = [];
        let copiedTurns = 0;
        const progress = assistant('progress', [text('progress-text', 'Checking the source'), readPart], 'tool-calls');
        const final = assistant('final', [text('final-text', 'The final answer')], 'stop');
        await act(async () => root.render(<Harness record={turn([progress, final])}
            onCopyMessage={(messageId) => { copiedMessages.push(messageId); return true; }}
            onCopyTurn={async () => { copiedTurns += 1; return true; }} />));
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls]')?.click());

        const copyButton = (messageId: string) => container.querySelector<HTMLButtonElement>(
            `[data-fixture-message="${messageId}"] button[aria-label="Copy message text"]`,
        );
        await act(async () => copyButton('final')?.click());
        expect(copiedTurns).toBe(1);
        expect(copiedMessages).toEqual([]);

        await act(async () => copyButton('progress')?.click());
        expect(copiedTurns).toBe(1);
        expect(copiedMessages).toEqual(['progress']);
    });

    test('an earlier step saves all of its own text as an image, without its thinking', async () => {
        useUIStore.setState({ showSplitAssistantMessageActions: true, collapsibleThinkingBlocks: true });
        const thinking: Part = { type: 'reasoning', id: 'progress-thinking', messageID: 'progress', sessionID: 'session', text: 'Private reasoning content', time: { start: 1, end: 2 } };
        const progress = assistant('progress', [thinking, text('progress-a', 'First finding'), readPart, text('progress-b', 'Second finding')], 'tool-calls');
        const final = assistant('final', [text('final-text', 'The final answer')], 'stop');
        await act(async () => root.render(<Harness record={turn([progress, final])} allActivityExpanded />));
        await act(async () => container.querySelector<HTMLElement>('[data-fixture-message="progress"] [data-reasoning-block-id] [role="button"]')?.click());
        expect(container.textContent).toContain('Private reasoning content');

        // The export attaches what it draws to the page while the rasterizer
        // runs; happy-dom has no canvas, so that node is the image's content.
        const drawn = new Promise<string>((resolve) => {
            const observer = new MutationObserver((records) => {
                for (const node of records.flatMap((record) => [...record.addedNodes])) {
                    if (!(node instanceof HTMLElement) || !node.hasAttribute('data-message-image-export')) continue;
                    observer.disconnect();
                    resolve(node.textContent ?? '');
                    return;
                }
            });
            observer.observe(document.body, { childList: true });
        });
        await act(async () => container.querySelector<HTMLButtonElement>('[data-fixture-message="progress"] button[aria-label="Save as image"]')?.click());
        const image = await drawn;
        expect(image).toContain('First finding');
        expect(image).toContain('Second finding');
        expect(image).not.toContain('Private reasoning content');
    });

    test('keeps file statistics visible when expanded and uses an ASCII minus', async () => {
        const edit: Part = {
            type: 'tool', tool: 'edit', id: 'edit', callID: 'edit', sessionID: 'session', messageID: 'progress',
            state: { status: 'completed', input: { filePath: '/project/source.ts' }, output: '',
                metadata: { diff: '@@ -1,1 +1,2 @@\n-old\n+new\n+added' }, time: { start: 1, end: 2 } },
        };
        await act(async () => root.render(<Harness record={turn([
            assistant('progress', [edit], 'tool-calls'),
            assistant('final', [text('answer', 'Done')], 'stop'),
        ])} />));
        const header = container.querySelector<HTMLButtonElement>('button[aria-controls]');
        expect(header?.textContent).toContain('Changed 1 file');
        expect(header?.textContent).toContain('+2 −1');
        await act(async () => header?.click());
        expect(header?.textContent).toContain('Changed 1 file');
        expect(header?.textContent).toContain('+2 −1');
    });

    test('shows at most four changed files and folds the rest into one chip, including at the threshold', async () => {
        const record = turn([assistant('final', [text('answer', 'Done')], 'stop')]);
        for (const count of [0, 1, 3, 4, 5, 100]) {
            const files = Array.from({ length: count }, (_, index) => ({ file: `src/file-${index}.ts`, additions: 1, deletions: 0 }));
            await act(async () => root.render(<Harness record={record} changedFiles={files} />));
            expect(container.querySelectorAll('button[aria-label^="Open src/file-"]')).toHaveLength(Math.min(count, 4));
            const toggle = changedFilesToggle();
            if (count <= 4) {
                expect(toggle).toBeNull();
            } else {
                expect(toggle?.textContent).toBe(`+${count - 4}`);
                expect(toggle?.getAttribute('aria-label')).toBe(`Other changed files (${count - 4})`);
                expect(toggle?.getAttribute('aria-expanded')).toBe('false');
                expect(container.textContent).not.toContain('file-4.ts');
            }
        }
    });

    test('reveals the rest in source order, keeps them through updates and locale changes, then hides them with focus intact', async () => {
        const record = turn([assistant('final', [text('answer', 'Done')], 'stop')]);
        const files = Array.from({ length: 100 }, (_, index) => ({ file: `src/file-${index}.ts`, additions: 1, deletions: 0 }));
        await act(async () => root.render(<Harness record={record} changedFiles={files} />));
        const toggle = changedFilesToggle();
        if (!toggle) throw new Error('Missing changed-file toggle');
        toggle.focus();
        await act(async () => toggle.click());
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.getAttribute('aria-label')).toBe('Show fewer files');
        expect(Array.from(container.querySelectorAll('button[aria-label^="Open src/file-"]'), (button) => button.getAttribute('title')))
            .toEqual(files.map((file) => file.file));
        expect(toggle.previousElementSibling?.getAttribute('title')).toBe('src/file-99.ts');
        await act(async () => root.render(<Harness record={record} changedFiles={[...files]} />));
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        await act(async () => {
            useI18nStore.getState().setLocale('uk');
            await import('@/lib/i18n/messages/uk');
        });
        expect(toggle.getAttribute('aria-label')).toBe('Показати менше файлів');
        await act(async () => toggle.click());
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.textContent).toBe('+96');
        expect(toggle.getAttribute('aria-label')).toBe('Інші змінені файли (96)');
        expect(document.activeElement).toBe(toggle);
        expect(container.textContent).not.toContain('file-4.ts');
        expect(container.querySelectorAll('button[aria-label^="Відкрити src/file-"]')).toHaveLength(4);
    });

    test('a file without line counts shows its name alone, and one outside the turn diff is not a button', async () => {
        const record = turn([assistant('final', [text('answer', 'Done')], 'stop')]);
        await act(async () => root.render(<Harness record={record} changedFiles={[
            { file: 'src/a.ts' },
            { file: 'src/b.ts', additions: 1, deletions: 2 },
            { file: 'src/c.ts', additions: 1, deletions: 0, inTurnDiff: false },
        ]} />));
        expect(container.querySelector('button[aria-label="Open src/a.ts"]')?.textContent).toBe('a.ts');
        expect(container.querySelector('button[aria-label="Open src/b.ts"]')?.textContent).toBe('b.ts+1 −2');
        expect(container.querySelector('button[aria-label="Open src/c.ts"]')).toBeNull();
        expect(container.querySelector('span[title="src/c.ts"]')?.textContent).toBe('c.ts+1 −0');
    });

    test('keeps historical files informational and withholds the list before stop', async () => {
        const files = Array.from({ length: 5 }, (_, index) => ({ file: `src/file-${index}.ts`, additions: 1, deletions: 0 }));
        const final = assistant('final', [text('answer', 'Done')], 'tool-calls');
        await act(async () => root.render(<Harness record={turn([final])} changedFiles={files} isLatestTurn={false} />));
        expect(container.textContent).not.toContain('file-0.ts');
        await act(async () => root.render(<Harness record={turn([assistant('final', final.parts, 'stop')])} changedFiles={files} isLatestTurn={false} />));
        expect(container.textContent).toContain('file-0.ts');
        await act(async () => changedFilesToggle()?.click());
        expect(container.textContent).toContain('file-4.ts');
        expect(container.querySelectorAll('button[aria-label^="Open src/file-"]')).toHaveLength(0);
    });

    test('toggles a compact changed-files drawer on the activity fold without expanding the full activity stream', async () => {
        const edit: Part = {
            type: 'tool', tool: 'edit', id: 'edit-1', callID: 'edit-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { filePath: '/project/src/app.ts' },
                output: '',
                metadata: { diff: '@@ -1,1 +1,2 @@\n-old\n+new\n+added' },
                time: { start: 1, end: 2 },
            },
        };
        const bashEdit: Part = {
            type: 'tool', tool: 'bash', id: 'bash-1', callID: 'bash-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { command: 'cd /opt/openchamber-worktrees/fix-9 && sed -i "s/a/b/" src/extra.ts' },
                output: '',
                metadata: {},
                time: { start: 2, end: 3 },
            },
        };
        await act(async () => root.render(<Harness record={turn([
            assistant('progress', [edit, bashEdit], 'tool-calls'),
            assistant('final', [text('answer', 'Done')], 'stop'),
        ])} />));

        const drawerToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle changed files list"]');
        expect(drawerToggle).not.toBeNull();
        expect(container.querySelector('[data-turn-changed-files-drawer]')).toBeNull();

        await act(async () => drawerToggle?.click());
        const drawer = container.querySelector('[data-turn-changed-files-drawer]');
        expect(drawer).not.toBeNull();
        expect(drawer?.textContent).toContain('src/app.ts');
        expect(drawer?.textContent).toContain('src/extra.ts');
        expect(drawer?.textContent).toContain('worktree fix-9');
        expect(drawer?.textContent).toContain('from command');
        // Activity fold itself remains collapsed.
        expect(container.querySelector('button[aria-controls]')?.getAttribute('aria-expanded')).toBe('false');

        await act(async () => drawerToggle?.click());
        expect(container.querySelector('[data-turn-changed-files-drawer]')).toBeNull();
    });

    test('hides single-step file operations when transcriptHideFileOperations is on while keeping milestones and changed-files summary', async () => {
        const edit: Part = {
            type: 'tool', tool: 'edit', id: 'edit-hide-1', callID: 'edit-hide-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { filePath: '/project/src/hidden-edit.ts' },
                output: '',
                metadata: { diff: '@@ -1,1 +1,2 @@\n-old\n+new\n+added' },
                time: { start: 1, end: 2 },
            },
        };
        const bashEdit: Part = {
            type: 'tool', tool: 'bash', id: 'bash-hide-1', callID: 'bash-hide-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { command: 'sed -i "s/a/b/" src/hidden-shell.ts' },
                output: '',
                metadata: {},
                time: { start: 2, end: 3 },
            },
        };
        const taskCreate: Part = {
            type: 'tool', tool: 'taskcreate', id: 'task-keep-1', callID: 'task-keep-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { subject: 'Verify settings toggle' },
                output: '{"taskId":"1"}',
                metadata: {},
                time: { start: 3, end: 4 },
            },
        };
        const gitCommit: Part = {
            type: 'tool', tool: 'bash', id: 'git-keep-1', callID: 'git-keep-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { command: 'git commit -m "ship toggle"' },
                output: '[main 1234567] ship toggle',
                metadata: {},
                time: { start: 4, end: 5 },
            },
        };
        const compoundPatchAndPush: Part = {
            type: 'tool', tool: 'bash', id: 'compound-push-1', callID: 'compound-push-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { command: 'sed -i "s/a/b/" src/compound-one.ts && sed -i "s/c/d/" src/compound-two.ts && git push origin main' },
                output: 'To github.com:org/repo.git\n   1111111..2222222  main -> main',
                metadata: {},
                time: { start: 5, end: 6 },
            },
        };
        const editAndEphemeralDockerTest: Part = {
            type: 'tool', tool: 'bash', id: 'docker-rm-test-1', callID: 'docker-rm-test-1', sessionID: 'session', messageID: 'progress',
            state: {
                status: 'completed',
                input: { command: 'sed -i "s/x/y/" src/docker-one.ts && sed -i "s/p/q/" src/docker-two.ts && docker run --rm --network none -v /project:/src app:latest python -m unittest' },
                output: 'Ran 5 tests\nOK',
                metadata: {},
                time: { start: 6, end: 7 },
            },
        };

        useUIStore.setState({
            conciseTranscript: true,
            transcriptFileChangesOnly: true,
            transcriptHideFileOperations: false,
        });

        await act(async () => root.render(<Harness record={turn([
            assistant('progress', [readPart, edit, bashEdit, taskCreate, gitCommit, compoundPatchAndPush, editAndEphemeralDockerTest], 'tool-calls'),
            assistant('final', [text('answer', 'Done')], 'stop'),
        ])} />));

        const foldToggle = container.querySelector<HTMLButtonElement>('button[aria-controls]');
        await act(async () => foldToggle?.click());
        expect(container.textContent).toContain('hidden-edit.ts');
        expect(container.textContent).toContain('hidden-shell.ts');
        expect(container.textContent).toContain('compound-one.ts');
        expect(container.textContent).toContain('docker-one.ts');
        expect(container.textContent).toContain('Verify settings toggle');
        expect(container.textContent).toContain('ship toggle');

        await act(async () => {
            useUIStore.setState({ transcriptHideFileOperations: true });
        });
        expect(container.textContent).not.toContain('hidden-edit.ts');
        expect(container.textContent).not.toContain('hidden-shell.ts');
        expect(container.textContent).not.toContain('compound-one.ts');
        expect(container.textContent).not.toContain('compound-two.ts');
        expect(container.textContent).not.toContain('docker-one.ts');
        expect(container.textContent).not.toContain('Patch(');
        expect(container.textContent).toContain('Verify settings toggle');
        expect(container.textContent).toContain('ship toggle');
        expect(container.textContent).toContain('Git Push');
        expect(container.textContent).toContain('origin main');
        expect(foldToggle?.textContent).toContain('Changed 6 files');

        await act(async () => foldToggle?.click());
        const drawerToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle changed files list"]');
        expect(drawerToggle).not.toBeNull();
        await act(async () => drawerToggle?.click());
        const drawer = container.querySelector('[data-turn-changed-files-drawer]');
        expect(drawer?.textContent).toContain('src/hidden-edit.ts');
        expect(drawer?.textContent).toContain('src/hidden-shell.ts');
        expect(drawer?.textContent).toContain('src/compound-one.ts');
        expect(drawer?.textContent).toContain('src/docker-one.ts');
    });
});
