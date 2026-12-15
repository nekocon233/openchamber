import type { SourceControlJson } from '@openchamber/sdk';
import { isString } from './validation.js';

export const includes = <T extends SourceControlJson>(items: readonly T[], value: SourceControlJson | undefined): value is T => {
  const candidates: readonly (SourceControlJson | undefined)[] = items;
  return candidates.includes(value);
};
export const validNames = (value: SourceControlJson | undefined, limit: number): value is string[] =>
  !(!Array.isArray(value) || value.length > limit || value.some((entry) => !isString(entry) || !entry.trim() || entry.length > 256));
