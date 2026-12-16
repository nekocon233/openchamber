import { isRecord } from '../shared/guards.js';

export type SettledResult<Value> =
  | { status: 'ok'; value: Value }
  | { status: 'error'; message: string; reason?: 'unauthenticated' };

export const settled = async <Value>(promise: Promise<Value>): Promise<SettledResult<Value>> => {
  try {
    return { status: 'ok', value: await promise };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isRecord(error) && error.code === 'NATIVE_ANTIGRAVITY_UNAUTHENTICATED') return { status: 'error', message, reason: 'unauthenticated' };
    return { status: 'error', message };
  }
};
