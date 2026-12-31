import { describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { inspectLocalImage } from './inspect-image.js';

const inspectWithFailure = (error) => inspectLocalImage({
  source: 'image.png',
  directory: path.resolve('workspace'),
  fsPromises: {
    realpath: vi.fn().mockRejectedValue(error),
    open: vi.fn(),
  },
  path,
});

describe('local image inspection failures', () => {
  it.each([
    ['ENOENT', 'missing'],
    ['EACCES', 'error'],
    ['EPERM', 'error'],
    ['ELOOP', 'error'],
  ])('returns %s as %s', async (code, status) => {
    const error = Object.assign(new Error('File unavailable'), { code });
    await expect(inspectWithFailure(error)).resolves.toEqual({ status });
  });

  it.each([
    new Error('Unexpected failure'),
    Object.assign(new Error('I/O failure'), { code: 'EIO' }),
    null,
    undefined,
    'failure',
    42,
  ])('propagates an unrecognized failure unchanged: %s', async (error) => {
    await expect(inspectWithFailure(error)).rejects.toBe(error);
  });
});

describe('local image location', () => {
  it('counts a name that starts with two dots as inside the workspace, and a parent as outside', async () => {
    const directory = path.resolve('workspace');
    const inspect = (source) => inspectLocalImage({
      source,
      directory,
      fsPromises: {
        realpath: async (target) => target,
        open: async () => ({ stat: async () => ({ isFile: () => true, size: 8 }), read: async (buffer) => {
          const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
          bytes.copy(buffer);
          return { bytesRead: bytes.length, buffer };
        }, close: async () => undefined }),
      },
      path,
    });
    expect(await inspect('..shots/a.png')).toMatchObject({ status: 'ready', outsideWorkspace: false });
    expect(await inspect('../a.png')).toMatchObject({ status: 'ready', outsideWorkspace: true });
  });
});

describe('local audio inspection', () => {
  const inspectWithHeader = (source, header, { canonical = source, size = header.length } = {}) => {
    const directory = path.resolve('workspace');
    return inspectLocalImage({
      source,
      directory,
      fsPromises: {
        realpath: async (target) => target === directory ? directory : path.resolve(directory, canonical),
        open: async () => ({
          stat: async () => ({ isFile: () => true, size }),
          read: async (buffer) => {
            header.copy(buffer, 0, 0, Math.min(header.length, buffer.length));
            return { bytesRead: Math.min(header.length, buffer.length), buffer };
          },
          close: async () => undefined,
        }),
      },
      path,
    });
  };

  it.each([
    ['Voices.wav', Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45])],
    ['Voices.mp3', Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23])],
    ['frame.mp3', Buffer.from([0xff, 0xfb, 0x90, 0x00])],
    ['voice.flac', Buffer.from('fLaC\0\0\0\x22', 'latin1')],
    ['voice.ogg', Buffer.from('OggS\0\x02', 'latin1')],
    ['voice.oga', Buffer.from('OggS\0\x02', 'latin1')],
    ['voice.opus', Buffer.from('OggS\0\x02', 'latin1')],
    ['voice.m4a', Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])],
    ['voice.weba', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00])],
    ['voice.aac', Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc])],
    ['adif.aac', Buffer.from('ADIF\0\0\0\0', 'latin1')],
  ])('accepts valid %s signature', async (name, header) => {
    await expect(inspectWithHeader(name, header)).resolves.toMatchObject({ status: 'ready', outsideWorkspace: false });
  });

  it('rejects spoofed bytes and cross-kind or cross-container symlinks', async () => {
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);
    const webp = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const ogg = Buffer.from('OggS\0\x02', 'latin1');
    const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const id3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23]);

    await expect(inspectWithHeader('fake.wav', webp)).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('fake.mp3', wav)).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('notes.mp3', Buffer.from('ID3-notes-not-audio', 'ascii'))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('notes.aac', Buffer.from('ID3-notes-not-audio', 'ascii'))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('bad-flags.mp3', Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('bad-size.mp3', Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('utf16.mp3', Buffer.from([0xff, 0xfe, 0x23, 0x00, 0x68, 0x00]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('utf16-text.mp3', Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('bad-mpeg.mp3', Buffer.from([0xff, 0xf1, 0x50, 0x80]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('bad-adts.aac', Buffer.from([0xff, 0xf1, 0xfc, 0x00, 0x00, 0x1f, 0xfc]))).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('alias.mp3', wav, { canonical: 'real.wav' })).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('alias.mp3', id3, { canonical: 'real.aac' })).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('shot.png', wav, { canonical: 'real.wav' })).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('clip.mp4', mp4, { canonical: 'real.m4a' })).resolves.toEqual({ status: 'error' });
    await expect(inspectWithHeader('alias.oga', ogg, { canonical: 'real.ogg' })).resolves.toMatchObject({ status: 'ready' });
  });
});
