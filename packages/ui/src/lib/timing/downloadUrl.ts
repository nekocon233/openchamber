const DOWNLOAD_URL_LIFETIME_MS = 40_000;

export const revokeDownloadUrlLater = (url: string): void => {
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
};
