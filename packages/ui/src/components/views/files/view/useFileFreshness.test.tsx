import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import type { FileStatSnapshot } from '../../fileStatChange';
import { useFileFreshness } from './useFileFreshness';

const path = '/repo/big.ts';
const LARGE = 300_000;
const noop = () => {};

let dom: ReturnType<typeof installHookTestDom>;
let root: Root;
let stat: FileStatSnapshot;
let read: () => Promise<{ content: string }>;
let applied: string[];
let reloads: number;

const Harness = ({ filePath = path }: { filePath?: string }) => {
  const [loadedFilePath, setLoadedFilePath] = React.useState<string | null>(filePath);
  const lastLoadedFileContentRef = React.useRef('before');
  const [fixed] = React.useState(() => ({
    draft: { setDraftContent: noop },
    diagram: { diagramSavedXmlRef: { current: '' }, diagramXmlRef: { current: '' } },
    readFile: () => read(),
    readFileStat: async () => stat,
    applyLoadedTextContent: (content: string) => { applied.push(content); return content; },
    setLoadedFilePath: (next: React.SetStateAction<string | null>) => { if (next === null) reloads += 1; setLoadedFilePath(next); },
    t: (key: string) => key,
    refs: {
      activeFileLoadIdRef: { current: 0 }, lastLoadedFileRevisionRef: { current: 0 }, lastLoadedFileStatRef: { current: null },
      loadingFilePathRef: { current: null }, missingSeenPathRef: { current: null }, pendingPathMoveRef: { current: null },
    },
  }));
  useFileFreshness({
    draft: fixed.draft,
    diagram: fixed.diagram,
    fileDocument: {
      ...fixed.refs, lastLoadedFileContentRef, contentDetectedBinary: false, failedFilePath: null, loadedFilePath,
      setDesktopImageSrc: noop, setFailedFilePath: noop, setFileContent: noop, setFileContentRevision: noop, setFileError: noop,
      setLoadedFileEncoding: noop, setLoadedFilePath: fixed.setLoadedFilePath,
    },
    fileSaving: { applyLoadedTextContent: fixed.applyLoadedTextContent, isDirty: false, readFile: fixed.readFile, readFileStat: fixed.readFileStat },
    scope: { fileScopeRef: { current: 'repo' }, root: '' },
    tabs: { selectedFile: { name: filePath.split('/').pop() ?? 'big.ts', path: filePath, type: 'file' } },
    t: fixed.t,
    visible: true,
    keepsPdfPreview: false,
  });
  return null;
};

const changeOutside = async (size: number, targetPath = path) => {
  stat = { path: targetPath, size, mtimeMs: (stat.mtimeMs ?? 0) + 1000 };
  await act(async () => { jest.advanceTimersByTime(2000); });
};

beforeEach(async () => {
  dom = installHookTestDom();
  stat = { path, size: LARGE, mtimeMs: 1000 };
  applied = [];
  reloads = 0;
  jest.useFakeTimers();
  const { createRoot } = await import('react-dom/client');
  root = createRoot(dom.container);
  await act(async () => root.render(<Harness />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  jest.useRealTimers();
  dom.restore();
});

test('a large text file changed outside is replaced in place', async () => {
  read = async () => ({ content: 'after' });
  await changeOutside(LARGE + 1);
  expect(applied).toEqual(['after']);
  expect(reloads).toBe(0);
});

test('a large file that can no longer be read does not keep its old text on screen', async () => {
  read = async () => { throw new Error('denied'); };
  await changeOutside(LARGE + 1);
  expect(applied).toEqual([]);
  expect(reloads).toBe(1);
});

test('a small file waits for the next read after one fails', async () => {
  read = async () => { throw new Error('denied'); };
  await changeOutside(10);
  expect(reloads).toBe(0);
  read = async () => ({ content: 'after' });
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(applied).toEqual(['after']);
});

test('a 20 MB text file changed outside is replaced in place', async () => {
  read = async () => ({ content: 'after-20mb' });
  await changeOutside(20 * 1024 * 1024);
  expect(applied).toEqual(['after-20mb']);
  expect(reloads).toBe(0);
});

test('a CSV that grows past the 10 MB editable table limit reloads into the binary view instead of polling text', async () => {
  const csvPath = '/repo/big.csv';
  stat = { path: csvPath, size: 1024, mtimeMs: 1000 };
  await act(async () => root.render(<Harness key={csvPath} filePath={csvPath} />));
  let reads = 0;
  read = async () => {
    reads += 1;
    return { content: 'a,b\n1,2\n' };
  };
  await changeOutside(12 * 1024 * 1024, csvPath);
  expect(reads).toBe(0);
  expect(applied).toEqual([]);
  expect(reloads).toBe(1);
});
