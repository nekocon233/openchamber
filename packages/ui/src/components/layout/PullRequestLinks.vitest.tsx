import React, { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { MobileAppActions } from '@/apps/mobileAppContext';
import type { GitHubPullReference, SourceControlAuthAccount } from '@/lib/api/types';
import type { NewSessionDraftState } from '@/sync/session-ui-store';

test('linked PRs preserve the workspace and normal pane while source accounts and late reads stay isolated', async () => {
  const dom = new Window({ url: 'http://localhost' });
  dom.document.write('<!doctype html><html><head></head><body></body></html>');
  const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLImageElement: dom.HTMLImageElement, HTMLInputElement: dom.HTMLInputElement, HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent, MouseEvent: dom.MouseEvent, KeyboardEvent: dom.KeyboardEvent,
    customElements: dom.customElements, CSSStyleSheet: dom.CSSStyleSheet,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver, IntersectionObserver: dom.IntersectionObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  const external: string[] = [];
  const pendingReviewReceipts: Array<(receipt: Response) => void> = [];
  Object.defineProperty(dom, 'open', { value: (url: string) => { external.push(url); return dom; } });
  let failLookup = true;
  let wrongRepository = true;
  let sourceAccount = 'github.com#8';
  let bindingRevision = 1;
  let releaseSlow: (() => void) | undefined;
  const takeSlowRead = () => {
    if (!releaseSlow) throw new Error('Missing deferred read');
    const release = releaseSlow;
    releaseSlow = undefined;
    return release;
  };
  const pull = (owner: string, number: number, account: string): GitHubPullReference => ({
    kind: 'pull', number, title: `${owner} PR ${number} via ${account}`, url: `https://github.com/${owner}/app/pull/${number}`,
    body: `Review ${owner} changes`, bodyTruncated: false, createdAt: null, updatedAt: null,
    author: null, labels: [], commentCount: 0, sourceRepo: { owner, repo: 'app', source: 'origin' },
    state: number === 77 ? 'merged' : 'open', draft: false, head: 'feature', base: 'main', headSha: 'a'.repeat(40), headRepo: null,
  });
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url);
    const owner = url.searchParams.get('directory') === '/source' ? 'other' : 'acme';
    const accountId = owner === 'other' ? sourceAccount : 'github.com#7';
    const endpoint = { displayUrl: `https://github.com/${owner}/app`, fingerprint: `${owner}-origin` };
    if (url.pathname === '/api/fs/home') return Response.json({ home: '/home/fixture' });
    if (url.pathname === '/api/fs/git-dirs') return Response.json({ repositories: [] });
    if (url.pathname.endsWith('/location')) return Response.json({ directory: '/repo', project: { id: 'fixture', directory: '/repo', canonical: '/repo' } });
    if (url.pathname.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    if (url.pathname === '/api/source-control/binding' && url.searchParams.get('directory') === '/offline') {
      return Response.json({ error: 'Fixture project is unreadable' }, { status: 503 });
    }
    if (url.pathname === '/api/source-control/binding') return Response.json({ status: 'bound', revision: bindingRevision,
      repository: { supported: true, repositoryId: `${owner}-repo`, configRevision: 'rev', bare: false, remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }] },
      binding: { repositoryId: `${owner}-repo`, configRevision: 'rev', revision: bindingRevision, state: 'bound',
        providers: [{ provider: 'github', instance: 'github.com', accountId, primaryRemote: 'origin', readiness: 'ready', endpoint }], remotes: [], auxiliary: [] },
    });
    if (url.pathname.endsWith('/references')) {
      const query = url.searchParams.get('query') ?? '';
      const number = query.startsWith('https://') ? Number(new URL(query).pathname.split('/')[4]) : 7;
      const requestedAccount = url.searchParams.get('accountId') ?? '';
      if (number === 405) return Response.json({ error: 'Automatic lookup failed' }, { status: 503 });
      if (number === 404 && failLookup) return Response.json({ error: 'Fixture read failed' }, { status: 503 });
      if (number === 90 || (number === 92 && requestedAccount === 'github.com#8')) await new Promise<void>(resolve => { releaseSlow = resolve; });
      const resultOwner = number === 79 && url.searchParams.get('linked') === '1' ? 'external' : owner;
      return Response.json({ connected: true, scope: url.searchParams.get('scope') ?? 'network', repo: { owner, repo: 'app', url: endpoint.displayUrl },
        items: [pull(number === 99 && wrongRepository ? 'unrelated' : resultOwner, number, requestedAccount)], cursor: null, hasMore: false, total: 1 });
    }
    if (url.pathname.endsWith('/references/status')) return Response.json({ connected: true, statuses: [] });
    if (url.pathname.endsWith('/references/detail')) return Response.json({ connected: true,
      detail: { number: Number(url.searchParams.get('number')), comments: [], commentTotal: 0, pull: null } });
    if (url.pathname.endsWith('/pr/review')) return new Promise<Response>(resolve => { pendingReviewReceipts.push(resolve); });
    if (url.pathname === '/api/walkthrough/pr-files') {
      const file = owner === 'other' ? 'linked-review.txt' : 'project-review.txt';
      return Response.json({
        mode: 'files',
        headSha: 'a'.repeat(40),
        files: [{
          path: file,
          status: 'M',
          insertions: 1,
          deletions: 1,
        }],
      });
    }
    if (url.pathname === '/api/walkthrough/pr-file-diff') return Response.json({ error: 'File diff unavailable' }, { status: 503 });
    if (url.pathname.endsWith('/pr/review/pending')) return Response.json({ headSha: 'a'.repeat(40), open: true, ownPull: false, review: null });
    if (url.pathname.endsWith('/repo/upstream')) return Response.json({ connected: true, isFork: false, upstream: null });
    if (url.pathname.endsWith('/themes')) return Response.json({ themes: [] });
    return new Promise<Response>(() => {});
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { OpenCode } = await import('@opencode/client');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { I18nProvider } = await import('@/lib/i18n');
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../web/src/api/index');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { usePullRequestSelectionStore, pullRequestNavigationKey } = await import('@/stores/usePullRequestSelectionStore');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { repositoryBindingOwner } = await import('@/lib/source-control/repository-binding');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { getRuntimeKey, switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
  const { ContextSurfacePanes } = await import('./ContextSurfacePanes');
  const { DedicatedMobileAppProvider } = await import('@/apps/mobileAppContext');
  const { MobileSourceBoard } = await import('@/components/sourceBoard/SourceBoardView');
  const { TrackerItemView } = await import('@/components/views/TrackerItemView');
  const { ReferenceLinkChipButton } = await import('@/components/chat/message/parts/ReferenceLinkChipButton');
  const { setZoneBody } = await import('./zoneHosts');
  const { revalidateReferences } = await import('@/components/references/referenceCache');
  const { ChatPrLinkProbe } = await import('./__tests__/fixtures/ChatPrLinkProbe');
  const account = (id: number): SourceControlAuthAccount => ({ id: `github.com#${id}`, credentialId: `github.com#${id}`, credentialRevision: 1,
    providerUserId: `github.com#${id}`, providerUserStatus: 'available', user: { provider: 'github', instance: 'github.com', id: String(id), username: `account-${id}` },
    current: id === 7, source: 'oauth', status: 'valid' });
  const accounts = [account(7), account(8), account(9)];
  useSourceControlAuthStore.setState({ entries: { [getSourceControlAuthKey({ provider: 'github', instance: 'github.com' })]: { hasChecked: true, isLoading: false,
    status: { provider: 'github', instance: 'github.com', status: 'connected', connected: true, user: accounts[0].user, accounts },
  } } });
  useDirectoryStore.setState({ currentDirectory: '/repo' });
  useProjectsStore.setState({ projects: [{ id: 'host', path: '/repo', addedAt: 1 }, { id: 'source', path: '/source', addedAt: 2 }], activeProjectId: 'host' });
  useSessionUIStore.setState({ currentSessionId: 'conversation-A', currentSessionDirectory: '/repo', newSessionDraft: { ...useSessionUIStore.getInitialState().newSessionDraft } });
  useUIStore.setState({ workspaceLayout: 'classic', contextPanelByDirectory: {}, contextSurfaceZones: {} });
  const base = createWebAPIs();
  const apis = { ...base, git: { ...base.git, checkIsGitRepository: async (directory: string) => directory === '/repo' || directory === '/source',
    getGitStatus: async () => ({ current: 'feature', tracking: 'origin/feature', isClean: true, files: [], ahead: 0, behind: 0 }),
    getGitBranches: async () => ({ all: ['main', 'feature', 'remotes/origin/main'], branches: {}, current: 'feature', defaultBranches: { origin: 'main' } }),
  } };
  const sdk = OpenCode.make({ baseUrl: 'http://localhost', fetch: globalThis.fetch });
  const left = document.createElement('div');
  const right = document.createElement('div');
  const container = document.createElement('div');
  document.body.append(left, right, container);
  function ReferenceProbe() {
    const tab = useUIStore(state => state.contextPanelByDirectory['/repo']?.tabs.find(item =>
      item.mode === 'pr' && Boolean(item.targetPath)));
    if (!tab?.targetPath) return null;
    return <div data-pr-reference-probe>
      <TrackerItemView key={tab.id} url={tab.targetPath} directory="/repo" panelDirectory="/repo"
        tabId={tab.id} foreign={false} visible />
    </div>;
  }
  function MobilePrProbe({ number }: { number: number }) {
    const [open, setOpen] = React.useState(false);
    const close = () => setOpen(false);
    const actions: MobileAppActions = {
      openChanges: () => {}, openFiles: () => {}, openPlan: () => {}, openSharedPage: () => {}, openWorkspaceTab: () => {},
      openChangeRequest: () => {}, closeWorkStatusSheet: () => {},
      openSourceBoard: () => setOpen(true),
    };
    return <DedicatedMobileAppProvider actions={actions}>
      <ChatPrLinkProbe directory="/repo" url={`https://github.com/other/app/pull/${number}`} />
      {open ? <div data-mobile-pr-board><MobileSourceBoard onLeave={close} onClose={close} /></div> : null}
    </DedicatedMobileAppProvider>;
  }
  setZoneBody('left', left);
  setZoneBody('right', right);
  const root = createRoot(container);
  const until = async (predicate: () => boolean) => {
    for (let i = 0; i < 100 && !predicate(); i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(predicate()).toBe(true);
  };
  const openLink = async (number: number, suffix = '', failureBehavior: 'manual' | 'automatic' = 'manual') => act(async () => {
    usePullRequestSelectionStore.getState().requestOpen({ workspaceDirectory: '/repo', sourceDirectory: '/source', url: `https://github.com/other/app/pull/${number}${suffix}`, failureBehavior });
    useUIStore.getState().openContextPanelTab('/repo', { mode: 'pr' });
  });
  const { EditorView } = await import('@codemirror/view');
  const linked = () => document.querySelector<HTMLElement>('[data-linked-pull-request-url]');
  const fill = async (input: HTMLInputElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const replyHost = (host: Element | null | undefined) => host?.querySelector<HTMLElement>('.composer-editor') ?? null;
  const replyValue = (host: Element | null | undefined) => {
    const editor = host?.querySelector<HTMLElement>('.cm-editor');
    return editor ? EditorView.findFromDOM(editor)?.state.doc.toString() : undefined;
  };
  const fillReply = async (host: Element | null | undefined, text: string) => {
    const editor = host?.querySelector<HTMLElement>('.cm-editor');
    const view = editor ? EditorView.findFromDOM(editor) : null;
    if (!view) throw new Error('Missing reply editor view');
    await act(async () => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); });
  };
  const goBack = async () => act(async () => linked()?.querySelector('button')?.click());
  const sendReview = async (preview: () => Element | null | undefined, label: string) => {
    const button = () => [...(preview()?.querySelectorAll('button') ?? [])]
      .find(candidate => candidate.textContent?.trim() === label && !candidate.disabled);
    await until(() => Boolean(button()));
    await act(async () => button()?.click());
    expect(pendingReviewReceipts).toHaveLength(1);
  };
  const finishReview = () => act(async () => {
    pendingReviewReceipts.shift()?.(Response.json({ error: 'Fixture review result' }, { status: 503 }));
  });
  const changesAndReturn = async (number: number) => {
    const changes = [...(linked()?.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === 'Changes');
    if (!changes) throw new Error('Missing linked Changes action');
    await act(async () => changes.click());
    await until(() => right.textContent?.includes('linked-review.txt') === true);
    await until(() => Boolean(document.querySelector(`[aria-label="Back to PR #${number}"]`)));
    expect(document.querySelector(`button[aria-label="View PR #${number} details"]`)).toBeNull();
    const back = document.querySelector<HTMLButtonElement>(`[aria-label="Back to PR #${number}"]`);
    if (!back) throw new Error('Missing linked PR return');
    await act(async () => back.click());
  };
  const initialRuntime = getRuntimeKey();
  try {
    const descriptor = githubLikeDescriptor();
    await useSourceControlProviderRegistry.getState().refresh({ providers: async () => [{
      ...descriptor, features: { ...descriptor.features, referenceSearch: true, referenceDetail: true },
    }] });
    await act(async () => root.render(<RuntimeAPIContext.Provider value={apis}><SyncProvider sdk={sdk} directory="/repo"><ThemeSystemProvider><I18nProvider>
      <ChatPrLinkProbe directory="/repo" url="https://github.com/acme/app/pull/12/files#diff-1" />
      <ChatPrLinkProbe directory="/repo" url="https://github.com/other/app/pull/76/files?view=split#diff-1" />
      <ReferenceLinkChipButton url="https://github.com/other/app/pull/78"
        chip={{ label: 'Chat PR #78', title: 'Chat PR #78', icon: 'git-pull-request' }} />
      <ContextSurfacePanes />
      <ReferenceProbe />
    </I18nProvider></ThemeSystemProvider></SyncProvider></RuntimeAPIContext.Provider>));
    await act(async () => {
      const ui = useUIStore.getState();
      ui.setContextSurfaceZones({ pr: 'right', diff: 'right' });
      ui.openContextPanelTab('/repo', { mode: 'pr' });
    });
    await until(() => Boolean(right.querySelector('[role="listitem"]')));
    const search = right.querySelector('input');
    if (!search) throw new Error('Missing normal PR search');
    await fill(search, 'retained search');
    await until(() => requests.some(url => url.searchParams.get('query') === 'retained search'));
    const rowChanges = right.querySelector<HTMLButtonElement>('button[aria-label="View PR #7 changes"]');
    if (!rowChanges) throw new Error('Missing Changes action in the PR list');
    expect(right.querySelector('button[aria-label="View PR #7 details"]')).toBeNull();
    const clickPrRow = async () => {
      const row = right.querySelector<HTMLElement>('[role="listitem"]');
      if (!row) throw new Error('Missing PR row');
      await act(async () => row.click());
    };
    await clickPrRow();
    await until(() => Boolean(replyHost(right)));
    const backToList = [...right.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back to list');
    if (!backToList) throw new Error('Missing return from PR details');
    await act(async () => backToList.click());
    await until(() => Boolean(right.querySelector('[role="listitem"]')));
    await clickPrRow();
    await sendReview(() => right, 'Approve');
    await until(() => Boolean(right.querySelector('[role="listitem"]')));
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.isOpen).toBe(true);
    expect(right.querySelector('input')?.value).toBe('retained search');
    await finishReview();
    await act(async () => useUIStore.getState().setWorkspaceLayout('editor'));
    await clickPrRow();
    await until(() => Boolean(replyHost(right)));
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.editorDiffTab).not.toBe('active');
    const backFromEditorDetails = [...right.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Back to list');
    if (!backFromEditorDetails) throw new Error('Missing return from editor PR details');
    await act(async () => backFromEditorDetails.click());
    await until(() => Boolean(right.querySelector('[role="listitem"]')));
    const openRowChanges = async () => {
      const changesButton = right.querySelector<HTMLButtonElement>('button[aria-label="View PR #7 changes"]');
      if (!changesButton) throw new Error('Missing PR row Changes button');
      await act(async () => changesButton.click());
      await until(() => right.textContent?.includes('project-review.txt') === true);
      expect(useUIStore.getState().contextPanelByDirectory['/repo']?.editorDiffTab).toBe('active');
    };
    await openRowChanges();
    await until(() => Boolean(replyHost(right)));
    const section = (name: string) => [...right.querySelectorAll<HTMLButtonElement>('button[aria-expanded][aria-controls]')]
      .find(button => button.textContent?.trim() === name);
    const details = section('Pull Request');
    const files = section('Files');
    if (!details || !files) throw new Error('Missing PR review sections');
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(files.getAttribute('aria-expanded')).toBe('true');
    await act(async () => details.click());
    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(files.getAttribute('aria-expanded')).toBe('true');
    await act(async () => files.click());
    expect(files.getAttribute('aria-expanded')).toBe('false');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.editorDiffTab).toBe('active');
    await until(() => Boolean(document.querySelector('button[aria-label="Back to list"]')));
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Back to list"]')?.click());
    await until(() => Boolean(right.querySelector('[role="listitem"]')));
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.editorDiffTab).toBe('closed');
    expect(right.querySelector('input')?.value).toBe('retained search');
    const hiddenReply = replyHost(right);
    expect(Boolean(hiddenReply && !hiddenReply.closest('[hidden], .hidden'))).toBe(false);

    await act(async () => useUIStore.getState().setWorkspaceLayout('classic'));
    await clickPrRow();
    await until(() => Boolean(replyHost(right)));
    const originalReply = replyHost(right);
    if (!originalReply) throw new Error('Missing normal reply');
    await fillReply(originalReply, 'normal PR draft');

    // An already-visited source pane keeps its binding ready while another workspace hosts the link.
    await act(async () => {
      useDirectoryStore.setState({ currentDirectory: '/source' });
      useSessionUIStore.setState({ currentSessionId: 'conversation-B', currentSessionDirectory: '/source' });
      useUIStore.getState().openContextPanelTab('/source', { mode: 'pr' });
    });
    await until(() => Boolean(right.querySelector('[data-pull-request-directory="/source"] [role="listitem"]')));
    await act(async () => {
      useDirectoryStore.setState({ currentDirectory: '/repo' });
      useSessionUIStore.setState({ currentSessionId: 'conversation-A', currentSessionDirectory: '/repo' });
    });

    // A normal PR return must still win after another link preview opened over its Changes tab.
    const normalChanges = [...(right.querySelector('[data-pull-request-directory="/repo"]')?.querySelectorAll('button') ?? [])]
      .find(button => button.textContent?.trim() === 'Changes');
    if (!normalChanges) throw new Error('Missing normal PR Changes');
    await act(async () => normalChanges.click());
    await until(() => right.textContent?.includes('project-review.txt') === true);
    await until(() => Boolean(document.querySelector('[aria-label="Back to PR #7"]')));
    expect(document.querySelector('button[aria-label="View PR #7 details"]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-chat-pr-link]')?.click());
    await until(() => Boolean(replyHost(linked())));
    await act(async () => useUIStore.getState().openContextPanelTab('/repo', { mode: 'diff', diffScope: 'pr' }));
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Back to PR #7"]')?.click());
    expect(linked()).toBeNull();
    expect(replyValue(replyHost(right))).toBe('normal PR draft');

    // Exercise the reported path through the actual chat entry, rather than the project PR list.
    await act(async () => container.querySelector<HTMLButtonElement>('[data-chat-pr-link]')?.click());
    await until(() => Boolean(replyHost(linked())));
    const chatReply = replyHost(linked());
    if (!chatReply) throw new Error('Missing chat PR reply');
    await fillReply(chatReply, 'chat PR draft');
    const changes = [...(linked()?.querySelectorAll('button') ?? [])].find(button => button.textContent?.trim() === 'Changes');
    if (!changes) throw new Error('Missing linked PR Changes action');
    await act(async () => changes.click());
    await until(() => Boolean(document.querySelector('[aria-label="Back to PR #12"]')));
    const returnToChatPr = document.querySelector<HTMLButtonElement>('[aria-label="Back to PR #12"]');
    if (!returnToChatPr) throw new Error('Missing linked PR return action');
    await act(async () => returnToChatPr.click());
    await until(() => replyHost(linked()) === chatReply);
    expect(replyValue(chatReply)).toBe('chat PR draft');
    expect(linked()?.textContent).toContain('acme PR 12');
    await goBack();

    await act(async () => container.querySelectorAll<HTMLButtonElement>('[data-chat-pr-link]')[1]?.click());
    await until(() => linked()?.textContent?.includes('other PR 76 via github.com#8') === true);
    expect(requests.some(url => url.searchParams.get('directory') === '/repo' && url.searchParams.get('query')?.includes('/other/app/pull/76'))).toBe(false);
    await sendReview(linked, 'Approve');
    expect(linked()).toBeNull();
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.isOpen).toBe(true);
    expect(useSessionUIStore.getState().currentSessionId).toBe('conversation-A');
    await finishReview();

    const openReferenceTab = async (owner: string, number: number) => {
      const referenceUrl = `https://github.com/${owner}/app/pull/${number}`;
      await act(async () => {
        useUIStore.getState().openTrackerItem('/repo', {
          key: `${owner}/app#${number}`, label: `PR #${number}`, url: referenceUrl, targetDirectory: null,
        });
      });
      return referenceUrl;
    };
    const closeReferenceTab = async (url: string) => {
      const tab = useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.find(tab => tab.targetPath === url);
      if (!tab) throw new Error('Missing PR reference tab');
      await act(async () => useUIStore.getState().closeContextPanelTab('/repo', tab.id));
    };
    const referenceUrl = 'https://github.com/other/app/pull/78';
    await act(async () => container.querySelector<HTMLButtonElement>('button[title="Chat PR #78"]')?.click());
    const referenceProbe = () => container.querySelector('[data-pr-reference-probe]');
    await until(() => referenceProbe()?.textContent?.includes('other PR 78 via github.com#8') === true);
    expect(requests.some(url => url.searchParams.get('directory') === '/repo' && url.searchParams.get('query')?.includes('/other/app/pull/78'))).toBe(false);
    await sendReview(referenceProbe, 'Request changes');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some(tab => tab.targetPath === referenceUrl)).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.isOpen).toBe(true);
    expect(referenceProbe()?.textContent).toContain('other PR 78');
    expect(useSessionUIStore.getState().currentSessionId).toBe('conversation-A');
    await finishReview();
    await closeReferenceTab(referenceUrl);

    await openReferenceTab('other', 78);
    await until(() => referenceProbe()?.textContent?.includes('other PR 78 via github.com#8') === true);
    await sendReview(referenceProbe, 'Request changes');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some(tab => tab.targetPath === referenceUrl)).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.isOpen).toBe(true);
    await finishReview();
    await closeReferenceTab(referenceUrl);

    const projects = useProjectsStore.getState().projects;
    await act(async () => useProjectsStore.setState({ projects: [...projects, { id: 'offline', path: '/offline', addedAt: 3 }] }));
    const externalUrl = await openReferenceTab('external', 79);
    await until(() => referenceProbe()?.textContent?.includes('external PR 79 via github.com#7') === true);
    expect(requests.some(url => url.searchParams.get('directory') === '/repo' && url.searchParams.get('linked') === '1'
      && url.searchParams.get('query') === externalUrl)).toBe(true);
    expect(replyHost(referenceProbe())).toBeNull();
    await closeReferenceTab(externalUrl);
    await act(async () => useProjectsStore.setState({ projects }));

    await openLink(77, '/files?view=split#diff-1');
    await until(() => Boolean(replyHost(linked())));
    expect(linked()?.textContent).toContain('other PR 77 via github.com#8');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/repo');
    expect(useSessionUIStore.getState().currentSessionId).toBe('conversation-A');
    expect(useProjectsStore.getState().activeProjectId).toBe('host');
    expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
    const sourceReads = requests.filter(url => url.pathname.includes('/references') && url.searchParams.get('directory') === '/source');
    expect(sourceReads.length).toBeGreaterThan(0);
    expect(sourceReads.every(url => url.searchParams.get('accountId') === 'github.com#8')).toBe(true);
    expect(usePullRequestSelectionStore.getState().openRequests.has(pullRequestNavigationKey(getRuntimeKey(), '/repo'))).toBe(false);
    const reply = replyHost(linked());
    if (!reply) throw new Error('Missing linked reply');
    await fillReply(reply, 'linked PR draft');
    const reading = linked()?.querySelector<HTMLElement>('.overlay-scrollbar-target');
    if (!reading) throw new Error('Missing linked detail scroll');
    await act(async () => { reading.scrollTop = 160; reading.dispatchEvent(new Event('scroll')); });
    await changesAndReturn(77);
    await until(() => useSessionUIStore.getState().currentSessionId === 'conversation-A');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/repo');
    expect(useProjectsStore.getState().activeProjectId).toBe('host');
    expect(replyHost(linked())).toBe(reply);
    expect(replyValue(reply)).toBe('linked PR draft');
    expect(reading.scrollTop).toBe(160);

    const draft: NewSessionDraftState = { ...useSessionUIStore.getInitialState().newSessionDraft, draftId: 314, open: true,
      target: 'project', selectedProjectId: 'host', directoryOverride: '/repo', title: 'original draft', parentID: 'parent-session' };
    await act(async () => useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null, newSessionDraft: draft }));
    await changesAndReturn(77);
    expect(useSessionUIStore.getState().currentSessionId).toBeNull();
    expect(useSessionUIStore.getState().newSessionDraft).toEqual(draft);
    expect(replyHost(linked())).toBe(reply);
    expect(replyValue(reply)).toBe('linked PR draft');
    await act(async () => useSessionUIStore.setState({ currentSessionId: 'conversation-A', currentSessionDirectory: '/repo', newSessionDraft: { ...useSessionUIStore.getInitialState().newSessionDraft } }));
    await openLink(77);
    expect(replyHost(linked())).toBe(reply);
    expect(replyValue(reply)).toBe('linked PR draft');
    await act(async () => useUIStore.getState().openContextPanelTab('/repo', { mode: 'notes' }));
    const beforeHidden = requests.length;
    await act(async () => { revalidateReferences(); window.dispatchEvent(new Event('focus')); });
    expect(requests.length).toBe(beforeHidden);
    await act(async () => useUIStore.getState().openContextPanelTab('/repo', { mode: 'pr' }));
    expect(replyHost(linked())).toBe(reply);
    await act(async () => useUIStore.getState().moveContextSurfaceToZone('pr', 'left'));
    expect(left.contains(reply)).toBe(true);
    await goBack();
    expect(replyValue(replyHost(left))).toBe('normal PR draft');
    expect(left.querySelector('input')?.value).toBe('retained search');

    await openLink(90);
    await until(() => Boolean(releaseSlow));
    const releaseOld = takeSlowRead();
    await openLink(91);
    await until(() => linked()?.textContent?.includes('other PR 91') === true);
    await act(async () => releaseOld());
    expect(linked()?.textContent).not.toContain('other PR 90');
    await goBack();

    await openLink(99);
    await until(() => Boolean(linked()?.querySelector('[role="alert"]')));
    expect(linked()?.textContent).not.toContain('unrelated PR');
    wrongRepository = false;
    const retryWrong = [...(linked()?.querySelectorAll('button') ?? [])].find(button => button.textContent === 'Retry');
    if (!retryWrong) throw new Error('Missing retry for unmatched repository');
    await act(async () => retryWrong.click());
    await until(() => linked()?.textContent?.includes('other PR 99') === true);
    await openLink(404);
    await until(() => linked()?.textContent?.includes('Fixture read failed') === true);
    expect(external).toEqual([]);
    failLookup = false;
    const retry = [...(linked()?.querySelectorAll('button') ?? [])].find(button => button.textContent === 'Retry');
    if (!retry) throw new Error('Missing read retry');
    await act(async () => retry.click());
    await until(() => linked()?.textContent?.includes('other PR 404') === true);

    for (let i = 0; i < 2; i += 1) {
      await openLink(405, '', 'automatic');
      await until(() => external.length === i + 1);
      expect(linked()).toBeNull();
    }

    releaseSlow = undefined;
    await openLink(92);
    await until(() => Boolean(releaseSlow));
    const releaseOldAccount = takeSlowRead();
    sourceAccount = 'github.com#9';
    bindingRevision += 1;
    await act(async () => { await repositoryBindingOwner.reconcile(repositoryBindingOwner.scope('/source'), apis.sourceControl); });
    await until(() => linked()?.textContent?.includes('other PR 92 via github.com#9') === true);
    await act(async () => releaseOldAccount());
    expect(linked()?.textContent).not.toContain('github.com#8');

    await act(async () => {
      usePullRequestSelectionStore.getState().requestOpen({ workspaceDirectory: '/repo', sourceDirectory: '/source', url: 'https://github.com/other/app/pull/93', failureBehavior: 'manual' });
      switchRuntimeEndpoint({ apiBaseUrl: 'http://other-runtime', runtimeKey: 'other-runtime' });
      useGitStore.getState().resetForRuntimeSwitch('other-runtime');
      usePullRequestSelectionStore.getState().resetOpenRequests();
    });
    expect(linked()).toBeNull();
    expect(usePullRequestSelectionStore.getState().openRequests.size).toBe(0);
    const standalone = Object.getOwnPropertyDescriptor(window.navigator, 'standalone');
    const capacitor = Object.getOwnPropertyDescriptor(window, 'Capacitor');
    try {
      switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost', runtimeKey: initialRuntime });
      useGitStore.getState().resetForRuntimeSwitch(initialRuntime);
      await useSourceControlProviderRegistry.getState().refresh({ providers: async () => [{
        ...descriptor, features: { ...descriptor.features, referenceSearch: true, referenceDetail: true },
      }] });
      for (const [number, installed, native] of [[94, false, false], [95, true, false], [96, true, true]] as const) {
        Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: installed });
        Object.defineProperty(window, 'Capacitor', { configurable: true, value: native ? { isNativePlatform: () => true } : undefined });
        await act(async () => root.render(<RuntimeAPIContext.Provider value={apis}><SyncProvider sdk={sdk} directory="/repo">
          <ThemeSystemProvider><I18nProvider><MobilePrProbe key={number} number={number} /></I18nProvider></ThemeSystemProvider>
        </SyncProvider></RuntimeAPIContext.Provider>));
        await act(async () => container.querySelector<HTMLButtonElement>('[data-chat-pr-link]')?.click());
        const board = () => container.querySelector('[data-mobile-pr-board]');
        await until(() => board()?.textContent?.includes(`other PR ${number}`) === true);
        await sendReview(board, 'Approve');
        expect(Boolean(board())).toBe(!installed || native);
        await finishReview();
      }
    } finally {
      if (standalone) Object.defineProperty(window.navigator, 'standalone', standalone);
      else Reflect.deleteProperty(window.navigator, 'standalone');
      if (capacitor) Object.defineProperty(window, 'Capacitor', capacitor);
      else Reflect.deleteProperty(window, 'Capacitor');
    }
  } finally {
    await act(async () => root.unmount());
    switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost', runtimeKey: initialRuntime });
    useSourceControlProviderRegistry.getState().resetForRuntimeSwitch(initialRuntime);
    setZoneBody('left', null);
    setZoneBody('right', null);
    globalThis.fetch = originalFetch;
    dom.happyDOM.cancelAsync();
    for (const [name, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
