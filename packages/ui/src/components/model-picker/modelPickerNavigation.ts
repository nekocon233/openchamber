import type { ModelPickerEntry } from './ModelPickerList';
import type { ModelPickerAction } from './ModelPickerRows';

export const LEADING_ACTION_SLOT = 'leading-action';
export const TRAILING_ACTION_SLOT = 'trailing-action';
export type ActionSlot = typeof LEADING_ACTION_SLOT | typeof TRAILING_ACTION_SLOT;
export type NavigationItem = ModelPickerEntry | ActionSlot | { kind: 'action'; action: ModelPickerAction };

export const isActionSlot = (item: NavigationItem | undefined): item is ActionSlot => (
  item === LEADING_ACTION_SLOT || item === TRAILING_ACTION_SLOT
);

export const entryOf = (item: NavigationItem | undefined): ModelPickerEntry | undefined => (
  !item || isActionSlot(item) || item.kind === 'action' ? undefined : item
);
