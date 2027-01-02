import React from 'react';
import type { Element } from 'hast';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/lib/i18n';
import { useOpenChatLink } from '../useOpenChatLink';
import { MarkdownPresentationContext } from './MarkdownPresentationContext';
import { cn } from '@/lib/utils';
import { refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { runtimeAssetsNeedFetch } from '@/lib/runtime-asset';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { startFileDownload } from '@/lib/fileDownloadManager';
import { MAX_BUFFERED_ASSET_BYTES } from '@/lib/fileOpenLimits';
import { formatArtifactSize } from '@/components/views/files/previews/artifactMeta';
import { projectUploadHostUrl } from '@/components/references/projectUploadHost';
import { saveFile } from '../message/parts/saveFile';
import { MarkdownMediaLinkContext, useMarkdownMedia, VideoPreviewLimit, type MarkdownMediaOwner } from './markdown-media-context';
import { useSavedImageSize, type ImageSize } from '@/hooks/useSavedImageSize';
import { extractMarkdownMediaSources, isAudioSource, isBareVideoUrl, isVideoSource, hasMarkdownMediaCredentials as hasCredentials, markdownMediaCopySource as copySource, markdownMediaFilename as filename } from './markdownVideo';

type NodeProps = { node?: Element; 'data-oc-media-source'?: string };
type ImageProps = React.ComponentProps<'img'> & NodeProps;
type VideoProps = React.ComponentProps<'video'> & NodeProps;
type AudioProps = React.ComponentProps<'audio'> & NodeProps;
type PlayableMediaKind = 'video' | 'audio';
const remoteSource = (source: string) => /^(?:https?:)?\/\//i.test(source);
const imageFile = (source: string) => /^data:image\//i.test(source) || /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i.test(filename(source));
const incomplete = (source: string) => source === 'streamdown:incomplete-image';
const originalSource = (props: NodeProps, src?: string): string => props['data-oc-media-source'] ?? src ?? '';

type RowContext = { report: (id: string, size: ImageSize | null) => void; ready: boolean };
const ImageRowContext = React.createContext<RowContext | null>(null);

const scrollParent = (element: HTMLElement): HTMLElement | null => {
  const view = element.ownerDocument.defaultView;
  for (let node = element.parentElement; node && view; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(view.getComputedStyle(node).overflowY)) return node;
  }
  return null;
};

