import React, { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';

test('a grouped workspace keeps the toolbar above the list and replaces the list with its source detail', async () => {
  const win = new Window({ url: 'http://localhost' });
  const globals = {
    window: win, document: win.document, navigator: win.navigator, location: win.location,
    localStorage: win.localStorage, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement, HTMLIFrameElement: win.HTMLIFrameElement, SVGElement: win.SVGElement,
    Document: win.Document, DocumentFragment: win.DocumentFragment, MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver, Event: win.Event, CustomEvent: win.CustomEvent, MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  const { createPortal } = await import('react-dom');
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { WorkspaceProjectGroups } = await import('./WorkspaceProjectGroups');
  const projects = [
    { id: 'alpha', path: '/alpha', label: 'Alpha' },
    { id: 'beta', path: '/beta', label: 'Beta' },
  ];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const betaHeading = () => container.querySelector('[data-workspace-project-group="beta"] h3 button');
  const click = async (selector: string) => act(async () => {
    const button = container.querySelector<HTMLButtonElement>(selector);
    if (!button) throw new Error(`Expected a button for ${selector}`);
    button.click();
  });
  const Probe = ({ searching }: { searching: boolean }) => {
    const [detailProjectId, setDetailProjectId] = React.useState<string | null>(null);
    return (
    <I18nProvider>
      <WorkspaceProjectGroups projects={projects} currentId="alpha" visible searching={searching}
        toolbar={<input aria-label="Workspace search" />} listLabel="Workspace entries" scrollOwner={null}
        detailProjectId={detailProjectId} onCloseDetail={() => setDetailProjectId(null)}>
        {(project, visible, detail) => visible && (detail.isOpen && detail.host ? createPortal(
          <button data-back={project.id} onClick={detail.close}>{project.label} detail</button>,
          detail.host,
        ) : <button data-open={project.id} onClick={() => {
          detail.rememberOpener();
          setDetailProjectId(project.id);
        }}>{project.label} entry</button>)}
      </WorkspaceProjectGroups>
    </I18nProvider>
    );
  };
  const render = (searching: boolean) => act(async () => root.render(<Probe searching={searching} />));
  try {
    await render(false);
    expect(betaHeading()?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-open="beta"]')).toBeNull();
    await render(true);
    expect(betaHeading()?.getAttribute('aria-expanded')).toBe('true');
    const toolbar = container.querySelector('input');
    expect(toolbar?.closest('[data-workspace-project-group]')).toBeNull();
    await click('[data-open="beta"]');
    expect(toolbar?.closest('[hidden]')).not.toBeNull();
    expect(container.querySelector('[data-workspace-panel-detail="beta"] button')?.textContent).toBe('Beta detail');
    expect(container.querySelector('[data-workspace-project-group="beta"] [data-back]')).toBeNull();
    await click('[data-back="beta"]');
    expect(toolbar?.closest('[hidden]')).toBeNull();
    expect(container.querySelector('[data-open="beta"]')).not.toBeNull();
    await render(false);
    expect(betaHeading()?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-open="beta"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
