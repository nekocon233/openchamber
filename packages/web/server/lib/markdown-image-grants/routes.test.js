import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registerMarkdownImageGrantRoutes } from './routes.js';
import { invalidRequestError, sessionNotFoundError } from '../native-agents/errors.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);
const roots = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const createFixture = async ({ sources, markdown, nativeAgentsRuntime, alias } = {}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-session-assets-'));
  roots.push(root);
  const outsideRoot = path.join(root, 'generated-images');
  const directory = path.join(root, 'workspace');
  await Promise.all([
    fs.mkdir(outsideRoot, { recursive: true }),
    fs.mkdir(directory, { recursive: true }),
  ]);
  const defaultPath = path.join(outsideRoot, 'image.png');
  await fs.writeFile(defaultPath, PNG);
  const requestedSources = sources ?? [new URL(`file://${defaultPath}`).toString()];
  const text = markdown ?? requestedSources.map((source) => `![image](${source})`).join('\n');
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    id: 'msg_1',
    type: 'assistant',
    content: [{ type: 'text', text }],
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);

  let fullReadCount = 0;
  const app = express();
  registerMarkdownImageGrantRoutes(app, {
    fsPromises: {
      ...fs,
      readFile: async (...args) => {
        fullReadCount += 1;
        return fs.readFile(...args);
      },
    },
    path,
    os,
    crypto,
    validateDirectoryPath: async (candidate) => candidate === directory || candidate === alias
      ? { ok: true, directory, requestedDirectory: candidate }
      : { ok: false, error: 'Invalid directory' },
    buildOpenCodeUrl: (route) => `http://opencode.test${route}`,
    getOpenCodeAuthHeaders: () => ({ authorization: 'Basic test' }),
    nativeAgentsRuntime,
  });
  return {
    app,
    outsideRoot,
    directory,
    fetchMock,
    fullReadCount: () => fullReadCount,
    root,
    sources: requestedSources,
  };
};

const prepare = (app, directory, sources) => request(app)
  .post('/api/openchamber/sessions/ses_1/markdown-image-grants')
  .send({ directory, messageId: 'msg_1', sources })
  .expect(200);

const preparePage = (app, directory, callId, sources) => request(app)
  .post('/api/openchamber/sessions/ses_1/markdown-image-grants')
  .send({ directory, messageId: 'msg_1', callId, sources })
  .expect(200);

