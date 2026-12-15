import { isString } from '../shared/object-guards.js';
import { keepOmittedBuiltinSections, sanitizeSidebarSections } from './settings-sidebar.js';
import { keepOrderedSessionCostAmounts } from './settings-session-limits.js';
import type { SettingsDocument } from './settings-helpers.js';

export const mergePersistedSettings = (current: SettingsDocument, changes: SettingsDocument) => {
  const baseBookmarks = Array.isArray(changes.securityScopedBookmarks)
    ? changes.securityScopedBookmarks
    : Array.isArray(current.securityScopedBookmarks)
      ? current.securityScopedBookmarks
      : [];

  const nextTypographySizes = changes.typographySizes
    ? {
        ...(current.typographySizes || {}),
        ...changes.typographySizes
      }
    : current.typographySizes;

  const next: SettingsDocument = {
    ...current,
    ...changes,
    securityScopedBookmarks: Array.from(
      new Set(
        baseBookmarks.filter((entry) => isString(entry) && entry.length > 0)
      )
    ),
    typographySizes: nextTypographySizes
  };

  delete next.frpcTrustedCaFile;

  if (Array.isArray(changes.sidebarSections) && Array.isArray(current.sidebarSections)) {
    next.sidebarSections = keepOmittedBuiltinSections(sanitizeSidebarSections(current.sidebarSections), changes.sidebarSections);
  }
  keepOrderedSessionCostAmounts(current, next);

  return next;
};
