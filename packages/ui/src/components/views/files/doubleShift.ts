import { isIMECompositionEvent } from '@/lib/ime';

const TAP_WINDOW_MS = 450;

export function createDoubleShiftGesture() {
  let press: { code: string; startedAt: number } | null = null;
  let releasedAt: number | null = null;

  const reset = () => {
    press = null;
    releasedAt = null;
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.key !== 'Shift' || event.ctrlKey || event.altKey || event.metaKey
      || event.defaultPrevented || event.repeat || isIMECompositionEvent(event)) {
      reset();
      return false;
    }

    if (event.type === 'keydown') {
      if (press) reset();
      else press = { code: event.code, startedAt: event.timeStamp };
      return false;
    }

    if (!press || press.code !== event.code || event.shiftKey || event.timeStamp - press.startedAt > TAP_WINDOW_MS) {
      reset();
      return false;
    }

    press = null;
    if (releasedAt !== null && event.timeStamp - releasedAt <= TAP_WINDOW_MS) {
      reset();
      return true;
    }
    releasedAt = event.timeStamp;
    return false;
  };

  return { handleKey, reset };
}
