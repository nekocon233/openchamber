import type { SettingsSearchItem } from './search';

export const WORKSPACE_PANEL_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'layout.all-workspace-projects',
    page: 'general',
    titleKey: 'settings.layout.general.panels.allProjects',
    descriptionKey: 'settings.layout.general.panels.allProjectsInfo',
    keywords: ['all projects', 'workspace', 'scope', 'pull request', 'issues', 'ci'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
  {
    id: 'layout.mobile-workspace-tabs',
    page: 'general',
    titleKey: 'settings.layout.general.mobileTabs.title',
    descriptionKey: 'settings.layout.general.mobileTabs.info',
    keywords: ['tabs', 'workspace', 'panel', 'order', 'hide', 'status', 'pages', 'shared pages', 'git', 'files', 'terminal', 'knowledge', 'mobile'],
    isAvailable: (ctx) => ctx.isMobile,
  },
  {
    id: 'appearance.open-tracker-links-on-board',
    page: 'general',
    titleKey: 'settings.openchamber.visual.field.openTrackerLinksOnBoard',
    descriptionKey: 'settings.openchamber.visual.field.openTrackerLinksOnBoardInfo',
    keywords: ['links', 'github', 'gitlab', 'linear', 'issue', 'pull request', 'merge request', 'board', 'popup', 'external', 'browser'],
    isAvailable: (ctx) => !ctx.isVSCode,
  },
];
