import { expect, test } from 'bun:test';
import { SETTINGS_ANCHOR_PAGES } from '@/lib/settings/search';
import { chatSettingsTabForSearchTarget } from './chatSettingsTabs';

test('every Chat settings search result opens the tab that shows it', () => {
  const chatAnchors = [...SETTINGS_ANCHOR_PAGES].filter(([, page]) => page === 'chat').map(([id]) => id);
  expect(chatAnchors.length).toBeGreaterThan(0);
  // Work Status sections open WorkStatusSectionsDialog over the page (SettingsView), so no tab shows them.
  const opensDialog = (id: string) => id.startsWith('chat.work-status.section.');
  expect(chatAnchors.filter((id) => !opensDialog(id) && chatSettingsTabForSearchTarget(id) === null)).toEqual([]);
});
