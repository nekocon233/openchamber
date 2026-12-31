import { constants as fsConstants } from 'node:fs';
import type fs from 'node:fs/promises';
import type nodePath from 'node:path';

export interface LocalImageInspectionOptions {
  source: string;
  directory: string | null | undefined;
  requestedDirectory?: string | undefined;
  fsPromises: Pick<typeof fs, 'realpath' | 'open'>;
  path: Pick<typeof nodePath, 'relative' | 'isAbsolute'> & {
    resolve(...paths: (string | null | undefined)[]): string;
  };
}

export type LocalImageInspection =
  | { status: 'error' | 'missing' }
  | { status: 'ready'; path: string; outsideWorkspace: boolean; size: number };

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 1024 * 1024 * 1024;
const VIDEO_EXTENSION_RE = /\.(?:mp4|m4v|mov|webm)$/i;
const AUDIO_EXTENSION_RE = /\.(?:mp3|m4a|aac|wav|flac|ogg|oga|opus|weba)$/i;

type MediaKind = 'image' | 'video' | 'audio';

const mediaKind = (filePath: string): MediaKind => {
  if (VIDEO_EXTENSION_RE.test(filePath)) return 'video';
  if (AUDIO_EXTENSION_RE.test(filePath)) return 'audio';
  return 'image';
};

const audioExtension = (filePath: string) => AUDIO_EXTENSION_RE.exec(filePath)?.[0]?.toLowerCase() ?? '';

const audioFamily = (filePath: string) => {
  const ext = audioExtension(filePath);
  return ext === '.ogg' || ext === '.oga' || ext === '.opus' ? '.ogg' : ext;
};

const isWithin = (target: string, root: string, path: LocalImageInspectionOptions['path']) => {
  const relative = path.relative(root, target);
  return relative === '' || (!/^\.\.(?:[\\/]|$)/.test(relative) && !path.isAbsolute(relative));
};

const RAW_FILE_PREFIX = '/api/fs/raw?';

export const rawFileParameters = (source: string): URLSearchParams | null => (
  source.startsWith(RAW_FILE_PREFIX)
    ? new URLSearchParams(source.slice(RAW_FILE_PREFIX.length).split('#', 1)[0])
    : null
);

