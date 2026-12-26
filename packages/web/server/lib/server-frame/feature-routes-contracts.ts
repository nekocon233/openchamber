import type { ActiveTunnelReader } from '../trackers/session-origin.js';
import type { registerFsRoutes } from '../fs/routes.js';
import type { registerEnvironmentRoutes } from '../environment/routes.js';
import type { registerSessionWarmingRoutes } from '../session-warming/routes.js';
import type { registerSessionTodosRoutes } from '../session-todos/routes.js';
import type { registerUsageHistoryRoutes } from '../usage-history/routes.js';
import type { registerGuestRoutes } from '../guests/routes.js';
import type { registerMachineActivityRoutes } from './machine-activity.js';
import type { registerMagicPromptRoutes } from '../magic-prompts/routes.js';
import type { SessionFoldersStore } from '../session-folders/store.js';
import type { createSessionDraftsStore } from '../session-drafts/routes.js';
import type { registerProjectContextRoutes } from '../project-context/routes.js';
import type { registerAgentMemoryRoutes } from '../agent-memory/routes.js';
import type { registerSessionKnowledgeRoutes } from '../session-knowledge/routes.js';
import type { registerMessageSearchRoutes } from '../message-search/routes.js';
import type { registerMessageQueueRoutes } from '../message-queue/routes.js';
import type { registerAutoReviewRoutes } from '../auto-review/runtime.js';
import type { registerPrWatchRoutes } from '../pr-watch/routes.js';
import type { registerExtensionWaitsRoutes } from '../extension-waits/routes.js';
import type { registerWorkflowRoutes } from '../workflows/routes.js';
import type { registerNativeAgentRoutes } from '../native-agents/routes.js';
import type { registerRoutingRoutes } from '../routing/routes.js';
import type { registerSettingsUtilityRoutes } from './core-routes.js';
import type { ThemeRoutesRuntime } from '../appearance/theme-routes.js';
import type { registerProjectIconRoutes } from '../appearance/project-icon-routes.js';
import type { registerScheduledTaskRoutes } from '../scheduled-tasks/routes.js';
import type { fillScheduledWorktreeBridge } from '../scheduled-tasks/worktree-bridge.js';
import type { registerOpenChamberControlRoutes } from '../openchamber-control/routes.js';
import type { registerSkillRoutes } from '../opencode/skill-routes.js';
import type { registerOpenCodeRoutes } from '../opencode/routes.js';
import type { createNotificationEmitterRuntime } from '../notifications/emitter-runtime.js';
import type { SseWriter } from '../notifications/contracts.js';
import type { GlobalMessageStreamHub } from '../event-stream/global-hub.js';
import type { createSettingsRuntime } from '../settings/settings-runtime.js';
import type { createSettingsHelpers } from '../settings/settings-helpers.js';
import type { createProjectDirectoryRuntime } from '../projects/project-directory-runtime.js';
import type { createOpenCodeNetworkRuntime } from '../opencode/network-runtime.js';
import type { createExtensionNotificationChannels } from '../notifications/extension-channels.js';
import type { createWorktreeBootstrapStore } from '../git/worktree-bootstrap-storage.js';
import type { createMergeFollowRuntime } from '../github/merge-follow.js';
import type { createOpenChamberSessionService, SessionServiceDependencies } from '../openchamber-sessions/routes.js';
import type { SidebarStateServerRuntime } from '../sidebar-state/server-runtime.js';
import type { FollowUpQueueServerRuntime } from '../follow-up-queue/server-runtime.js';
import type { NativeAgentsRuntime } from '../native-agents/runtime.js';

