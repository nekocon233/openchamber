type FileDownloadLink = {
  path: string;
  allowOutsideWorkspace: boolean;
  outsideFileGrant: string | undefined;
};

const FILE_DOWNLOAD_PATH = '/api/fs/raw';
const RAW_FILE_PREFIX = FILE_DOWNLOAD_PATH + '?';

export const rawFileParameters = (source: string): URLSearchParams | null => (
  source.startsWith(RAW_FILE_PREFIX)
    ? new URLSearchParams(source.slice(RAW_FILE_PREFIX.length).split('#', 1)[0])
    : null
);

export const parseFileDownloadLink = (href: string, windowHref: string): FileDownloadLink | null => {
  let current: URL;
  let url: URL;
  try {
    current = new URL(windowHref);
    url = new URL(href, current);
  } catch {
    return null;
  }
  if (url.protocol !== current.protocol || url.host !== current.host) return null;
  if (url.pathname !== FILE_DOWNLOAD_PATH || url.searchParams.get('download') !== 'true') return null;
  const path = url.searchParams.get('path');
  if (!path) return null;
  return {
    path,
    allowOutsideWorkspace: url.searchParams.get('allowOutsideWorkspace') === 'true',
    outsideFileGrant: url.searchParams.get('outsideFileGrant') || undefined,
  };
};