const parseFileSource = (source: string) => {
  if (/^file:\/\//i.test(source)) {
    try {
      const url = new URL(source);
      if (url.protocol !== 'file:' || (url.host && url.host !== 'localhost')) return '';
      const pathname = decodeURIComponent(url.pathname);
      return /^\/[A-Za-z]:\//.test(pathname) ? pathname.slice(1) : pathname;
    } catch {
      return '';
    }
  }
  const pathname = source.split(/[?#]/, 1)[0] || '';
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
};

const hasImageSignature = (bytes: Buffer) => {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes.subarray(1, 4).toString('ascii') === 'PNG'
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return true;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  const header = bytes.subarray(0, 12).toString('ascii');
  return header.startsWith('GIF87a')
    || header.startsWith('GIF89a')
    || (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP');
};

const hasVideoSignature = (bytes: Buffer) => (bytes.length >= 8 && bytes.subarray(4, 8).toString('ascii') === 'ftyp')
  || (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3);

const hasId3Header = (bytes: Buffer) => {
  if (bytes.length < 10) return false;
  const vMajor = bytes[3];
  const vMinor = bytes[4];
  const flags = bytes[5];
  const s0 = bytes[6];
  const s1 = bytes[7];
  const s2 = bytes[8];
  const s3 = bytes[9];
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return false;
  if (vMajor !== 2 && vMajor !== 3 && vMajor !== 4) return false;
  if (vMinor === undefined || vMinor === 0xff || flags === undefined) return false;
  const unusedFlagMask = vMajor === 2 ? 0x3f : vMajor === 3 ? 0x1f : 0x0f;
  if ((flags & unusedFlagMask) !== 0) return false;
  return s0 !== undefined && (s0 & 0x80) === 0
    && s1 !== undefined && (s1 & 0x80) === 0
    && s2 !== undefined && (s2 & 0x80) === 0
    && s3 !== undefined && (s3 & 0x80) === 0;
};

const hasMpegAudioFrameSync = (bytes: Buffer) => {
  if (bytes.length < 4) return false;
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  return b0 === 0xff
    && b1 !== undefined && b2 !== undefined
    && (b1 & 0xe0) === 0xe0
    && (b1 & 0x18) !== 0x08
    && (b1 & 0x06) === 0x02
    && (b2 & 0xf0) !== 0x00
    && (b2 & 0xf0) !== 0xf0
    && (b2 & 0x0c) !== 0x0c;
};

const hasAdtsFrameSync = (bytes: Buffer) => {
  if (bytes.length < 7) return false;
  const b1 = bytes[1];
  const b2 = bytes[2];
  return bytes[0] === 0xff
    && b1 !== undefined && b2 !== undefined
    && (b1 & 0xf6) === 0xf0
    && ((b2 & 0x3c) >> 2) <= 12;
};

const hasAudioSignature = (bytes: Buffer, filePath: string) => {
  switch (audioExtension(filePath)) {
    case '.wav':
      return bytes.length >= 12
        && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
        && bytes.subarray(8, 12).toString('ascii') === 'WAVE';
    case '.flac':
      return bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'fLaC';
    case '.ogg':
    case '.oga':
    case '.opus':
      return bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'OggS';
    case '.m4a':
      return bytes.length >= 8 && bytes.subarray(4, 8).toString('ascii') === 'ftyp';
    case '.weba':
      return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case '.mp3':
      return hasId3Header(bytes) || hasMpegAudioFrameSync(bytes);
    case '.aac':
      return hasAdtsFrameSync(bytes)
        || (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'ADIF')
        || hasId3Header(bytes);
    default:
      return false;
  }
};

const hasInspectionErrorCode = (value: unknown): value is { code: 'ENOENT' | 'EACCES' | 'EPERM' | 'ELOOP' } => (
  value !== null && typeof value === 'object' && 'code' in value
  && (value.code === 'ENOENT' || value.code === 'EACCES' || value.code === 'EPERM' || value.code === 'ELOOP')
);

export const inspectLocalImage = async ({ source, directory, requestedDirectory, fsPromises, path }: LocalImageInspectionOptions): Promise<LocalImageInspection> => {
  const raw = rawFileParameters(source);
  const parsed = raw ? raw.get('path') : parseFileSource(source);
  if (!parsed || (raw && !directory)) return { status: 'error' };
  const workspaceRoot = path.resolve(directory);
  const sourcePath = path.isAbsolute(parsed) ? parsed : path.resolve(directory, parsed);
  const roots = [workspaceRoot];
  if (raw && requestedDirectory) roots.push(path.resolve(requestedDirectory));
  const resolved = path.resolve(sourcePath);
  const outsideWorkspace = !roots.some(root => isWithin(resolved, root, path));
  if (raw) {
    const hints = raw.getAll('directory');
    if (outsideWorkspace || raw.getAll('path').length !== 1 || hints.length > 1
      || (hints[0] && !roots.includes(path.resolve(hints[0])))) return { status: 'error' };
  }

  try {
    const [canonicalRoot, canonicalPath] = await Promise.all([
      fsPromises.realpath(workspaceRoot),
      fsPromises.realpath(sourcePath),
    ]);
    if (!outsideWorkspace && !isWithin(canonicalPath, canonicalRoot, path)) return { status: 'error' };
    const handle = await fsPromises.open(canonicalPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    try {
      const kind = mediaKind(sourcePath);
      if (kind !== mediaKind(canonicalPath)) return { status: 'error' };
      if (kind === 'audio' && audioFamily(sourcePath) !== audioFamily(canonicalPath)) return { status: 'error' };
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size > (kind === 'image' ? MAX_IMAGE_BYTES : MAX_MEDIA_BYTES)) return { status: 'error' };
      const header = Buffer.alloc(12);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      const slice = header.subarray(0, bytesRead);
      const valid = kind === 'video'
        ? hasVideoSignature(slice)
        : kind === 'audio'
          ? hasAudioSignature(slice, sourcePath) && hasAudioSignature(slice, canonicalPath)
          : hasImageSignature(slice);
      if (!valid) return { status: 'error' };
      return {
        status: 'ready',
        path: outsideWorkspace || raw ? canonicalPath : resolved,
        outsideWorkspace,
        size: stats.size,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (hasInspectionErrorCode(error)) {
      if (error.code === 'ENOENT') return { status: 'missing' };
      return { status: 'error' };
    }
    throw error;
  }
};
