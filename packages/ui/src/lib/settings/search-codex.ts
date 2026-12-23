import type { SettingsSearchItem } from './search';

export const CODEX_SETTINGS_SEARCH_ITEMS: SettingsSearchItem[] = [
  {
    id: 'providers.codex-connections',
    page: 'providers',
    titleKey: 'settings.codexConnections.title',
    keywords: ['codex', 'openai', 'custom endpoint', 'responses', 'api key'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
  {
    id: 'providers.codex-background-wakeup',
    page: 'providers',
    titleKey: 'settings.codexConnections.backgroundWakeup',
    descriptionKey: 'settings.codexConnections.backgroundWakeupInfo',
    keywords: ['codex', 'background', 'terminal', 'command', 'wake', 'wakeup', 'resume'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
];