function useNearMedia(enabled: boolean, inScroller = false) {
  const ref = React.useRef<HTMLElement | null>(null);
  const setRef = React.useCallback((node: HTMLElement | null) => { ref.current = node; }, []);
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    if (!enabled || !ref.current) return;
    const Observer = ref.current.ownerDocument.defaultView?.IntersectionObserver;
    if (!Observer) { setNear(true); return; }
    const observer = new Observer((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, inScroller ? { root: scrollParent(ref.current), rootMargin: '100% 0px' } : { rootMargin: '200px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [enabled, inScroller]);
  return { ref, setRef, near: !enabled || near };
}

function useMediaMatches(query: string | undefined): boolean {
  const subscribe = React.useCallback((onChange: () => void) => {
    if (!query) return () => {};
    const list = window.matchMedia(query);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return React.useSyncExternalStore(
    subscribe,
    () => !query || window.matchMedia(query).matches,
    () => true,
  );
}

const PictureNearContext = React.createContext<boolean | null>(null);

type MediaLabelState = 'loading' | 'failed';

function MediaLabel({ source, name, title, linked, state, media }: { source: string; name: string; title?: string; linked: boolean; state?: MediaLabelState; media?: PlayableMediaKind }) {
  const { t } = useI18n();
  const presentation = React.useContext(MarkdownPresentationContext);
  const mediaContext = useMarkdownMedia();
  const openChatLink = useOpenChatLink(presentation?.directory ?? mediaContext?.owner?.options.directory ?? '');
  const iconName = media === 'video'
    ? 'file-video'
    : media === 'audio'
      ? 'file-music'
      : state === 'failed'
        ? 'error-warning'
        : 'file-image';
  const label = (
    <span
      title={state === 'failed' ? t(media ? 'filesView.error.previewUnavailable' : 'common.image.loadFailed') : title}
      data-oc-media-source={copySource(source)}
      data-oc-media-label="true"
      data-oc-media-state={state}
      className="inline-flex items-center gap-1 align-text-bottom text-muted-foreground"
    >
      {state === 'loading'
        ? <Spinner className="size-3.5" aria-hidden />
        : <Icon name={iconName} className={cn('size-3.5 shrink-0', media && state === 'failed' && 'text-[var(--status-error-text)]')} />}
      {name}
    </span>
  );
  if (!remoteSource(source) || linked || hasCredentials(source)) return label;
  return <a href={source} className="external-link" target="_blank" rel="noopener noreferrer" onClick={(event) => {
    if (presentation?.purpose || presentation?.disableLinkSafety || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    openChatLink(source);
  }}>{label}</a>;
}

type LoadedSource = {
  owner: NonNullable<ReturnType<typeof useMarkdownMedia>>['owner'];
  signal: AbortSignal;
  source: string;
  url: string;
};
function useMediaSource(source: string, active: boolean, video = false) {
  const context = useMarkdownMedia();
  const owner = context?.owner;
  const [loaded, setLoaded] = React.useState<LoadedSource | null>(null);
  const [failed, setFailed] = React.useState<(LoadedSource & { limit?: VideoPreviewLimit }) | null>(null);
  React.useLayoutEffect(() => {
    // external: https://react.dev/reference/react/Activity Activity can reveal retained DOM without rendering unchanged children first; revoked document URLs must be removed before paint.
    if (video || context?.mode === 'document') {
      setLoaded((current) => current?.signal.aborted ? null : current);
    }
  }, [context?.mode, video]);
  React.useEffect(() => {
    if (!owner || !source || !active) return;
    const signal = owner.controller.signal;
    const playback = video ? new AbortController() : undefined;
    let cancelled = false;
    void owner.resolve(source, video, false, playback?.signal).then((url) => {
      if (!cancelled && !signal.aborted) {
        setFailed(null);
        setLoaded({ owner, signal, source, url });
      }
    }, (error) => {
      if (!cancelled && !signal.aborted) setFailed({ owner, signal, source, url: '', limit: error instanceof VideoPreviewLimit ? error : undefined });
    });
    return () => { cancelled = true; playback?.abort(); };
  }, [owner, source, active, video]);
  const hasFailed = failed?.owner === owner && failed?.source === source && !failed.signal.aborted;
  const retired = (video || context?.mode === 'document') && loaded?.signal.aborted;
  return {
    url: loaded && loaded.owner === owner && loaded.source === source && !retired && !hasFailed ? loaded.url : undefined,
    limit: hasFailed ? failed.limit : undefined,
    failed: hasFailed,
    fail: () => { if (owner) setFailed({ owner, signal: owner.controller.signal, source, url: '' }); },
    retry: async () => {
      if (!owner) throw new Error('Missing media owner');
      const signal = owner.controller.signal;
      const url = await owner.resolve(source, video, true);
      if (!signal.aborted) {
        setFailed(null);
        setLoaded({ owner, signal, source, url });
      }
    },
  };
}

// external: https://tailwindcss.com/docs/preflight#images-are-constrained Tailwind sets image height to auto, overriding the height attribute; numeric dimension pairs supply the aspect ratio.
const documentImageSize = (width: ImageProps['width'], height: ImageProps['height']): React.CSSProperties => {
  const h = height === undefined ? '' : String(height).trim();
  const w = width === undefined ? '' : String(width).trim();
  if (!/^\d+$/.test(h)) return {};
  return /^\d+$/.test(w) && Number(h) > 0 ? { aspectRatio: `${w}/${h}` } : { height: `${h}px` };
};

export function MarkdownImage(props: ImageProps) {
  const source = originalSource(props, props.src);
  const context = useMarkdownMedia();
  const linked = React.useContext(MarkdownMediaLinkContext);
  if (incomplete(source)) return null;
  if (isVideoSource(source, props.alt ?? '') && !(linked && imageFile(source))) {
    if (linked) return <MediaLabel source={source} name={filename(source, props.alt)} title={props.title} linked media="video" />;
    return <MarkdownVideo src={source} title={props.title || props.alt} node={props.node} />;
  }
  if (isAudioSource(source, props.alt ?? '') && !imageFile(source)) {
    if (linked) return <MediaLabel source={source} name={filename(source, props.alt)} title={props.title} linked media="audio" />;
    return <MarkdownAudio src={source} title={props.title || props.alt} node={props.node} />;
  }
  if (!source) return context?.mode === 'document' ? <img alt={props.alt} title={props.title} width={props.width} height={props.height} /> : null;
  if (context?.mode !== 'document' && (remoteSource(source) || linked)) return <MediaLabel source={source} name={filename(source, props.alt)} title={props.title} linked={linked} />;
  return <OwnedImage {...props} source={source} />;
}

function OwnedImage({
  source,
  node: _node,
  src: _src,
  srcSet,
  alt = '',
  title,
  className,
  style,
  width,
  height,
  onLoad,
  onError,
  ...props
}: ImageProps & { source: string }) {
  const context = useMarkdownMedia();
  const linked = React.useContext(MarkdownMediaLinkContext);
  const row = React.useContext(ImageRowContext);
  const rowReport = row?.report;
  const id = React.useId();
  const name = filename(source, alt);
  const assistant = context?.mode === 'assistant';
  const documentMode = context?.mode === 'document';
  const pictureNear = React.useContext(PictureNearContext);
  const { ref, setRef, near: ownNear } = useNearMedia(assistant || documentMode && pictureNear === null, documentMode);
  const near = pictureNear ?? ownNear;
  const owner = context?.owner;
  const gallery = assistant && Boolean(context?.onShowPopup) && !linked;
  React.useEffect(() => owner?.register(source), [owner, source]);
  const active = Boolean(context && near && (!assistant || context.settled));
  const { url, failed, fail } = useMediaSource(source, active);
  const resolvedSet = useResolvedSrcset(srcSet, active);
  const [dimensions, setDimensions] = React.useState<{ url: string; size: ImageSize } | null>(null);
  const drawn = Boolean(url && dimensions?.url === url);
  const saved = useSavedImageSize(documentMode ? null : `${owner?.options.directory ?? ''}\n${source}`, failed);
  const size = drawn ? dimensions?.size : saved.size;
  React.useLayoutEffect(() => {
    rowReport?.(id, size ?? null);
    return () => rowReport?.(id, null);
  }, [rowReport, id, size]);
  React.useEffect(() => {
    const element = ref.current;
    if (!owner || !drawn || !element || !gallery) return;
    return owner.addGallery({ source, filename: name, element, resolve: () => url?.startsWith('data:') ? Promise.resolve(url) : owner.resolve(source, false, true), load: (signal) => owner.load(source, signal) });
  }, [owner, drawn, source, name, ref, gallery, url]);

  const image = url || documentMode ? (
    <img
      {...props}
      ref={documentMode ? setRef : undefined}
      src={url}
      srcSet={resolvedSet}
      alt={alt || name}
      title={title}
      width={width}
      height={height}
      className={cn(documentMode ? className : 'block h-auto max-h-[30rem] w-auto max-w-full object-contain', documentMode ? !url && 'invisible' : !drawn && 'hidden')}
      style={documentMode ? { ...style, ...documentImageSize(width, height) } : { ...style, width: row?.ready ? '100%' : style?.width }}
      data-oc-media-source={copySource(source)}
      data-oc-media-srcset={srcSet}
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onLoad={(event) => {
        const image = event.currentTarget;
        if (url && image.naturalWidth && image.naturalHeight) {
          const natural = { width: image.naturalWidth, height: image.naturalHeight };
          setDimensions({ url, size: natural });
          saved.save(natural);
        }
        onLoad?.(event);
      }}
      onError={(event) => {
        fail();
        onError?.(event);
      }}
    />
  ) : null;
  const ratio = size ? size.width / size.height : 1;
  const rowStyle: React.CSSProperties | undefined = row?.ready && size ? {
    flex: `${ratio} 1 0px`,
    minWidth: `${8 * ratio}rem`,
    maxWidth: `min(${size.width}px, ${30 * ratio}rem)`,
    margin: 0,
  } : !drawn && size ? { width: `min(${size.width}px, ${30 * ratio}rem, 100% - 0.25rem)` } : undefined;
  if (documentMode) {
    return failed ? <MediaLabel source={source} name={name} title={title} linked={linked} state="failed" /> : image;
  }
  const label = <MediaLabel source={source} name={name} title={title} linked={linked} state={failed ? 'failed' : active ? 'loading' : undefined} />;
  return (
    <span
      ref={setRef}
      className={size ? 'inline-block max-w-[min(100%,30rem)] align-top my-1 me-1' : undefined}
      style={rowStyle}
      data-oc-media-source={copySource(source)}
    >
      {!drawn && (size ? (
        <span
          className="block w-full overflow-hidden rounded-lg"
          style={{ aspectRatio: `${size.width} / ${size.height}` }}
        >
          {label}
        </span>
      ) : label)}
      {url && !gallery && image}
      {url && gallery && (
        <Button
          variant="ghost"
          className={cn('block h-auto max-w-full overflow-hidden rounded-lg bg-muted/10 p-0 cursor-zoom-in', !drawn && 'hidden')}
          aria-label={name}
          data-oc-media-gallery="true"
          onClick={(event) => {
            const element = ref.current;
            const showPopup = context?.onShowPopup;
            if (element && showPopup) {
              const trigger = event.currentTarget;
              void owner?.openGallery(element, (popup) => showPopup(popup, trigger)).catch(() => {});
            }
          }}
        >
          {image}
        </Button>
      )}
    </span>
  );
}

function useResolvedSrcset(srcSet: string | undefined, active: boolean): string | undefined {
  const context = useMarkdownMedia();
  const owner = context?.owner;
  const [loaded, setLoaded] = React.useState<{ owner: typeof owner; signal: AbortSignal; source: string; value: string } | null>(null);
  React.useLayoutEffect(() => {
    setLoaded((current) => current?.signal.aborted ? null : current);
  }, []);
  React.useEffect(() => {
    if (!srcSet || !owner || !active || context?.mode !== 'document') return;
    const signal = owner.controller.signal;
    let cancelled = false;
    const candidates = srcSet.split(',').flatMap((part) => {
      const [source, ...descriptor] = part.trim().split(/\s+/);
      return source ? [{ source, descriptor: descriptor.join(' ') }] : [];
    });
    void Promise.all(candidates.map(async ({ source, descriptor }) => {
      const url = await owner.resolve(source);
      return descriptor ? `${url} ${descriptor}` : url;
    })).then((values) => { if (!cancelled && !signal.aborted) setLoaded({ owner, signal, source: srcSet, value: values.join(', ') }); }, () => {});
    return () => { cancelled = true; };
  }, [owner, context?.mode, srcSet, active]);
  return loaded && loaded.owner === owner && !loaded.signal.aborted && loaded.source === srcSet ? loaded.value : undefined;
}

export function MarkdownPicture({ node: _node, children, ...props }: React.ComponentProps<'picture'> & NodeProps) {
  const documentMode = useMarkdownMedia()?.mode === 'document';
  const { setRef, near } = useNearMedia(documentMode, true);
  return <picture {...props} ref={setRef}><PictureNearContext.Provider value={documentMode ? near : null}>{children}</PictureNearContext.Provider></picture>;
}

export function MarkdownSource({ node: _node, srcSet, media, ...props }: React.ComponentProps<'source'> & NodeProps) {
  const context = useMarkdownMedia();
  const pictureNear = React.useContext(PictureNearContext);
  const scheme = context?.documentAssets?.colorScheme;
  const themed = scheme ? media?.replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, (_feature, value: string) => value.toLowerCase() === scheme ? '(min-width: 0px)' : '(max-width: -1px)') : media;
  const matches = useMediaMatches(context?.mode === 'document' ? themed : undefined);
  const resolved = useResolvedSrcset(srcSet, context?.mode === 'document' && pictureNear !== false && matches);
  if (context?.mode !== 'document') return null;
  return <source {...props} srcSet={resolved} media={themed} data-oc-media-srcset={srcSet} data-oc-media-query={media} />;
}

export function MarkdownVideo(props: VideoProps) {
  const sources = extractMarkdownMediaSources(props, [MarkdownSource]);
  if (!sources.length) return null;
  return <VideoPlayer key={JSON.stringify(sources)} sources={sources} {...props} />;
}

export function MarkdownAudio(props: AudioProps) {
  const sources = extractMarkdownMediaSources(props, [MarkdownSource]);
  if (!sources.length) return null;
  return <AudioPlayer key={JSON.stringify(sources)} sources={sources} {...props} />;
}

const mediaDownloadExtension = (kind: PlayableMediaKind, mimeType: string): string => {
  const normalized = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (kind === 'video') {
    return normalized === 'video/webm' ? 'webm' : normalized === 'video/quicktime' ? 'mov' : 'mp4';
  }
  switch (normalized) {
    case 'audio/mpeg': return 'mp3';
    case 'audio/mp4':
    case 'audio/x-m4a': return 'm4a';
    case 'audio/aac': return 'aac';
    case 'audio/wav':
    case 'audio/wave':
    case 'audio/x-wav': return 'wav';
    case 'audio/flac':
    case 'audio/x-flac': return 'flac';
    case 'audio/ogg': return 'ogg';
    case 'audio/webm': return 'weba';
    default: return 'audio';
  }
};

function MediaLimit({ kind, limit, source, owner }: { kind: PlayableMediaKind; limit: VideoPreviewLimit; source: string; owner: MarkdownMediaOwner }) {
  const { t } = useI18n();
  const apis = React.useContext(RuntimeAPIContext);
  const { route, query } = limit.target;
  const name = filename(source);
  const download = () => {
    const signal = owner.controller.signal;
    if (signal.aborted) return;
    if (query) {
      void startFileDownload(apis?.files.downloadFile, query.path, {
        directory: query.directory, allowOutsideWorkspace: query.allowOutsideWorkspace === 'true', outsideFileGrant: query.outsideFileGrant,
      }, t);
      return;
    }
    void startFileDownload(async (_, __, transfer) => {
      await transfer?.beforeTransfer?.();
      signal.throwIfAborted();
      const response = await runtimeFetch(route, { signal: transfer?.signal });
      if (!response.ok) throw new Error(`Download failed (${response.status})`);
      const blob = await response.blob();
      signal.throwIfAborted();
      transfer?.signal?.throwIfAborted();
      const hasExtension = kind === 'video' ? isVideoSource(name) : isAudioSource(name);
      const downloadName = hasExtension ? name : `${name}.${mediaDownloadExtension(kind, blob.type)}`;
      await saveFile(new File([blob], downloadName, { type: blob.type }));
      return { status: 'delegated' };
    }, name, undefined, t);
  };
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-2 align-middle typography-ui text-muted-foreground" data-oc-media-source={copySource(source)}>
      <bdi className="truncate">{name}</bdi>
      {limit.reason === 'size' ? t('filesView.artifact.media.tooLarge', { limit: formatArtifactSize(MAX_BUFFERED_ASSET_BYTES) }) : t('filesView.error.previewUnavailable')}
      <Button type="button" variant="outline" size="sm" onClick={download}>
        <Icon name="download" className="size-4" />
        {t('sidebarFilesTree.menu.download')}
      </Button>
    </span>
  );
}

const pauseOtherAudioElements = (current: HTMLAudioElement) => {
  for (const other of current.ownerDocument.querySelectorAll('audio')) {
    if (other !== current && !other.paused) {
      other.pause();
    }
  }
};

function usePlayableMedia(sources: readonly string[]) {
  const context = useMarkdownMedia();
  const owner = context?.owner;
  const [fallback, setFallback] = React.useState<{ owner: typeof owner; index: number; host?: string; limited?: { limit: VideoPreviewLimit; source: string } }>();
  const current = fallback?.owner === owner ? fallback : undefined;
  const index = current?.index ?? 0;
  const source = current?.host ?? sources[index];
  const linked = React.useContext(MarkdownMediaLinkContext);
  const remote = remoteSource(source);
  const documentMode = context?.mode === 'document';
  const { setRef, near } = useNearMedia(!remote && (context?.mode === 'assistant' || documentMode && runtimeAssetsNeedFetch()), documentMode);
  React.useEffect(() => !remote ? owner?.register(source) : undefined, [owner, source, remote]);
  const active = Boolean(context && !remote && !linked && near && (context.mode !== 'assistant' || context.settled));
  const { url, failed, fail, retry, limit } = useMediaSource(source, active, true);
  const [recovery, setRecovery] = React.useState<{ owner: typeof owner; source: string; url?: string; failed?: boolean; ready?: string } | null>(null);
  const currentRecovery = recovery?.owner === owner && recovery?.source === source ? recovery : null;
  const unavailable = failed || currentRecovery?.failed;
  if (unavailable) {
    const host = documentMode && !context?.documentAssets && !current?.host ? projectUploadHostUrl(source) : null;
    const carried = current?.limited ?? (limit ? { limit, source: host ?? source } : undefined);
    if (host) setFallback({ owner, index, host, limited: carried });
    else if (index + 1 < sources.length) setFallback({ owner, index: index + 1, limited: carried });
  }
  const limited = current?.limited ?? (limit ? { limit, source } : undefined);
  const playback = React.useMemo<{ lastRetry: number; resume: { time: number; playing: boolean } | null }>(() => {
    void owner;
    void source;
    return { lastRetry: 0, resume: null };
  }, [owner, source]);
  const activePlayback = React.useRef(playback);
  activePlayback.current = playback;
  const src = remote ? currentRecovery?.failed ? undefined : currentRecovery?.url ?? source : url;
  const showPlayer = Boolean(src && (remote || context?.mode !== 'assistant' || currentRecovery?.ready === src));

  const handleLoadedMetadata = (element: HTMLMediaElement) => {
    setRecovery({ owner, source, url: currentRecovery?.url, ready: src });
    const saved = playback.resume;
    if (saved) {
      element.currentTime = saved.time;
      if (saved.playing) void element.play().catch(() => {});
      playback.resume = null;
    }
  };

  const handleError = (element: HTMLMediaElement, reload: () => void) => {
    if (remote) {
      const resolver = getRuntimeUrlResolver();
      let candidate: URL;
      let raw: URL;
      try {
        candidate = new URL(source, window.location.href);
        raw = new URL(resolver.api('/api/fs/raw'), window.location.href);
      } catch {
        setRecovery({ owner, source, failed: true });
        return;
      }
      const owned = candidate.origin === raw.origin && candidate.pathname === raw.pathname && candidate.searchParams.has('oc_url_token');
      if (!owned || Date.now() - playback.lastRetry < 10_000) { setRecovery({ owner, source, failed: true }); return; }
      playback.lastRetry = Date.now();
      playback.resume = { time: element.currentTime, playing: !element.paused };
      const signal = owner?.controller.signal;
      candidate.searchParams.delete('oc_url_token');
      void refreshRuntimeUrlAuthToken().then(() => {
        if (signal?.aborted || activePlayback.current !== playback || resolver !== getRuntimeUrlResolver()) return;
        setRecovery({ owner, source, url: resolver.authenticatedAsset('/api/fs/raw', candidate.searchParams) });
      }, () => { if (!signal?.aborted && activePlayback.current === playback) setRecovery({ owner, source, failed: true }); });
      return;
    }
    if (!src || src.startsWith('blob:') || Date.now() - playback.lastRetry < 10_000) { fail(); return; }
    playback.lastRetry = Date.now();
    playback.resume = { time: element.currentTime, playing: !element.paused };
    const signal = owner?.controller.signal;
    void retry().then(() => {
      if (!signal?.aborted && activePlayback.current === playback) reload();
    }, () => { if (!signal?.aborted && activePlayback.current === playback) fail(); });
  };

  return {
    context,
    owner,
    source,
    linked,
    remote,
    setRef,
    active,
    src,
    showPlayer,
    unavailable,
    limited,
    handleLoadedMetadata,
    handleError,
  };
}

function VideoPlayer({ sources, ...props }: VideoProps & { sources: string[] }) {
  const { context, owner, source, linked, remote, setRef, active, src, showPlayer, unavailable, limited, handleLoadedMetadata, handleError } = usePlayableMedia(sources);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const name = props.title || filename(source);
  if (linked) return <MediaLabel source={source} name={name} linked media="video" />;
  if (unavailable && limited && owner) return <MediaLimit kind="video" limit={limited.limit} source={limited.source} owner={owner} />;
  return <span ref={setRef} className="inline-block max-w-full align-top" data-oc-media-source={copySource(source)}>
    {!showPlayer && <MediaLabel source={source} name={name} linked={false} media="video" state={unavailable ? 'failed' : active ? 'loading' : undefined} />}
    {src && <video ref={videoRef} src={src} title={name} controls playsInline hidden={!showPlayer} preload={remote && context?.mode !== 'document' ? 'none' : 'metadata'} className={props.className} data-oc-media-source={copySource(source)}
      onLoadedMetadata={(event) => {
        handleLoadedMetadata(event.currentTarget);
        props.onLoadedMetadata?.(event);
      }} onError={(event) => {
        handleError(event.currentTarget, () => videoRef.current?.load());
      }} />}
  </span>;
}

function AudioPlayer({ sources, ...props }: AudioProps & { sources: string[] }) {
  const { context, owner, source, linked, remote, setRef, active, src, unavailable, limited, handleLoadedMetadata, handleError } = usePlayableMedia(sources);
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const file = filename(source);
  const caption = props.title?.trim() ?? '';
  const name = caption || file;
  const showFile = Boolean(caption && file && caption !== file && isAudioSource(file));
  const showPlayer = Boolean(src && !unavailable);
  if (linked) return <MediaLabel source={source} name={name} linked media="audio" />;
  if (unavailable && limited && owner) return <MediaLimit kind="audio" limit={limited.limit} source={limited.source} owner={owner} />;
  return <span ref={setRef} className={showPlayer ? 'block max-w-full' : 'inline-block max-w-full align-top'} data-oc-media-source={copySource(source)}>
    {!showPlayer && <MediaLabel source={source} name={name} linked={false} media="audio" state={unavailable ? 'failed' : active ? 'loading' : undefined} />}
    {src && (
      <span
        hidden={!showPlayer}
        className={showPlayer ? 'oc-tile rounded-xl my-2 flex w-full max-w-[min(100%,30rem)] flex-col gap-1.5 px-3 py-2' : undefined}
        data-oc-audio-player={showPlayer ? 'true' : undefined}
      >
        {showPlayer ? (
          <span className="flex min-w-0 items-center gap-1.5 typography-meta" title={showFile ? `${caption} · ${file}` : name}>
            <Icon name="file-music" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span dir="auto" className="min-w-0 truncate font-medium text-foreground">{name}</span>
            {showFile && (
              <>
                <span aria-hidden="true" className="shrink-0 text-muted-foreground">·</span>
                <span dir="auto" className="max-w-[50%] shrink-0 truncate text-muted-foreground">{file}</span>
              </>
            )}
          </span>
        ) : null}
        <audio
          ref={audioRef}
          dir="ltr"
          src={src}
          title={name}
          controls
          hidden={!showPlayer}
          preload={remote && context?.mode !== 'document' ? 'none' : 'metadata'}
          className={cn(showPlayer && 'block w-full', props.className)}
          data-oc-media-source={copySource(source)}
          onPlay={(event) => {
            pauseOtherAudioElements(event.currentTarget);
            props.onPlay?.(event);
          }}
          onLoadedMetadata={(event) => {
            handleLoadedMetadata(event.currentTarget);
            props.onLoadedMetadata?.(event);
          }}
          onError={(event) => {
            handleError(event.currentTarget, () => audioRef.current?.load());
          }}
        />
      </span>
    )}
  </span>;
}

export function MarkdownParagraph({ node, children, ...props }: React.ComponentProps<'p'> & NodeProps) {
  const [sizes, setSizes] = React.useState(new Map<string, ImageSize>());
  const report = React.useCallback((id: string, size: ImageSize | null) => {
    setSizes((previous) => {
      if (previous.get(id) === size || !size && !previous.has(id)) return previous;
      const next = new Map(previous);
      if (size) next.set(id, size); else next.delete(id);
      return next;
    });
  }, []);
  const nodes = node?.children.filter((child) => child.type !== 'text' || child.value.trim());
  const bare = nodes?.length === 1 ? nodes[0] : undefined;
  const href = bare?.type === 'element' && bare.tagName === 'a' ? bare.properties.href : undefined;
  const bareText = bare?.type === 'element' && bare.children.length === 1 && bare.children[0]?.type === 'text' ? bare.children[0].value : '';
  const count = nodes?.length ?? 0;
  const onlyImages = count > 1 && nodes?.every((child) => child.type === 'element' && child.tagName === 'img');
  const mode = useMarkdownMedia()?.mode;
  const ready = Boolean(mode === 'assistant' && onlyImages && sizes.size === count);
  const value = React.useMemo(() => ({ report, ready }), [report, ready]);
  if (mode === 'document' && bareText && bareText === href && isBareVideoUrl(bareText)) {
    return <p {...props} data-streamdown="paragraph"><MarkdownVideo src={bareText} /></p>;
  }
  const known = [...sizes.values()];
  const ratioSum = known.reduce((sum, size) => sum + size.width / size.height, 0);
  const paragraphStyle: React.CSSProperties = { ...props.style };
  if (ready) {
    paragraphStyle.display = 'flex';
    paragraphStyle.flexWrap = 'wrap';
    paragraphStyle.alignItems = 'flex-start';
    paragraphStyle.gap = '0.5rem';
    paragraphStyle.maxWidth = `calc(min(30rem, ${Math.min(...known.map((size) => size.height))}px) * ${ratioSum} + ${(count - 1) * 0.5}rem)`;
  }
  return (
    <ImageRowContext.Provider value={value}>
      <p {...props} data-streamdown="paragraph" data-oc-media-row={ready ? 'true' : undefined} style={paragraphStyle}>
        {children}
      </p>
    </ImageRowContext.Provider>
  );
}
