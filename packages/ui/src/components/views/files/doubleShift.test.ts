import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { createDoubleShiftGesture } from './doubleShift';

Object.assign(globalThis, { KeyboardEvent: new Window().KeyboardEvent });

function key(type: 'keydown' | 'keyup', time: number, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent(type, { key: 'Shift', code: 'ShiftLeft', shiftKey: type === 'keydown', ...options });
  Object.defineProperty(event, 'timeStamp', { value: time });
  return event;
}

describe('editor double Shift', () => {
  test('opens on the second completed tap within 450 milliseconds', () => {
    const { handleKey } = createDoubleShiftGesture();
    expect(handleKey(key('keydown', 0))).toBe(false);
    expect(handleKey(key('keyup', 50))).toBe(false);
    expect(handleKey(key('keydown', 450, { code: 'ShiftRight' }))).toBe(false);
    expect(handleKey(key('keyup', 500, { code: 'ShiftRight' }))).toBe(true);
  });

  test('requires two short taps and resets when focus leaves', () => {
    const { handleKey, reset } = createDoubleShiftGesture();
    handleKey(key('keydown', 0));
    expect(handleKey(key('keyup', 500))).toBe(false);
    handleKey(key('keydown', 530));
    expect(handleKey(key('keyup', 550))).toBe(false);
    reset();
    handleKey(key('keydown', 570));
    expect(handleKey(key('keyup', 590))).toBe(false);
    handleKey(key('keydown', 1041));
    expect(handleKey(key('keyup', 1050))).toBe(false);
  });

  test('clears a previous tap during typing, selection and composition', () => {
    const interruptions: KeyboardEventInit[] = [
      { key: 'A', code: 'KeyA' },
      { key: 'ArrowDown', code: 'ArrowDown' },
      { ctrlKey: true },
      { repeat: true },
      { isComposing: true },
    ];
    for (const interruption of interruptions) {
      const { handleKey } = createDoubleShiftGesture();
      handleKey(key('keydown', 0));
      handleKey(key('keyup', 30));
      handleKey(key('keydown', 50));
      expect(handleKey(key('keydown', 60, interruption))).toBe(false);
      expect(handleKey(key('keyup', 80))).toBe(false);
      handleKey(key('keydown', 100));
      expect(handleKey(key('keyup', 120))).toBe(false);
    }
  });
});