describe('session image assets', () => {
  it('percent-encodes the directory header on the message fetch', async () => {
    const fixture = await createFixture();
    await prepare(fixture.app, fixture.directory, ['image.png']);

    expect(fixture.fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-opencode-directory': encodeURIComponent(fixture.directory),
        }),
      }),
    );
  });

  it('grants only the exact images saved by a completed generator', async () => {
    const { app, directory, outsideRoot, fetchMock } = await createFixture();
    const file = path.join(outsideRoot, 'render%20final.png');
    const other = path.join(outsideRoot, 'render final.png');
    await fs.writeFile(file, PNG);
    await fs.writeFile(other, PNG);
    const message = {
      type: 'synthetic', id: 'msg_1', metadata: { source: 'generate_image', state: 'completed' },
      text: `Image request finished. Saved image: ${file} (model).\n![ignored](${other})`,
    };
    fetchMock.mockImplementationOnce(async () => Response.json(message));
    const response = await prepare(app, directory, [file, other]);
    expect(response.body.results).toMatchObject([{ status: 'ready', path: await fs.realpath(file), outsideFileGrant: expect.any(String) }, { status: 'error' }]);
    message.metadata.state = 'running';
    fetchMock.mockImplementationOnce(async () => Response.json(message));
    await request(app).post('/api/openchamber/sessions/ses_1/markdown-image-grants')
      .send({ directory, messageId: 'msg_1', sources: [file] }).expect(404);
  });

  it('grants every clip a completed video job saved, and nothing else it names', async () => {
    const { app, directory, outsideRoot, fetchMock } = await createFixture();
    const mp4 = Buffer.from([0, 0, 0, 0x14, ...Buffer.from('ftypmp42'), 0, 0, 0, 0]);
    const [first, second, other, comma] = ['cut.mp4', 'cut-1.mp4', 'other.mp4', 'one, two.mp4'].map((name) => path.join(outsideRoot, name));
    await Promise.all([first, second, other, comma].map((file) => fs.writeFile(file, mp4)));
    const message = {
      type: 'synthetic', id: 'msg_1', metadata: { source: 'generate_video', state: 'completed', jobID: 'video_1', path: first },
      text: `<background-result kind="video">\nVideo request finished. Saved 2 videos: ${first}, ${second}.\n</background-result>`,
    };
    fetchMock.mockImplementation(async () => Response.json(message));
    const both = await prepare(app, directory, [first, second, other]);
    expect(both.body.results).toMatchObject([
      { status: 'ready', path: await fs.realpath(first), outsideFileGrant: expect.any(String) },
      { status: 'ready', path: await fs.realpath(second), outsideFileGrant: expect.any(String) },
      { status: 'error' },
    ]);
    message.text = `Video request finished. Saved video: ${comma}.`;
    expect((await prepare(app, directory, [comma, first])).body.results).toMatchObject([{ status: 'ready' }, { status: 'error' }]);
    message.metadata.state = 'error';
    await request(app).post('/api/openchamber/sessions/ses_1/markdown-image-grants')
      .send({ directory, messageId: 'msg_1', sources: [comma] }).expect(404);
  });

  it('prepares workspace images and images anywhere outside it with one message fetch', async () => {
    const fixture = await createFixture({ sources: ['workspace.png'] });
    await fs.writeFile(path.join(fixture.directory, 'workspace.png'), PNG);
    const outsidePath = path.join(fixture.outsideRoot, 'generated.png');
    await fs.writeFile(outsidePath, PNG);
    const outsideSource = new URL(`file://${outsidePath}`).toString();
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [{ type: 'text', text: `![workspace](workspace.png)\n![generated](${outsideSource})\n![plain](${outsidePath})` }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await prepare(fixture.app, fixture.directory, ['workspace.png', outsideSource, outsidePath]);

    expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
    expect(fixture.fullReadCount()).toBe(0);
    expect(response.body.results).toHaveLength(3);
    const canonicalOutsidePath = await fs.realpath(outsidePath);
    expect(response.body.results[0]).toEqual({
      source: 'workspace.png',
      status: 'ready',
      path: path.join(fixture.directory, 'workspace.png'),
    });
    for (const [index, source] of [[1, outsideSource], [2, outsidePath]]) {
      expect(response.body.results[index]).toEqual(expect.objectContaining({
        source,
        status: 'ready',
        path: canonicalOutsidePath,
        outsideFileGrant: expect.any(String),
        expiresAt: expect.any(Number),
      }));
    }
  });

  it('returns partial results without letting one missing image block valid images', async () => {
    const fixture = await createFixture({ sources: ['present.png', 'deleted.png'] });
    await fs.writeFile(path.join(fixture.directory, 'present.png'), PNG);

    const response = await prepare(fixture.app, fixture.directory, fixture.sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source: 'present.png', status: 'ready' }),
      { source: 'deleted.png', status: 'missing' },
    ]);
  });

  it('prepares MP4 and WebM clips past the image size limit, and refuses one with other bytes', async () => {
    const sources = ['clip.mp4', 'clip.webm', 'fake.mp4', 'shot.png'];
    const fixture = await createFixture({ sources });
    const mp4 = Buffer.alloc(11 * 1024 * 1024);
    Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]).copy(mp4);
    await Promise.all([
      fs.writeFile(path.join(fixture.directory, 'clip.mp4'), mp4),
      fs.writeFile(path.join(fixture.directory, 'clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])),
      fs.writeFile(path.join(fixture.directory, 'fake.mp4'), PNG),
    ]);
    // A "picture" that links to the clip would load it whole as an image.
    await fs.symlink(path.join(fixture.directory, 'clip.mp4'), path.join(fixture.directory, 'shot.png'));

    const response = await prepare(fixture.app, fixture.directory, sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source: 'clip.mp4', status: 'ready' }),
      expect.objectContaining({ source: 'clip.webm', status: 'ready' }),
      { source: 'fake.mp4', status: 'error' },
      { source: 'shot.png', status: 'error' },
    ]);
  });

  it('prepares WAV and MP3 audio files past the image size limit, including raw links in unified conversations', async () => {
    const id = 'ncv_22222222-2222-4222-8222-222222222222';
    const loadMessages = vi.fn();
    const { app, directory, outsideRoot } = await createFixture({ nativeAgentsRuntime: { loadMessages } });
    const wav = Buffer.alloc(11 * 1024 * 1024);
    Buffer.from('RIFF\0\0\0\0WAVE', 'ascii').copy(wav);
    const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const workspaceWav = path.join(directory, 'Voices.wav');
    const outsideMp3 = path.join(outsideRoot, 'Voices.mp3');
    const fakeWav = path.join(directory, 'fake.wav');
    await Promise.all([
      fs.writeFile(workspaceWav, wav),
      fs.writeFile(outsideMp3, mp3),
      fs.writeFile(fakeWav, PNG),
    ]);
    await fs.symlink(workspaceWav, path.join(directory, 'shot.png'));
    const rawWav = `/api/fs/raw?path=${workspaceWav.replaceAll('\\', '/')}&directory=${directory.replaceAll('\\', '/')}`;
    loadMessages.mockResolvedValue({
      records: [{
        info: { id: 'ncv_m_audio', role: 'assistant' },
        parts: [{
          type: 'text',
          text: `![三种女声连续试听](${rawWav})\n\n![outside](${outsideMp3})\n\n![fake](fake.wav)\n\n![shot](shot.png)`,
        }],
      }],
      cursor: null,
      complete: true,
    });

    const response = await request(app).post(`/api/openchamber/sessions/${id}/markdown-image-grants`)
      .send({ directory, messageId: 'ncv_m_audio', sources: [rawWav, outsideMp3, 'fake.wav', 'shot.png'] }).expect(200);
    expect(response.body.results).toEqual([
      { source: rawWav, status: 'ready', path: await fs.realpath(workspaceWav) },
      expect.objectContaining({ source: outsideMp3, status: 'ready', path: await fs.realpath(outsideMp3), outsideFileGrant: expect.any(String) }),
      { source: 'fake.wav', status: 'error' },
      { source: 'shot.png', status: 'error' },
    ]);
  });

  it('prepares the image behind an authored raw-file link in a unified conversation', async () => {
    const id = 'ncv_11111111-1111-4111-8111-111111111111';
    const loadMessages = vi.fn();
    const { app, directory } = await createFixture({ nativeAgentsRuntime: { loadMessages } });
    const file = path.join(directory, 'Overview.png');
    const encodedFile = path.join(directory, '分镜 #1 & 2+%20.png');
    await Promise.all([file, encodedFile].map(name => fs.writeFile(name, PNG)));
    const source = `/api/fs/raw?path=${file.replaceAll('\\', '/')}&directory=${directory.replaceAll('\\', '/')}`;
    const encoded = `/api/fs/raw?directory=${encodeURIComponent(directory)}&path=${encodeURIComponent(encodedFile)}`;
    loadMessages.mockResolvedValue({
      records: [{
        info: { id: 'ncv_m_1', role: 'assistant' },
        parts: [{ type: 'text', text: `![Overview](${source})\n\n![Detail](${encoded})` }],
      }],
      cursor: null, complete: true,
    });

    const response = await request(app).post(`/api/openchamber/sessions/${id}/markdown-image-grants`)
      .send({ directory, messageId: 'ncv_m_1', sources: [source, encoded, file] }).expect(200);
    expect(response.body.results).toEqual([
      { source, status: 'ready', path: file },
      { source: encoded, status: 'ready', path: encodedFile },
      { source: file, status: 'error' },
    ]);
    expect(loadMessages).toHaveBeenCalledOnce();
  });

  it('accepts a workspace opened through a symlink without following links outside it', async () => {
    const { root } = await createFixture();
    const alias = path.join(root, 'alias');
    const link = (name) => '/api/fs/raw?' + new URLSearchParams({ path: path.join(alias, name), directory: alias });
    const sources = [link('inside.png'), link('escape.png')];
    const { app, directory, outsideRoot } = await createFixture({ sources, alias });
    await fs.symlink(directory, alias, 'dir');
    await fs.writeFile(path.join(directory, 'inside.png'), PNG);
    await fs.symlink(path.join(outsideRoot, 'image.png'), path.join(directory, 'escape.png'));
    const { body } = await prepare(app, alias, sources);
    expect(body.results).toEqual([
      { source: sources[0], status: 'ready', path: await fs.realpath(path.join(directory, 'inside.png')) },
      { source: sources[1], status: 'error' },
    ]);
  });

  it('keeps raw query boundaries and checks the selected file inside the session workspace', async () => {
    const original = '/api/fs/raw?path=one.png%26extra%3Dtwo.png';
    const other = '/api/fs/raw?path=one.png&extra=two.png';
    const bad = [
      '/api/fs/raw?path=one.png&path=two.png',
      '/api/fs/raw?path=../generated-images/image.png&allowOutsideWorkspace=true',
      '/api/fs/raw?path=one.png&directory=/other',
      '/api/fs/raw?path=symlink.png',
      '/api/fs/raw?path=spoof.png',
      '/api/fs/raw?path=',
    ];
    const { app, directory, outsideRoot } = await createFixture({ sources: [original, ...bad] });
    await fs.writeFile(path.join(directory, 'one.png&extra=two.png'), PNG);
    await fs.writeFile(path.join(directory, 'one.png'), PNG);
    await fs.writeFile(path.join(directory, 'spoof.png'), 'not an image');
    await fs.symlink(path.join(outsideRoot, 'image.png'), path.join(directory, 'symlink.png'));
    const response = await prepare(app, directory, [original, other, ...bad]);
    expect(response.body.results).toEqual([
      { source: original, path: path.join(directory, 'one.png&extra=two.png'), status: 'ready' },
      ...[other, ...bad].map(source => ({ source, status: 'error' })),
    ]);
  });

  it('resolves encoded workspace paths without treating query or fragment text as a filename', async () => {
    const source = 'screen%20shot.png?version=1#preview';
    const fixture = await createFixture({ sources: [source] });
    await fs.writeFile(path.join(fixture.directory, 'screen shot.png'), PNG);

    const response = await prepare(fixture.app, fixture.directory, fixture.sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source, status: 'ready' }),
    ]);
  });

  it('matches a Markdown image with non-ASCII letters that the chat sends percent-encoded', async () => {
    const fixture = await createFixture({ sources: [], markdown: '![](.tmp/测试图片.png)' });
    await fs.mkdir(path.join(fixture.directory, '.tmp'));
    await fs.writeFile(path.join(fixture.directory, '.tmp', '测试图片.png'), PNG);

    const encoded = encodeURI('.tmp/测试图片.png');
    const response = await prepare(fixture.app, fixture.directory, [encoded]);

    expect(response.body.results).toEqual([expect.objectContaining({ source: encoded, status: 'ready' })]);
  });

  it('authorizes reference-style image syntax using its resolved destination', async () => {
    const source = 'reference.png';
    const fixture = await createFixture({
      sources: [source],
      markdown: '![screenshot][result]\n\n[result]: reference.png',
    });
    await fs.writeFile(path.join(fixture.directory, source), PNG);

    const response = await prepare(fixture.app, fixture.directory, fixture.sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source, status: 'ready' }),
    ]);
  });

  it('authorizes inline image destinations containing balanced parentheses', async () => {
    const source = 'screen(1).png';
    const fixture = await createFixture({
      sources: [source],
      markdown: `![screenshot](${source})`,
    });
    await fs.writeFile(path.join(fixture.directory, source), PNG);

    const response = await prepare(fixture.app, fixture.directory, fixture.sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source, status: 'ready' }),
    ]);
  });

  it('requires inline image destinations with titles to close', async () => {
    const sources = ['valid.png', 'malformed.png'];
    const fixture = await createFixture({
      sources,
      markdown: '![valid](valid.png "preview")\n![malformed](malformed.png "preview"',
    });
    await Promise.all(sources.map((source) => fs.writeFile(path.join(fixture.directory, source), PNG)));

    const response = await prepare(fixture.app, fixture.directory, sources);

    expect(response.body.results).toEqual([
      expect.objectContaining({ source: 'valid.png', status: 'ready' }),
      { source: 'malformed.png', status: 'error' },
    ]);
  });

  it('authorizes the local images an openchamber_render page names, and only that tool\'s pages', async () => {
    const fixture = await createFixture({ sources: [] });
    const shotPath = path.join(fixture.directory, 'Screen Shot.png');
    const backgroundPath = path.join(fixture.directory, 'bg.png');
    const otherPath = path.join(fixture.directory, 'other.png');
    await Promise.all([shotPath, backgroundPath, otherPath].map((file) => fs.writeFile(file, PNG)));
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [
        { type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'completed', input: { html: `<img src="${shotPath}">`, title: 'Now' } } },
        { type: 'tool', name: 'openchamber_render', id: 'call_2', state: { status: 'running', input: { parameters: { html: `<div style="background:url(${backgroundPath})"></div>`, title: 'Next' } } } },
        { type: 'tool', name: 'shell', id: 'call_3', state: { status: 'completed', input: { html: `<img src="${otherPath}">` } } },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await prepare(fixture.app, fixture.directory, [shotPath, backgroundPath, otherPath]);
    expect(response.body.results).toEqual([
      { source: shotPath, status: 'ready', path: shotPath },
      { source: backgroundPath, status: 'ready', path: backgroundPath },
      { source: otherPath, status: 'error' },
    ]);
  });

  it('reads the page of a call a harness spilled into the action text, as the plugin revives it', async () => {
    const fixture = await createFixture({ sources: [] });
    const [onPage, sibling, unreferenced] = ['on-page.png', 'sibling.png', 'unreferenced.png']
      .map((name) => path.join(fixture.directory, name));
    await Promise.all([onPage, sibling, unreferenced].map((file) => fs.writeFile(file, PNG)));
    const spilled = (fields) => ({ action: JSON.stringify({ awaitAnswer: true, ...fields }) });
    const message = {
      id: 'msg_1',
      type: 'assistant',
      content: [
        { type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'running', input: spilled({ html: `<img src="${onPage}">`, parameters: null }) } },
        // The spilled object's own parameters win over its siblings.
        { type: 'tool', name: 'openchamber_render', id: 'call_2', state: { status: 'running', input: spilled({ html: `<img src="${sibling}">`, parameters: { html: `<img src="${onPage}">` } }) } },
      ],
    };
    fixture.fetchMock.mockImplementation(async () => new Response(JSON.stringify(message), { status: 200, headers: { 'content-type': 'application/json' } }));

    const first = await preparePage(fixture.app, fixture.directory, 'call_1', [onPage, unreferenced]);
    expect(first.body.results).toEqual([
      { source: onPage, status: 'ready', path: onPage },
      { source: unreferenced, status: 'error' },
    ]);
    const second = await preparePage(fixture.app, fixture.directory, 'call_2', [onPage, sibling]);
    expect(second.body.results).toEqual([
      { source: onPage, status: 'ready', path: onPage },
      { source: sibling, status: 'error' },
    ]);
  });

  it('grants a completed image inside a failed script only from its own result', async () => {
    const fixture = await createFixture({ sources: [] });
    const made = path.join(fixture.directory, 'made.png');
    const failed = path.join(fixture.directory, 'failed.png');
    await Promise.all([made, failed].map((file) => fs.writeFile(file, PNG)));
    const image = (id, file, ok) => ({
      tool: 'openchamber_image', status: 'completed',
      metadata: { openchamberCallID: id, openchamber: { action: 'image.generate', ok, images: [{ path: file }] } },
    });
    fixture.fetchMock.mockResolvedValueOnce(Response.json({
      id: 'msg_1', type: 'assistant', content: [{ type: 'tool', name: 'execute', id: 'outer',
        state: { status: 'error', metadata: { toolCalls: [image('a', made, true), image('b', failed, false)] } } }],
    }));
    const response = await prepare(fixture.app, fixture.directory, [made, failed]);
    expect(response.body.results).toEqual([{ source: made, status: 'ready', path: made }, { source: failed, status: 'error' }]);
  });

  it('authorizes the files a finished openchamber_image call saved, and no others', async () => {
    const fixture = await createFixture({ sources: [] });
    const madePath = path.join(fixture.directory, 'made.png');
    const failedPath = path.join(fixture.directory, 'failed.png');
    await Promise.all([madePath, failedPath].map((file) => fs.writeFile(file, PNG)));
    const envelope = (ok, file) => JSON.stringify({ schemaVersion: 1, ok, action: 'image.generate', data: { images: [{ path: file }] } });
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [
        { type: 'tool', name: 'openchamber_image', id: 'call_1', state: { status: 'completed', input: {}, content: [{ type: 'text', text: envelope(true, madePath) }] } },
        { type: 'tool', name: 'openchamber_image', id: 'call_2', state: { status: 'completed', input: {}, content: [{ type: 'text', text: envelope(false, failedPath) }] } },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await prepare(fixture.app, fixture.directory, [madePath, failedPath]);
    expect(response.body.results).toEqual([
      { source: madePath, status: 'ready', path: madePath },
      { source: failedPath, status: 'error' },
    ]);
  });

  it('authorizes the screenshot a browser.capture call saved, behind Code Mode too, and no others', async () => {
    const fixture = await createFixture({ sources: [] });
    const shots = ['direct', 'script', 'quoted', 'failed', 'other'].map((name) => `.openchamber/screenshots/${name}.png`);
    await fs.mkdir(path.join(fixture.directory, '.openchamber', 'screenshots'), { recursive: true });
    await Promise.all(shots.map((file) => fs.writeFile(path.join(fixture.directory, file), PNG)));
    const envelope = (ok, file, action = 'browser.capture') => JSON.stringify({ schemaVersion: 1, ok, action, data: { path: file } });
    const tool = (name, id, text) => ({ type: 'tool', name, id, state: { status: 'completed', input: {}, content: [{ type: 'text', text }] } });
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [
        tool('openchamber_web', 'call_1', envelope(true, shots[0])),
        tool('execute', 'call_2', envelope(true, shots[1])),
        tool('execute', 'call_3', JSON.stringify(envelope(true, shots[2]))),
        tool('execute', 'call_4', envelope(false, shots[3])),
        tool('execute', 'call_5', envelope(true, shots[4], 'browser.snapshot')),
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await prepare(fixture.app, fixture.directory, shots);
    expect(response.body.results.map((result) => result.status)).toEqual(['ready', 'ready', 'ready', 'error', 'error']);
  });

  it('matches a generated file with spaces or other letters however Markdown encoded it', async () => {
    const fixture = await createFixture({ sources: [] });
    const folder = path.join(fixture.directory, 'my images');
    await fs.mkdir(folder, { recursive: true });
    const madePath = path.join(folder, 'маяк.png');
    await fs.writeFile(madePath, PNG);
    const text = JSON.stringify({ schemaVersion: 1, ok: true, action: 'image.generate', data: { images: [{ path: madePath }] } });
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [{ type: 'tool', name: 'openchamber_image', id: 'call_1', state: { status: 'completed', input: {}, content: [{ type: 'text', text }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const encoded = encodeURI(madePath);
    const response = await prepare(fixture.app, fixture.directory, [encoded]);
    expect(response.body.results).toEqual([expect.objectContaining({ source: encoded, status: 'ready' })]);
  });

  it('prepares every image a page or a text names in one request, past twelve', async () => {
    const fixture = await createFixture({ sources: [] });
    const files = Array.from({ length: 19 }, (_, index) => path.join(fixture.directory, `poster-${index + 1}.png`));
    await Promise.all(files.map((file) => fs.writeFile(file, PNG)));
    const html = files.map((file) => `<img src="${file}">`).join('');
    const message = {
      id: 'msg_1',
      type: 'assistant',
      content: [
        { type: 'text', text: files.map((file) => `![poster](${file})`).join('\n') },
        { type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'completed', input: { html, title: 'Posters' } } },
      ],
    };
    fixture.fetchMock.mockImplementation(async () => new Response(JSON.stringify(message), { status: 200, headers: { 'content-type': 'application/json' } }));

    const page = await preparePage(fixture.app, fixture.directory, 'call_1', files);
    const text = await prepare(fixture.app, fixture.directory, files);

    for (const response of [page, text]) {
      expect(response.body.results).toEqual(files.map((file) => ({ source: file, status: 'ready', path: file })));
    }
  });

  it('takes the source list of a page that names hundreds of images', async () => {
    const fixture = await createFixture({ sources: [] });
    const files = Array.from({ length: 400 }, (_, index) => path.join(fixture.directory, `a-long-gallery-file-name-for-poster-number-${index + 1}.png`));
    await Promise.all(files.map((file) => fs.writeFile(file, PNG)));
    const html = files.map((file) => `<img src="${file}">`).join('');
    fixture.fetchMock.mockImplementation(async () => new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [{ type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'completed', input: { html, title: 'Gallery' } } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    // Well past the old 32 KB body limit.
    expect(JSON.stringify(files).length).toBeGreaterThan(32 * 1024);
    const response = await preparePage(fixture.app, fixture.directory, 'call_1', files);
    expect(response.body.results.filter((result) => result.status === 'ready')).toHaveLength(400);
  });

  it('shows a page\'s images in page order while their files fit the page\'s weight budget', async () => {
    const fixture = await createFixture({ sources: [] });
    const [first, missing, second, third, small] = ['first.png', 'missing.png', 'second.png', 'third.png', 'small.png']
      .map((name) => path.join(fixture.directory, name));
    // 9 MiB each: two fit the 25 MiB budget, the third does not, and nothing after it does.
    for (const file of [first, second, third]) {
      await fs.writeFile(file, PNG);
      await fs.truncate(file, 9 * 1024 * 1024);
    }
    await fs.writeFile(small, PNG);
    const html = [first, missing, second, third, small].map((file) => `<img src="${file}">`).join('');
    const message = {
      id: 'msg_1',
      type: 'assistant',
      content: [{ type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'completed', input: { html, title: 'Photos' } } }],
    };
    fixture.fetchMock.mockImplementation(async () => new Response(JSON.stringify(message), { status: 200, headers: { 'content-type': 'application/json' } }));

    const whole = await preparePage(fixture.app, fixture.directory, 'call_1', [first, missing, second, third, small]);
    expect(whole.body.results).toEqual([
      { source: first, status: 'ready', path: first },
      { source: missing, status: 'missing' },
      { source: second, status: 'ready', path: second },
      { source: third, status: 'too-heavy' },
      { source: small, status: 'too-heavy' },
    ]);

    // The page decides, not the request: asking for the small image alone does not get it past the budget.
    const part = await preparePage(fixture.app, fixture.directory, 'call_1', [small, second]);
    expect(part.body.results).toEqual([
      { source: small, status: 'too-heavy' },
      { source: second, status: 'ready', path: second },
    ]);
  });

  it('refuses a page the message does not hold, and a source its page does not name', async () => {
    const fixture = await createFixture({ sources: [] });
    const onPage = path.join(fixture.directory, 'on-page.png');
    const inText = path.join(fixture.directory, 'in-text.png');
    await Promise.all([onPage, inText].map((file) => fs.writeFile(file, PNG)));
    const message = {
      id: 'msg_1',
      type: 'assistant',
      content: [
        { type: 'text', text: `![in text](${inText})` },
        { type: 'tool', name: 'openchamber_render', id: 'call_1', state: { status: 'completed', input: { html: `<img src="${onPage}">`, title: 'One' } } },
      ],
    };
    fixture.fetchMock.mockImplementation(async () => new Response(JSON.stringify(message), { status: 200, headers: { 'content-type': 'application/json' } }));

    const page = await preparePage(fixture.app, fixture.directory, 'call_1', [onPage, inText]);
    expect(page.body.results).toEqual([
      { source: onPage, status: 'ready', path: onPage },
      { source: inText, status: 'error' },
    ]);
    await request(fixture.app)
      .post('/api/openchamber/sessions/ses_1/markdown-image-grants')
      .send({ directory: fixture.directory, messageId: 'msg_1', callId: 'call_9', sources: [onPage] })
      .expect(404);
  });

  it('rejects a source that the message does not reference', async () => {
    const fixture = await createFixture({ markdown: 'No image here.' });
    const response = await prepare(fixture.app, fixture.directory, fixture.sources);
    expect(response.body.results).toEqual([{ source: fixture.sources[0], status: 'error' }]);
  });

  it('does not authorize image syntax inside fenced or inline code', async () => {
    const fixture = await createFixture({
      markdown: '```md\n![fenced](FENCED)\n```\n`![inline](INLINE)`',
    });
    const sources = ['FENCED', 'INLINE'];

    const response = await prepare(fixture.app, fixture.directory, sources);

    expect(response.body.results).toEqual(sources.map((source) => ({ source, status: 'error' })));
  });

  it('rejects non-image bytes outside the workspace', async () => {
    const fixture = await createFixture();
    const outsidePath = path.join(fixture.outsideRoot, 'notes.png');
    await fs.writeFile(outsidePath, 'not an image');
    fixture.fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'msg_1',
      type: 'assistant',
      content: [{ type: 'text', text: `![outside](${outsidePath})` }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const response = await prepare(fixture.app, fixture.directory, [outsidePath]);
    expect(response.body.results).toEqual([{ source: outsidePath, status: 'error' }]);
  });

  it('rejects non-image bytes and symlink escapes per source', async () => {
    const fixture = await createFixture({ sources: ['invalid.png', 'linked.png'] });
    await fs.writeFile(path.join(fixture.directory, 'invalid.png'), 'not an image');
    await fs.writeFile(path.join(fixture.root, 'outside.png'), PNG);
    await fs.symlink(path.join(fixture.root, 'outside.png'), path.join(fixture.directory, 'linked.png'));

    const response = await prepare(fixture.app, fixture.directory, fixture.sources);
    expect(response.body.results).toEqual([
      { source: 'invalid.png', status: 'error' },
      { source: 'linked.png', status: 'error' },
    ]);
  });

  it('authorizes AGY generate_image, Codex imageView and markdown images for native sessions across pages, and rejects unauthorized paths', async () => {
    const loadMessages = vi.fn();
    const fixture = await createFixture({ sources: [], nativeAgentsRuntime: { loadMessages } });
    const generatedOutside = path.join(fixture.outsideRoot, 'hero.png');
    const generatedWorkspace = path.join(fixture.directory, 'inside.png');
    const viewedShot = path.join(fixture.outsideRoot, 'codex-shot.png');
    const plainReadImg = path.join(fixture.outsideRoot, 'plain-read.png');
    const runningImg = path.join(fixture.outsideRoot, 'running.png');
    const unreferencedImg = path.join(fixture.outsideRoot, 'secret.png');
    await Promise.all([
      generatedOutside, generatedWorkspace, viewedShot, plainReadImg, runningImg, unreferencedImg,
    ].map((file) => fs.writeFile(file, PNG)));

    const nativeSessionId = 'nag_11111111-1111-4111-8111-111111111111';
    const messageId = 'nag_a_target';
    loadMessages
      .mockResolvedValueOnce({
        records: [{ info: { id: 'nag_a_newer', role: 'assistant' }, parts: [] }],
        cursor: 'page-2',
        complete: false,
      })
      .mockResolvedValueOnce({
        records: [{
          info: { id: messageId, role: 'assistant' },
          parts: [
            {
              id: 'p1', callID: 'c1', type: 'tool', tool: 'generate_image',
              state: {
                status: 'completed',
                input: { ImageName: 'hero' },
                output: `Created At: now\nGenerated image is saved at ${generatedOutside}.\nGenerated image is saved at ${generatedWorkspace}`,
                metadata: {},
              },
            },
            {
              id: 'p2', callID: 'c2', type: 'tool', tool: 'generate_image',
              state: {
                status: 'running',
                input: { ImageName: 'pending' },
                metadata: {},
              },
            },
            {
              id: 'p3', callID: 'c3', type: 'tool', tool: 'read',
              state: {
                status: 'completed',
                input: { filePath: viewedShot },
                output: '',
                metadata: { nativeImageView: true },
              },
            },
            {
              id: 'p4', callID: 'c4', type: 'tool', tool: 'read',
              state: {
                status: 'completed',
                input: { filePath: plainReadImg },
                output: 'binary',
                metadata: {},
              },
            },
          ],
        }],
        cursor: null,
        complete: true,
      });

    const response = await request(fixture.app)
      .post(`/api/openchamber/sessions/${nativeSessionId}/markdown-image-grants`)
      .send({
        directory: fixture.directory,
        messageId,
        sources: [generatedOutside, generatedWorkspace, viewedShot, plainReadImg, runningImg, unreferencedImg],
      })
      .expect(200);

    expect(fixture.fetchMock).not.toHaveBeenCalled();
    expect(loadMessages).toHaveBeenCalledTimes(2);
    expect(loadMessages).toHaveBeenNthCalledWith(1, nativeSessionId, fixture.directory, { limit: 200 });
    expect(loadMessages).toHaveBeenNthCalledWith(2, nativeSessionId, fixture.directory, { limit: 200, before: 'page-2' });

    const canonicalOutside = await fs.realpath(generatedOutside);
    const canonicalViewed = await fs.realpath(viewedShot);
    expect(response.body.results).toEqual([
      expect.objectContaining({ source: generatedOutside, status: 'ready', path: canonicalOutside, outsideFileGrant: expect.any(String) }),
      { source: generatedWorkspace, status: 'ready', path: generatedWorkspace },
      expect.objectContaining({ source: viewedShot, status: 'ready', path: canonicalViewed, outsideFileGrant: expect.any(String) }),
      { source: plainReadImg, status: 'error' },
      { source: runningImg, status: 'error' },
      { source: unreferencedImg, status: 'error' },
    ]);

    loadMessages.mockRejectedValueOnce(sessionNotFoundError(nativeSessionId));
    await request(fixture.app)
      .post(`/api/openchamber/sessions/${nativeSessionId}/markdown-image-grants`)
      .send({ directory: fixture.directory, messageId: 'missing', sources: [generatedWorkspace] })
      .expect(404);
  });

  it('rejects cross-directory Codex sessions with 404 and malformed native session IDs with 400', async () => {
    const getSession = vi.fn();
    const loadMessages = vi.fn();
    const fixture = await createFixture({ sources: [], nativeAgentsRuntime: { getSession, loadMessages } });
    const otherWorkspace = path.join(fixture.root, 'other-workspace');
    await fs.mkdir(otherWorkspace, { recursive: true });
    const viewedShot = path.join(fixture.outsideRoot, 'cross-dir-shot.png');
    await fs.writeFile(viewedShot, PNG);

    getSession.mockResolvedValueOnce({ directory: otherWorkspace });
    await request(fixture.app)
      .post('/api/openchamber/sessions/ncx_11111111-1111-4111-8111-111111111111/markdown-image-grants')
      .send({ directory: fixture.directory, messageId: 'ncx_a_1', sources: [viewedShot] })
      .expect(404);
    expect(loadMessages).not.toHaveBeenCalled();

    getSession.mockRejectedValueOnce(invalidRequestError('Invalid native session ID'));
    await request(fixture.app)
      .post('/api/openchamber/sessions/nag_bad/markdown-image-grants')
      .send({ directory: fixture.directory, messageId: 'nag_a_1', sources: [viewedShot] })
      .expect(400);
  });
});
