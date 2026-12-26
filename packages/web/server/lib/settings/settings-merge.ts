import { mergePersistedProjects, type SettingsMergeOptions } from './settings-projects.js';
import { removeMigratedAttachmentSettings } from './attachment-save-mode.js';
import { isString } from '../shared/object-guards.js';
import { keepOmittedBuiltinSections, sanitizeSidebarSections } from './settings-sidebar.js';
import { keepOrderedSessionCostAmounts } from './settings-session-limits.js';
import type { SettingsDocument } from './settings-helpers.js';

export const mergePersistedSettings = (current: SettingsDocument, changes: SettingsDocument, sanitizeProjects: Parameters<typeof mergePersistedProjects>[3], options?: SettingsMergeOptions) => {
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
  removeMigratedAttachmentSettings(next);
  mergePersistedProjects(current, next, changes, sanitizeProjects, options);

  if (Array.isArray(changes.sidebarSections) && Array.isArray(current.sidebarSections)) {
    next.sidebarSections = keepOmittedBuiltinSections(sanitizeSidebarSections(current.sidebarSections), changes.sidebarSections);
  }
  keepOrderedSessionCostAmounts(current, next);

  return next;
};
