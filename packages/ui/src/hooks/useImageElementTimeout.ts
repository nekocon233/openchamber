import React from 'react';

import { ASSET_READ_TIMEOUT_MS } from '@/lib/runtime-asset';
import { afterDelay } from '@/lib/timing/afterDelay';

export function useImageElementTimeout(
    enabled: boolean,
    key: string,
    onTimeout?: () => void,
): void {
    const onTimeoutRef = React.useRef(onTimeout);
    React.useLayoutEffect(() => {
        onTimeoutRef.current = onTimeout;
    });

    React.useEffect(() => {
        if (!enabled) return undefined;
        return afterDelay(ASSET_READ_TIMEOUT_MS, () => {
            onTimeoutRef.current?.();
        });
    }, [enabled, key]);
}
