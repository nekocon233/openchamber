import React from 'react';

import { useBlobImageUrl } from '@/hooks/useBlobImageUrl';
import { useImageElementTimeout } from '@/hooks/useImageElementTimeout';
import { cn } from '@/lib/utils';
import type { GalleryItem } from './imagePreviewSource';

export const ViewerImage: React.FC<{
    item: GalleryItem;
    bytes: Blob | undefined;
    alt: string;
    attempt: number;
    active?: boolean;
    className?: string;
    onLoad: (image: HTMLImageElement) => void;
    onError: () => void;
    onTimeout?: () => void;
}> = ({ item, bytes, alt, attempt, active = false, className, onLoad, onError, onTimeout }) => {
    const blobUrl = useBlobImageUrl(bytes);
    const src = bytes ? blobUrl : item.protected ? undefined : item.url;
    const elementKey = `${src ?? ''}:${attempt}`;
    const [settledKey, setSettledKey] = React.useState<string | null>(null);
    const shouldTimeout = Boolean(
        active && onTimeout && !bytes && !item.protected && src && !/^(?:data|blob):/i.test(src) && settledKey !== elementKey,
    );
    useImageElementTimeout(shouldTimeout, elementKey, onTimeout);

    if (!src) return null;
    return (
        <img
            key={elementKey}
            src={src}
            alt={alt}
            draggable={false}
            decoding="async"
            referrerPolicy="no-referrer"
            className={cn('block h-full w-full select-none', className)}
            onLoad={(event) => {
                setSettledKey(elementKey);
                onLoad(event.currentTarget);
            }}
            onError={() => {
                setSettledKey(elementKey);
                onError();
            }}
        />
    );
};
