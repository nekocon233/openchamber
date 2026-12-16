import { afterEach, describe, expect, test } from 'bun:test';
import { captureScrollBeforePageExit, readSessionScrollPosition, rememberOutgoingSessionScrollPosition, rememberSessionScrollPosition } from './sessionScrollMemory';

const STORAGE_KEY = 'openchamber:desktop-session-scroll.v1';
const installed: string[] = [];
const install = <T,>(name: string, value: T) => {
    installed.push(name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};
const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
    };
};

afterEach(() => {
    for (const name of installed.splice(0)) Reflect.deleteProperty(globalThis, name);
});

describe('saved reading positions', () => {
    test('survive a reload on every runtime', () => {
        const storage = memoryStorage();
        install('localStorage', storage);
        const anchor = { messageId: 'm7', offsetTop: -64, slice: 'text-1:0' };
        rememberSessionScrollPosition('web\n/repo\nsession', anchor);
        expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]')).toEqual([['web\n/repo\nsession', anchor]]);

        // A reloaded page reads the same storage with nothing left in memory.
        const reloaded = memoryStorage();
        reloaded.setItem(STORAGE_KEY, storage.getItem(STORAGE_KEY) ?? '');
        install('localStorage', reloaded);
        expect(readSessionScrollPosition('web\n/repo\nsession')).toEqual(anchor);

        rememberSessionScrollPosition('web\n/repo\nsession', null);
        expect(JSON.parse(reloaded.getItem(STORAGE_KEY) ?? '[]')).toEqual([]);
    });

    test('unreadable saved data reads as no position and the next save replaces it', () => {
        const storage = memoryStorage();
        storage.setItem(STORAGE_KEY, '{not json');
        install('localStorage', storage);
        expect(readSessionScrollPosition('broken')).toBeNull();

        storage.setItem(STORAGE_KEY, JSON.stringify([['broken', { messageId: 1 }]]));
        expect(readSessionScrollPosition('broken')).toBeNull();

        rememberSessionScrollPosition('broken', { messageId: 'm1', offsetTop: 0 });
        expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]')).toEqual([['broken', { messageId: 'm1', offsetTop: 0 }]]);
    });

    test('the visible transcript is captured whenever the page may go away', () => {
        const windowTarget = new EventTarget();
        const documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        install('window', windowTarget);
        install('document', documentTarget);
        let captures = 0;
        const stop = captureScrollBeforePageExit(() => { captures += 1; });

        documentTarget.dispatchEvent(new Event('visibilitychange'));
        expect(captures).toBe(0);
        documentTarget.visibilityState = 'hidden';
        documentTarget.dispatchEvent(new Event('visibilitychange'));
        documentTarget.dispatchEvent(new Event('freeze'));
        windowTarget.dispatchEvent(new Event('pagehide'));
        windowTarget.dispatchEvent(new Event('openchamber:flush-persisted-state'));
        expect(captures).toBe(4);

        stop();
        windowTarget.dispatchEvent(new Event('pagehide'));
        expect(captures).toBe(4);
    });
});

describe('session scroll memory', () => {
    test('a session left away from the end with an unmeasurable container keeps its record', () => {
        // The outgoing timeline is display:none while its KeepAlive entry
        // swaps, so the anchor capture finds no visible row and returns null
        // while the geometry is stale. That is not the user having left at
        // the end: the previous record must survive (#6045).
        rememberSessionScrollPosition('hidden-case', { messageId: 'm1', offsetTop: -120 });

        rememberOutgoingSessionScrollPosition('hidden-case', false, null);

        expect(readSessionScrollPosition('hidden-case')).toEqual({ messageId: 'm1', offsetTop: -120 });
    });

    test('a session left away from the end with a measured anchor saves it', () => {
        rememberSessionScrollPosition('measured-case', { messageId: 'm1', offsetTop: -40 });

        rememberOutgoingSessionScrollPosition('measured-case', false, { messageId: 'm2', offsetTop: -80 });

        expect(readSessionScrollPosition('measured-case')).toEqual({ messageId: 'm2', offsetTop: -80 });
    });

    test('a session left at its end still forgets the earlier position', () => {
        rememberSessionScrollPosition('end-outgoing', { messageId: 'm1', offsetTop: -20 });

        rememberOutgoingSessionScrollPosition('end-outgoing', true, null);

        expect(readSessionScrollPosition('end-outgoing')).toBeNull();
    });
    test('a session left at its end forgets the earlier position', () => {
        rememberSessionScrollPosition('end-case', { messageId: 'm1', offsetTop: -20 });
        expect(readSessionScrollPosition('end-case')).toEqual({ messageId: 'm1', offsetTop: -20 });

        rememberSessionScrollPosition('end-case', null);
        expect(readSessionScrollPosition('end-case')).toBeNull();
    });

    test('keeps the most recently left sessions within the limit', () => {
        rememberSessionScrollPosition('oldest', { messageId: 'a', offsetTop: 0 });
        for (let index = 0; index < 99; index += 1) {
            rememberSessionScrollPosition(`session-${index}`, { messageId: 'b', offsetTop: 0 });
        }
        // Leaving the oldest again makes it recent.
        rememberSessionScrollPosition('oldest', { messageId: 'a', offsetTop: 10 });
        rememberSessionScrollPosition('newest', { messageId: 'c', offsetTop: 0 });

        expect(readSessionScrollPosition('oldest')).toEqual({ messageId: 'a', offsetTop: 10 });
        expect(readSessionScrollPosition('session-0')).toBeNull();
        expect(readSessionScrollPosition('newest')).not.toBeNull();
    });
});
