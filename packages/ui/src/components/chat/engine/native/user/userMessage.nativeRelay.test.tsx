import React, { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { OpenCode } from '@opencode/client';
import type { Root } from 'react-dom/client';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { Part, UserMessage } from '@/lib/opencode/model';
import { installDom } from '../testing/dom';
import type { NativeUserMessage, UserMessageInput } from './userMessage';

const importDom = installDom();
const { createRoot } = await import('react-dom/client');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { I18nProvider } = await import('@/lib/i18n');
const { SyncProvider } = await import('@/sync/sync-context');
const { IslandHub } = await import('../islandHub');
const { IslandHost } = await import('../IslandHost');
const { useNativeContext } = await import('../useNativeContext');
const { createNativeUserMessage } = await import('./userMessage');
await importDom.restore();

const unavailable = (): never => { throw new Error('Message rendering must not call runtime APIs'); };
const runtimeApis: RuntimeAPIs = {
    runtime: { platform: 'web', isDesktop: false, isVSCode: false },
    get terminal() { return unavailable(); },
    get git() { return unavailable(); },
    files: { listDirectory: unavailable, search: unavailable, createDirectory: unavailable },
    get settings() { return unavailable(); },
    get sidebarState() { return unavailable(); },
    get followUpQueue() { return unavailable(); },
    get nativeAgents() { return unavailable(); },
    get permissions() { return unavailable(); },
    get notifications() { return unavailable(); },
    get sourceControl() { return unavailable(); },
};
const sdk = OpenCode.make({
    baseUrl: 'http://localhost',
    fetch: async (request) => new URL(String(request)).pathname.includes('event')
        ? new Response(new ReadableStream({}), { headers: { 'Content-Type': 'text/event-stream' } })
        : Response.json([]),
});

let dom: ReturnType<typeof installDom>;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    dom = installDom();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    await dom.restore();
});

const mountDivider = async (input: UserMessageInput) => {
    const hub = new IslandHub();
    const mount = document.createElement('div');
    host.append(mount);
    let view: NativeUserMessage | undefined;

    const Harness = () => {
        const context = useNativeContext(hub, 'ncv_11111111-1111-4111-8111-111111111111', '/repo');
        React.useLayoutEffect(() => {
            view = createNativeUserMessage(input, context);
            mount.replaceChildren(view.element);
            hub.commit();
            return () => { view?.dispose(); };
        }, [context]);
        return <IslandHost hub={hub} />;
    };

    await act(async () => {
        root.render(
            <RuntimeAPIContext.Provider value={runtimeApis}>
                <I18nProvider>
                    <SyncProvider sdk={sdk} directory="/repo">
                        <Harness />
                    </SyncProvider>
                </I18nProvider>
            </RuntimeAPIContext.Provider>,
        );
    });
    return mount;
};

test('renders compact relay dividers for automated review and synthesis turns without user bubbles', async () => {
    const reviewInfo: UserMessage = {
        id: 'ncv_u_review',
        sessionID: 'ncv_11111111-1111-4111-8111-111111111111',
        role: 'user',
        time: { created: 10 },
        agent: 'plan',
        model: { providerID: 'codex-native', modelID: 'gpt-5.4' },
        metadata: {
            openchamber: {
                nativeRelay: {
                    runId: '22222222-2222-4222-8222-222222222222',
                    round: 2,
                    step: 3,
                    stage: 'relaying',
                    toLabel: 'Codex',
                    providerID: 'codex-native',
                    modelID: 'gpt-5.4',
                },
            },
        },
    };
    const parts: Part[] = [{ id: 'p0', sessionID: reviewInfo.sessionID, messageID: reviewInfo.id, type: 'text', text: '[Multi-Model Relay]' }];
    const reviewMount = await mountDivider({ message: { info: reviewInfo, parts } });
    expect(reviewMount.querySelector('[data-native-relay-divider="relaying"]')).not.toBeNull();
    expect(reviewMount.querySelector('[data-user-message-bubble]')).toBeNull();
    expect(reviewMount.textContent).toContain('Round 2');
    expect(reviewMount.textContent).toContain('Codex');

    const synthInfo: UserMessage = {
        ...reviewInfo,
        id: 'ncv_u_synth',
        model: { providerID: 'antigravity-native', modelID: 'gemini-3.5-pro' },
        metadata: {
            openchamber: {
                nativeRelay: {
                    runId: '22222222-2222-4222-8222-222222222222',
                    round: 2,
                    step: 4,
                    stage: 'synthesizing',
                    toLabel: 'AGY',
                    providerID: 'antigravity-native',
                    modelID: 'gemini-3.5-pro',
                },
            },
        },
    };
    const synthMount = await mountDivider({ message: { info: synthInfo, parts: [{ ...parts[0], messageID: synthInfo.id }] } });
    expect(synthMount.querySelector('[data-native-relay-divider="synthesizing"]')).not.toBeNull();
    expect(synthMount.querySelector('[data-user-message-bubble]')).toBeNull();
    expect(synthMount.textContent).toContain('AGY');
});
