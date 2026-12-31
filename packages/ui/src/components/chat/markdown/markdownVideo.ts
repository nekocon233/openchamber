import React from 'react';
import type { Element } from 'hast';
import { rawFileParameters } from './fileDownloadLink';

const VIDEO_FILE_RE = /\.(?:mp4|m4v|mov|webm)$/i;
const AUDIO_FILE_RE = /\.(?:mp3|m4a|aac|wav|flac|ogg|oga|opus|weba)$/i;
const GITHUB_ASSET_RE = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/i;
export const hasMarkdownMediaCredentials = (source: string): boolean => /[?&]oc_(?:url|client)_token=/i.test(source);
export const markdownMediaCopySource = (source: string): string => hasMarkdownMediaCredentials(source) ? '' : source;

export const markdownMediaFilename = (source: string, alt = ''): string => {
  if (/^data:/i.test(source)) return alt.trim() || `image.${/^data:image\/([^;,]+)/i.exec(source)?.[1]?.replace('jpeg', 'jpg') ?? 'png'}`;
  const raw = rawFileParameters(source);
  if (raw) {
    const path = raw.get('path') ?? '';
    const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) || /^[a-z]:/i.test(raw.get('directory') ?? '');
    return path.split(windows ? /[\\/]/ : '/').at(-1) || alt;
  }
  const name = source.split(/[?#]/, 1)[0]?.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? alt;
  try { return decodeURIComponent(name); } catch { return name; }
};

const isVideoFileName = (name: string): boolean => VIDEO_FILE_RE.test(name.trim());
const isAudioFileName = (name: string): boolean => AUDIO_FILE_RE.test(name.trim());

export const isVideoSource = (source: string, name = ''): boolean => (
  isVideoFileName(name) || isVideoFileName(markdownMediaFilename(source))
);

export const isAudioSource = (source: string, name = ''): boolean => (
  isAudioFileName(name) || isAudioFileName(markdownMediaFilename(source))
);

export const isBareVideoUrl = (url: string): boolean => (
  /^https?:\/\//i.test(url) && (GITHUB_ASSET_RE.test(url) || isVideoSource(url))
);

type MediaSourceNodeProps = {
  src?: string;
  children?: React.ReactNode;
  node?: Element;
  'data-oc-media-source'?: string;
};

export function extractMarkdownMediaSources(
  props: MediaSourceNodeProps,
  sourceComponents: readonly unknown[] = [],
): string[] {
  const direct = props['data-oc-media-source'] ?? props.src ?? '';
  if (direct === 'streamdown:incomplete-image') return [];
  if (direct) return [direct];
  const sources: string[] = [];
  React.Children.forEach(props.children, (child) => {
    if (!React.isValidElement<React.ComponentProps<'source'> & MediaSourceNodeProps>(child)) return;
    if (child.type !== 'source' && !sourceComponents.includes(child.type) && child.props.node?.tagName !== 'source') return;
    if (child.props.media && typeof window !== 'undefined' && !window.matchMedia(child.props.media).matches) return;
    const src = child.props['data-oc-media-source'] ?? child.props.src ?? '';
    if (src && src !== 'streamdown:incomplete-image') sources.push(src);
  });
  return sources;
}
