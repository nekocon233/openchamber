import { z } from 'zod';
import { isElectronShell } from '@/lib/desktop';
import { captureMessageViewportAnchor, type MessageViewportAnchor } from './messageViewportAnchor';

const SESSION_SCROLL_MEMORY_LIMIT = 100;
const STORAGE_KEY = 'openchamber:desktop-session-scroll.v1';
const positions = new Map<string, MessageViewportAnchor>();
const savedPositions = z.array(z.tuple([
    z.string(),
    z.object({ messageId: z.string(), offsetTop: z.number(), slice: z.string().optional() }),
])).max(SESSION_SCROLL_MEMORY_LIMIT);

export function captureScrollBeforePageExit(capture: () => void): () => void {
    const flushEvent = 'openchamber:flush-persisted-state';
    const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') capture();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('freeze', capture);
    window.addEventListener('pagehide', capture);
    window.addEventListener(flushEvent, capture);
    return () => {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        document.removeEventListener('freeze', capture);
        window.removeEventListener('pagehide', capture);
        window.removeEventListener(flushEvent, capture);
    };
}

export const canRestoreDesktopScrollFromFullHistory = isElectronShell;

function readSavedPositions(): Map<string, MessageViewportAnchor> | null {
    try {
        const records = savedPositions.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]'));
        return new Map(records.success ? records.data : []);
    } catch {
        return null;
    }
}

export const readSessionScrollPosition = (sessionKey: string): MessageViewportAnchor | null => {
    return (readSavedPositions() ?? positions).get(sessionKey) ?? null;
};

export const rememberSessionScrollPosition = (sessionKey: string, anchor: MessageViewportAnchor | null): void => {
    const stored = readSavedPositions();
    const saved = stored ?? positions;
    if (!anchor && !saved.has(sessionKey)) return;
    saved.delete(sessionKey);
    if (anchor) saved.set(sessionKey, anchor);
    if (saved.size > SESSION_SCROLL_MEMORY_LIMIT) {
        const oldest = saved.keys().next().value;
        if (oldest !== undefined) saved.delete(oldest);
    }
    if (stored) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved]));
        } catch {
            if (anchor) positions.set(sessionKey, anchor);
            else positions.delete(sessionKey);
        }
    }
};

export const rememberOutgoingSessionScrollPosition = (
    sessionKey: string,
    atEnd: boolean,
    anchor: MessageViewportAnchor | null,
): void => {
    if (!atEnd && anchor === null) return;
    rememberSessionScrollPosition(sessionKey, atEnd ? null : anchor);
};

export const rememberSessionViewport = (sessionKey: string, scroller: HTMLElement, atEnd: boolean): void => {
    rememberOutgoingSessionScrollPosition(
        sessionKey,
        atEnd,
        atEnd ? null : captureMessageViewportAnchor(scroller),
    );
};