type FsOptions = Parameters<typeof registerFsRoutes>[1];
type IconOptions = Parameters<typeof registerProjectIconRoutes>[1];
type GuestOptions = Parameters<typeof registerGuestRoutes>[1];
type SettingsRuntime = ReturnType<typeof createSettingsRuntime>;
type ScheduledTaskOptions = Parameters<typeof registerScheduledTaskRoutes>[1];
type EventClient = ReturnType<ScheduledTaskOptions['getOpenChamberEventClients']> extends Set<infer Client> ? Client & SseWriter & { openchamberConnectionId?: string } : never;
export type RouteDependencies =
  & Pick<FsOptions, 'os' | 'path' | 'fsPromises' | 'spawn' | 'normalizeDirectoryPath' | 'buildAugmentedPath' | 'resolveGitBinaryForSpawn' | 'openchamberUserConfigRoot' | 'openCodeSharesFilesystem'>
  & Required<Pick<FsOptions, 'managedChatsRoot'>>
  & Pick<IconOptions, 'createFsSearchRuntime' | 'openchamberDataDir'>
  & Required<Pick<SessionServiceDependencies, 'validateDirectoryPath' | 'waitForOpenCodeReady' | 'emitSessionCreatedEvent'>>
  & Required<Pick<GuestOptions, 'onGuestDeactivated' | 'surfaceViewerHeaders' | 'openchamberVersion'>>
  & Pick<ReturnType<typeof createProjectDirectoryRuntime>, 'resolveProjectDirectory' | 'resolveOptionalProjectDirectory'>
  & Pick<Parameters<typeof registerSettingsUtilityRoutes>[1], 'refreshOpenCodeAfterConfigChange'>
  & Pick<Parameters<typeof registerOpenCodeRoutes>[1], 'crypto' | 'getOpenCodeResolutionSnapshot' | 'getOpenCodeUpgradeCapability' | 'upgradeOpenCodeCli' | 'getOpenCodeCompatibility' | 'installOpenCodeV2'>
  & Pick<ScheduledTaskOptions, 'projectConfigRuntime' | 'scheduledTasksRuntime' | 'sanitizeProjects' | 'readWaitingPages'>
  & Required<Pick<ScheduledTaskOptions, 'scheduledTaskService'>>
  & Pick<Parameters<typeof registerSkillRoutes>[1], 'sanitizeSkillCatalogs' | 'isUnsafeSkillRelativePath' | 'getOpenCodePort' | 'getManagedOpenCodeProcessEnv'>
  & {
    themeRuntime: ThemeRoutesRuntime; magicPromptRuntime?: Parameters<typeof registerMagicPromptRoutes>[1]['runtime'];
    settingsRuntime: Pick<SettingsRuntime, 'readSettingsFromDisk' | 'readSettingsFromDiskMigrated' | 'persistSettings' | 'persistResolvedSettings' | 'watchSettingsFiles' | 'reconcileExternalSettings' | 'subscribeSettingsChanges' | 'takeSetAsideSettingsFiles'>;
    fs: typeof import('node:fs');
    formatSettingsResponse: ReturnType<typeof createSettingsHelpers>['formatSettingsResponse'];
    buildOpenCodeUrl: ReturnType<typeof createOpenCodeNetworkRuntime>['buildOpenCodeUrl'];
    getOpenCodeAuthHeaders: () => Record<string, string>;
    messageSearchRuntime: Parameters<typeof registerMessageSearchRoutes>[1]['messageSearchRuntime'];
    sessionWarmingRuntime: Parameters<typeof registerSessionWarmingRoutes>[1]['sessionWarmingRuntime'];
    sessionTodosRuntime: Parameters<typeof registerSessionTodosRoutes>[1]['sessionTodosRuntime'];
    usageHistoryRuntime: Parameters<typeof registerUsageHistoryRoutes>[1]['usageHistoryRuntime'];
    onExtensionSessionEventsChanged?: () => void | Promise<void>;
    onExtensionWaitsChanged?: () => void | Promise<void>;
    extensionNotificationChannels?: ReturnType<typeof createExtensionNotificationChannels> | null;
    guestNotifier?: GuestOptions['guestNotifier'];
    guestWorkflowScope?: Pick<NonNullable<GuestOptions['workflowReads']>, 'resolveProjectId' | 'isEnabled'>;
    getOpenCodePluginSecretSupport?: () => boolean | null;
    refreshManagedConfig?: NonNullable<GuestOptions['opencodePlugins']>['refreshManagedConfig'];
    getActiveTunnel?: ActiveTunnelReader;
    isManagedOpenCode: () => boolean;
    getOpenCodePluginDelivery?: NonNullable<NonNullable<GuestOptions['opencodePlugins']>['delivery']>;
    builtInExtensionsDir?: string | undefined;
    customThemesDir?: string | null;
    getOwnPorts: Parameters<typeof registerMachineActivityRoutes>[1]['getOwnPorts'];
    getActivePort?: () => number | null;
    getActiveHost?: () => string | null;
    devServerScanner: Parameters<typeof registerMachineActivityRoutes>[1]['scanner'];
    environmentStore: Parameters<typeof registerEnvironmentRoutes>[1]['store'];
    environmentRuntime: NonNullable<FsOptions['environmentRuntime']>;
    listConfiguredProjects: Parameters<typeof registerEnvironmentRoutes>[1]['listProjects'];
    projectContextRuntime: Parameters<typeof registerProjectContextRoutes>[1]['projectContextRuntime'];
    agentMemoryRuntime: Parameters<typeof registerAgentMemoryRoutes>[1]['agentMemoryRuntime'];
    isAgentMemoryEnabled: NonNullable<Parameters<typeof registerAgentMemoryRoutes>[1]['isAgentMemoryEnabled']>;
    sessionKnowledgeRuntime: Parameters<typeof registerSessionKnowledgeRoutes>[1]['sessionKnowledgeRuntime'];
    openChamberSessionService: ReturnType<typeof createOpenChamberSessionService>;
    openChamberControlService: Parameters<typeof registerOpenChamberControlRoutes>[1]['controlService'] & Pick<NonNullable<GuestOptions['workflowReads']>, 'resolveSessionDirectory'>;
    sessionFoldersStore?: SessionFoldersStore; sessionDraftsStore?: ReturnType<typeof createSessionDraftsStore>;
    sidebarStateRuntime: SidebarStateServerRuntime;
    followUpQueueRuntime: FollowUpQueueServerRuntime;
    isExternalOpenCode: () => boolean;
    isLocalManagementRequest: Parameters<typeof registerNativeAgentRoutes>[1]['isLocalManagementRequest'];
    nativeAgentsRuntime: NativeAgentsRuntime;
    getOpenChamberEventClients: () => Set<EventClient>;
    writeSseEvent: ReturnType<typeof createNotificationEmitterRuntime>['writeSseEvent'];
    worktreeBootstrapStore: ReturnType<typeof createWorktreeBootstrapStore>;
    scheduledWorktreeBridge: Parameters<typeof fillScheduledWorktreeBridge>[0];
    messageQueueRuntime: Parameters<typeof registerMessageQueueRoutes>[1];
    autoReviewRuntime: Parameters<typeof registerAutoReviewRoutes>[1];
    prWatchRuntime?: Parameters<typeof registerPrWatchRoutes>[1] | null;
    extensionWaitsRuntime?: Parameters<typeof registerExtensionWaitsRoutes>[1] | null;
    laterPagesRuntime?: Parameters<typeof registerOpenChamberControlRoutes>[1]['laterPages'];
    mergeFollowRuntime?: ReturnType<typeof createMergeFollowRuntime> | null;
    routingRuntime: Parameters<typeof registerRoutingRoutes>[1];
    globalEventHub: GlobalMessageStreamHub | null;
    workflowRuntime?: Parameters<typeof registerWorkflowRoutes>[1] | null;
  };
