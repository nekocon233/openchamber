import type { IconName } from '@/components/icon/icons';
import type { useI18n, I18nKey } from '@/lib/i18n';
import type {
    ForgeMilestone,
    GitMilestone,
    LarkCliInsight,
    MemoryCliInsight,
    RemoteOpsInsight,
    ShellCommandInsight,
    VerificationInsight,
} from '../shellCommands';

type Translate = ReturnType<typeof useI18n>['t'];

const GIT_TITLE_KEYS = {
    commit: 'chat.toolVis.git.commit',
    push: 'chat.toolVis.git.push',
    merge: 'chat.toolVis.git.merge',
    rebase: 'chat.toolVis.git.rebase',
    cherryPick: 'chat.toolVis.git.cherryPick',
    worktree: 'chat.toolVis.git.worktree',
    branch: 'chat.toolVis.git.branch',
    tag: 'chat.toolVis.git.tag',
} satisfies Record<GitMilestone['action'], I18nKey>;

const FORGE_TITLE_KEYS = {
    prCreate: 'chat.toolVis.forge.prCreate',
    prMerge: 'chat.toolVis.forge.prMerge',
    prEdit: 'chat.toolVis.forge.prEdit',
    prClose: 'chat.toolVis.forge.prClose',
    prReview: 'chat.toolVis.forge.prReview',
    workflowRun: 'chat.toolVis.forge.workflowRun',
    runRerun: 'chat.toolVis.forge.runRerun',
    runCancel: 'chat.toolVis.forge.runCancel',
    issueCreate: 'chat.toolVis.forge.issueCreate',
    issueEdit: 'chat.toolVis.forge.issueEdit',
    issueClose: 'chat.toolVis.forge.issueClose',
    configSet: 'chat.toolVis.forge.configSet',
    mrCreate: 'chat.toolVis.forge.mrCreate',
    mrMerge: 'chat.toolVis.forge.mrMerge',
} satisfies Record<ForgeMilestone['action'], I18nKey>;

const VERIFY_TITLE_KEYS = {
    test: 'chat.toolVis.verify.test',
    typecheck: 'chat.toolVis.verify.typecheck',
    lint: 'chat.toolVis.verify.lint',
    build: 'chat.toolVis.verify.build',
    check: 'chat.toolVis.verify.check',
} satisfies Record<VerificationInsight['kind'], I18nKey>;

const MEMORY_TITLE_KEYS = {
    save: 'chat.toolVis.memory.save',
    read: 'chat.toolVis.memory.read',
    delete: 'chat.toolVis.memory.delete',
    list: 'chat.toolVis.memory.list',
} satisfies Record<MemoryCliInsight['action'], I18nKey>;

const REMOTE_TITLE_KEYS = {
    ssh: 'chat.toolVis.remote.ssh',
    service: 'chat.toolVis.remote.service',
    container: 'chat.toolVis.remote.container',
    database: 'chat.toolVis.remote.database',
} satisfies Record<RemoteOpsInsight['kind'], I18nKey>;

const LARK_TITLE_KEYS = {
    docs: 'chat.toolVis.lark.docs',
    wiki: 'chat.toolVis.lark.wiki',
    sheets: 'chat.toolVis.lark.sheets',
    base: 'chat.toolVis.lark.base',
    task: 'chat.toolVis.lark.task',
    im: 'chat.toolVis.lark.im',
    calendar: 'chat.toolVis.lark.calendar',
    drive: 'chat.toolVis.lark.drive',
    approval: 'chat.toolVis.lark.approval',
    mail: 'chat.toolVis.lark.mail',
    other: 'chat.toolVis.lark.title',
} satisfies Record<LarkCliInsight['domain'], I18nKey>;

export const shellInsightIconName = (insight: ShellCommandInsight): IconName => {
    switch (insight.category) {
        case 'git':
            if (insight.action === 'commit') return 'git-commit';
            if (insight.action === 'merge') return 'git-merge';
            if (insight.action === 'worktree') return 'worktree';
            return 'git-branch';
        case 'forge':
            if (insight.action === 'workflowRun' || insight.action === 'runRerun' || insight.action === 'runCancel') return 'rocket';
            if (insight.action === 'issueCreate' || insight.action === 'issueEdit' || insight.action === 'issueClose') return 'record-circle';
            if (insight.provider === 'gitlab') return 'gitlab';
            return 'git-pull-request';
        case 'verification':
            if (insight.kind === 'test') return 'test-tube';
            if (insight.kind === 'build') return 'hammer';
            return 'shield-check';
        case 'memory':
            return 'brain-4';
        case 'remoteOps':
            if (insight.kind === 'database') return 'database-2';
            return 'server';
        case 'lark':
            return 'book-open';
    }
};

export const shellInsightTitle = (insight: ShellCommandInsight, t: Translate): string => {
    switch (insight.category) {
        case 'git':
            return t(GIT_TITLE_KEYS[insight.action]);
        case 'forge':
            return t(FORGE_TITLE_KEYS[insight.action]);
        case 'verification':
            return t(VERIFY_TITLE_KEYS[insight.kind]);
        case 'memory':
            return t(MEMORY_TITLE_KEYS[insight.action]);
        case 'remoteOps':
            return t(REMOTE_TITLE_KEYS[insight.kind]);
        case 'lark':
            return t(LARK_TITLE_KEYS[insight.domain]);
    }
};

export const shellInsightSummary = (
    insight: ShellCommandInsight,
    t: Translate,
    phase?: 'running' | 'done' | 'failed',
): string => {
    switch (insight.category) {
        case 'git': {
            if (insight.action === 'commit') {
                return [insight.message, insight.commitSha].filter(Boolean).join(' · ') || insight.branch || '';
            }
            if (insight.action === 'push') {
                return [insight.remote, insight.branch].filter(Boolean).join(' ') || '';
            }
            if (insight.action === 'worktree') {
                return [insight.subaction, insight.branch ?? insight.path].filter(Boolean).join(' · ');
            }
            return [insight.subaction, insight.branch, insight.message].filter(Boolean).join(' · ');
        }
        case 'forge':
            return [insight.target, insight.title, insight.repo].filter(Boolean).join(' · ');
        case 'verification': {
            const parts: string[] = [insight.runner];
            if (insight.passed !== undefined) parts.push(t('chat.toolVis.verify.passed', { count: insight.passed }));
            if (insight.failed !== undefined && insight.failed > 0) parts.push(t('chat.toolVis.verify.failed', { count: insight.failed }));
            if (insight.skipped !== undefined && insight.skipped > 0) parts.push(t('chat.toolVis.verify.skipped', { count: insight.skipped }));
            if (insight.errors !== undefined && insight.errors > 0) parts.push(t(insight.errors === 1 ? 'chat.toolVis.verify.errorsOne' : 'chat.toolVis.verify.errors', { count: insight.errors }));
            if (parts.length === 1 && phase === 'done') parts.push(t('chat.toolVis.verify.ok'));
            if (parts.length === 1 && phase === 'failed') parts.push(t('chat.toolVis.verify.fail'));
            return parts.join(' · ');
        }
        case 'memory': {
            const scopeLabel = insight.scope === 'global'
                ? t('chat.toolPart.openchamber.memory.scope.global')
                : insight.scope === 'project'
                    ? t('chat.toolPart.openchamber.memory.scope.project')
                    : undefined;
            return [scopeLabel, insight.title].filter(Boolean).join(' · ');
        }
        case 'remoteOps':
            return [insight.target, insight.summary].filter(Boolean).join(' · ');
        case 'lark':
            return [insight.action, insight.target].filter(Boolean).join(' · ');
    }
};
