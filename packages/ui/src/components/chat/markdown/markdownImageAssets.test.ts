import { describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { ASSET_READ_TIMEOUT_MS, AssetTimeoutError } from '@/lib/runtime-asset';

let requestCount = 0;
let requestPaths: string[] = [];
type GrantBody = { callId?: string; sources: string[] };
let lastGrantBody: GrantBody | null = null;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);
const fetchFixture = async (path: string, init?: RequestInit & { query?: Record<string, unknown> }) => {
  requestPaths.push(path);
  if (path === '/api/fs/stat') {
    return new Response(JSON.stringify({ isFile: true, path: init?.query?.path, size: PNG.byteLength }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (path === '/api/fs/raw') {
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
  }
  requestCount += 1;
  const body = JSON.parse(String(init?.body)) as GrantBody;
  lastGrantBody = body;
  return new Response(JSON.stringify({
    results: body.sources.map((source) => ({ source, status: 'ready', path: `/repo/${source}` })),
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const runtimeFetch = spyOn({ fetchFixture }, 'fetchFixture');
const resolver = {
  api: () => '',
  authenticatedAsset: (path: string, query: Record<string, string | undefined>) => {
    const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
    return `${path}?${params}`;
  },
};

mock.module('@/lib/runtime-fetch', () => ({ runtimeFetch }));
mock.module('@/lib/runtime-url', () => ({ getRuntimeUrlResolver: () => resolver, configureRuntimeUrlResolver: () => {} }));

class TestFileReader {
  result: string | ArrayBuffer | null = null;
  error: DOMException | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
      this.onload?.();
    }).catch((error) => {
      this.error = error as DOMException;
      this.onerror?.();
    });
  }
}

globalThis.FileReader = TestFileReader as unknown as typeof FileReader;

const {
  getPreparedMarkdownImageUrl,
  loadMessageImageBlob,
  prepareLocalMarkdownImages,
  resolveWorkspaceMarkdownImageSource,
} = await import('./markdownImageAssets');

describe('Markdown image asset preparation', () => {
  test('names the page whose images it prepares, apart from the same images in text', async () => {
    requestCount = 0;
    const request = { sources: ['poster.png'], directory: '/repo', sessionId: 'ses_page', messageId: 'msg_page', signal: new AbortController().signal };

    await prepareLocalMarkdownImages({ ...request, callId: 'call_1' });
    expect(lastGrantBody).toMatchObject({ callId: 'call_1', sources: ['poster.png'] });
    await prepareLocalMarkdownImages(request);

    expect(requestCount).toBe(2);
  });

  test('reuses preparation for one thousand messages after virtualized remounts', async () => {
    requestCount = 0;
    const requests = Array.from({ length: 1000 }, (_, index) => ({
      sources: [`${index}.png`],
      directory: '/repo',
      sessionId: 'ses_long',
      messageId: `msg_${index}`,
      signal: new AbortController().signal,
    }));

    for (const request of requests) await prepareLocalMarkdownImages(request);
    for (const request of requests) await prepareLocalMarkdownImages(request);

    expect(requestCount).toBe(1000);
  });

  test('reuses the existing authenticated raw-file asset URL', () => {
    const url = getPreparedMarkdownImageUrl({
      status: 'ready',
      path: '/tmp/opencode/image.png',
      outsideFileGrant: 'grant-1',
    }, '/repo');

    expect(url).toContain('/api/fs/raw?');
    expect(url).toContain('path=%2Ftmp%2Fopencode%2Fimage.png');
    expect(url).toContain('outsideFileGrant=grant-1');
  });

  test('an older server can resolve a missing raw route only through a verified workspace image', async () => {
    const source = '/api/fs/raw?path=/repo/Overview.png&directory=/repo&download=true';
    const request = { source, directory: '/repo', sessionId: 'ncv_1', messageId: 'ncv_m_legacy', signal: new AbortController().signal };
    runtimeFetch.mockResolvedValueOnce(Response.json({ results: [{ source, status: 'missing' }] }));
    const blob = await loadMessageImageBlob(request);
    expect(blob.type).toBe('image/png');
    expect(runtimeFetch.mock.calls.at(-1)?.[1]?.query).toEqual({ path: '/repo/Overview.png', directory: '/repo' });
  });

  test('a rejected or omitted raw image never falls back to filesystem reads', async () => {
    const source = '/api/fs/raw?path=/repo/Overview.png';
    for (const results of [[{ source, status: 'error' }], []]) {
      runtimeFetch.mockResolvedValueOnce(Response.json({ results }));
      requestPaths = [];
      await expect(loadMessageImageBlob({
        source, directory: '/repo', sessionId: 'ses_1', messageId: 'denied-' + results.length, signal: new AbortController().signal,
      })).rejects.toThrow();
      expect(requestPaths).toEqual([]);
    }
  });

  test('raw links cannot redirect a workspace read through another directory, a parent or a symlink', async () => {
    const signal = new AbortController().signal;
    requestPaths = [];
    for (const query of ['path=one.png&directory=/other', 'path=/other/a.png&allowOutsideWorkspace=true', 'path=/repo/../other/a.png', 'path=a.png&path=b.png']) {
      await expect(resolveWorkspaceMarkdownImageSource('/api/fs/raw?' + query, '/repo', signal)).rejects.toThrow();
    }
    expect(requestPaths).toEqual([]);
    runtimeFetch.mockResolvedValueOnce(Response.json({ isFile: true, path: '/other/escaped.png', size: PNG.length }));
    runtimeFetch.mockResolvedValueOnce(Response.json({ results: [{ isDirectory: true, path: '/repo', realPath: '/repo' }] }));
    await expect(resolveWorkspaceMarkdownImageSource('/api/fs/raw?path=link.png', '/repo', signal)).rejects.toThrow();
    expect(requestPaths).toEqual([]);
  });

  test('a POSIX path sharing the workspace name before a backslash is still outside', async () => {
    runtimeFetch.mockResolvedValueOnce(Response.json({ isFile: true, path: '/repo\\escape.png', size: PNG.length }));
    requestPaths = [];
    await expect(resolveWorkspaceMarkdownImageSource('/api/fs/raw?path=link.png', '/repo', new AbortController().signal)).rejects.toThrow();
    expect(requestPaths.includes('/api/fs/raw')).toBe(false);
  });

  test('keeps literal backslashes and spaces in a POSIX image filename', async () => {
    const path = '/repo/ a\\b.png';
    const source = '/api/fs/raw?directory=/repo&path=' + encodeURIComponent(path);
    await resolveWorkspaceMarkdownImageSource(source, '/repo', new AbortController().signal);
    expect(runtimeFetch.mock.calls.at(-1)?.[1]?.query).toEqual({ path, directory: '/repo' });
  });

  test('accepts a canonical image under a verified alias for the session directory', async () => {
    const path = '/real/image.png';
    runtimeFetch.mockResolvedValueOnce(Response.json({ isFile: true, path, size: PNG.length }));
    runtimeFetch.mockResolvedValueOnce(Response.json({ results: [{ isDirectory: true, path: '/alias', realPath: '/real' }] }));
    await resolveWorkspaceMarkdownImageSource('/api/fs/raw?path=/alias/image.png&directory=/alias', '/alias', new AbortController().signal);
    expect(runtimeFetch.mock.calls.at(-1)?.[1]?.query).toEqual({ path, directory: '/alias' });
  });

  test('reads the raw link path once through the workspace bridge', async () => {
    const path = '/repo/分镜 #1 & 2+%20.png';
    requestPaths = [];
    const source = '/api/fs/raw?directory=/repo&path=' + encodeURIComponent(path);
    const url = await resolveWorkspaceMarkdownImageSource(source, '/repo', new AbortController().signal);
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    expect(requestPaths).toEqual(['/api/fs/stat', '/api/fs/raw']);
    expect(runtimeFetch.mock.calls.at(-1)?.[1]?.query).toEqual({ path, directory: '/repo' });
  });

  test('loads a workspace image through the local filesystem bridge', async () => {
    requestPaths = [];

    const url = await resolveWorkspaceMarkdownImageSource(
      'screens/image.png',
      '/repo',
      new AbortController().signal,
    );

    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    expect(requestPaths).toEqual(['/api/fs/stat', '/api/fs/raw']);
  });

  test('times out stalled grant and raw image requests at 30 seconds and allows a clean retry', async () => {
    jest.useFakeTimers();
    try {
      let grantAborted = false;
      runtimeFetch.mockImplementationOnce((_path, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          grantAborted = true;
          reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }));
      const grantPromise = prepareLocalMarkdownImages({
        sources: ['stalled-grant.png'],
        directory: '/repo',
        sessionId: 'ses_timeout',
        messageId: 'msg_timeout_grant',
        signal: new AbortController().signal,
      });
      jest.advanceTimersByTime(ASSET_READ_TIMEOUT_MS);
      await expect(grantPromise).rejects.toBeInstanceOf(AssetTimeoutError);
      expect(grantAborted).toBe(true);

      // Timed-out grant is never cached, so a subsequent retry succeeds.
      const retried = await prepareLocalMarkdownImages({
        sources: ['stalled-grant.png'],
        directory: '/repo',
        sessionId: 'ses_timeout',
        messageId: 'msg_timeout_grant',
        signal: new AbortController().signal,
      });
      expect(retried.get('stalled-grant.png')).toMatchObject({ status: 'ready', path: '/repo/stalled-grant.png' });

      // A stalled /api/fs/raw read also times out at 30 seconds and recovers on retry.
      let rawAborted = false;
      runtimeFetch.mockImplementationOnce((_path, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          rawAborted = true;
          reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }));
      const blobPromise = loadMessageImageBlob({
        source: 'stalled-grant.png',
        directory: '/repo',
        sessionId: 'ses_timeout',
        messageId: 'msg_timeout_grant',
        signal: new AbortController().signal,
      });
      await Promise.resolve();
      jest.advanceTimersByTime(ASSET_READ_TIMEOUT_MS);
      await expect(blobPromise).rejects.toBeInstanceOf(AssetTimeoutError);
      expect(rawAborted).toBe(true);

      const retriedBlob = await loadMessageImageBlob({
        source: 'stalled-grant.png',
        directory: '/repo',
        sessionId: 'ses_timeout',
        messageId: 'msg_timeout_grant',
        signal: new AbortController().signal,
      });
      expect(retriedBlob.type).toBe('image/png');
    } finally {
      jest.useRealTimers();
    }
  });
});
