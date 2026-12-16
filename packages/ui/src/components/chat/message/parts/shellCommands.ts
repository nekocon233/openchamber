import { z } from 'zod';

import type { ToolInput } from '@/lib/opencode/model';
import { hasShellEdit } from './shellEdits';
import { scanShellStatements, type ShellStatement } from './shellLexer';
import { classifyVerification, type VerificationInsight } from './shellVerification';

export type { VerificationInsight };

const commandText = z.string().catch('');

export type GitMilestone = {
    category: 'git';
    mutatesState: true;
    action: 'commit' | 'push' | 'merge' | 'rebase' | 'cherryPick' | 'worktree' | 'branch' | 'tag';
    subaction?: string;
    branch?: string;
    remote?: string;
    commitSha?: string;
    message?: string;
    path?: string;
};

export type ForgeMilestone = {
    category: 'forge';
    mutatesState: true;
    provider: 'github' | 'gitlab';
    action:
        | 'prCreate' | 'prMerge' | 'prEdit' | 'prClose' | 'prReview'
        | 'workflowRun' | 'runRerun' | 'runCancel'
        | 'issueCreate' | 'issueEdit' | 'issueClose'
        | 'configSet'
        | 'mrCreate' | 'mrMerge';
    repo?: string;
    target?: string;
    title?: string;
    url?: string;
};

export type MemoryCliInsight = {
    category: 'memory';
    mutatesState: boolean;
    action: 'save' | 'read' | 'delete' | 'list';
    scope?: 'project' | 'global';
    title?: string;
    body?: string;
    memoryType?: 'fact' | 'preference' | 'reference';
    replaced?: boolean;
    count?: number;
};

export type RemoteOpsInsight = {
    category: 'remoteOps';
    mutatesState: true;
    kind: 'ssh' | 'service' | 'container' | 'database';
    host?: string;
    target: string;
    summary?: string;
};

export type LarkCliInsight = {
    category: 'lark';
    mutatesState: boolean;
    domain: 'docs' | 'wiki' | 'sheets' | 'base' | 'task' | 'im' | 'calendar' | 'drive' | 'approval' | 'mail' | 'other';
    action: string;
    target?: string;
    url?: string;
};

export type ShellCommandInsight =
    | GitMilestone
    | ForgeMilestone
    | VerificationInsight
    | MemoryCliInsight
    | RemoteOpsInsight
    | LarkCliInsight;

const flagValue = (args: string[], names: readonly string[]): string | undefined => {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        for (const name of names) {
            if (arg === name && args[i + 1] && !args[i + 1].startsWith('-')) return args[i + 1];
            if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
        }
    }
    return undefined;
};

const positionalArgs = (args: string[], valueFlags: readonly string[] = []): string[] => {
    const result: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--') return result.concat(args.slice(i + 1));
        if (valueFlags.includes(arg)) {
            i++;
            continue;
        }
        if (arg.startsWith('-')) continue;
        result.push(arg);
    }
    return result;
};

const firstNonEmptyLine = (text: string | undefined, max = 100): string | undefined => {
    if (!text) return undefined;
    const line = text.split(/\r?\n/).map((entry) => entry.trim()).find(Boolean);
    if (!line) return undefined;
    return line.length > max ? `${line.slice(0, max)}…` : line;
};

const programBase = (word: string | undefined): string => {
    if (!word) return '';
    const slash = word.lastIndexOf('/');
    return slash >= 0 ? word.slice(slash + 1) : word;
};

const gitSubcommand = (stmt: ShellStatement) => {
    const args = stmt.words.slice(1);
    let offset = 0;
    let repoDir: string | undefined;
    while (offset < args.length) {
        if (args[offset] === '-C' && args[offset + 1]) {
            repoDir = args[offset + 1];
            offset += 2;
        } else if (args[offset] === '-c' && args[offset + 1]) {
            offset += 2;
        } else if (args[offset]?.startsWith('-')) {
            offset += 1;
        } else {
            break;
        }
    }
    return { sub: args[offset], rest: args.slice(offset + 1), repoDir };
};

function classifyGit(stmt: ShellStatement, output?: string): GitMilestone | null {
    const { sub, rest, repoDir } = gitSubcommand(stmt);
    if (!sub || rest.includes('--dry-run') || rest.includes('-n') || rest.includes('--help')) return null;

    if (sub === 'commit') {
        const msgFlag = flagValue(rest, ['-m', '--message']);
        const hereMsg = stmt.hereDoc?.closed ? firstNonEmptyLine(stmt.hereDoc.body) : undefined;
        const outCommit = output ? /\[([^\s\]]+)\s+([0-9a-f]{7,12})\]\s+(.+)/i.exec(output) : null;
        const shaFromOut = outCommit?.[2] ?? (output ? /\b([0-9a-f]{7,12})\b/.exec(output)?.[1] : undefined);
        const branch = outCommit?.[1];
        const message = firstNonEmptyLine(msgFlag) ?? hereMsg ?? firstNonEmptyLine(outCommit?.[3]);
        return {
            category: 'git',
            mutatesState: true,
            action: 'commit',
            branch,
            commitSha: shaFromOut,
            message,
            path: repoDir,
        };
    }

    if (sub === 'push') {
        const pos = positionalArgs(rest, ['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
        const remote = pos[0];
        const refspec = pos[1];
        const outPush = output ? /(?:[0-9a-f]+\.\.\.?[0-9a-f]+|\*\s+\[new branch\])\s+\S+\s+->\s+(\S+)/i.exec(output) : null;
        const branch = outPush?.[1] ?? (refspec?.includes(':') ? refspec.split(':')[1] : refspec);
        return {
            category: 'git',
            mutatesState: true,
            action: 'push',
            remote,
            branch,
            path: repoDir,
        };
    }

    if (sub === 'merge' || sub === 'rebase' || sub === 'cherry-pick') {
        const pos = positionalArgs(rest, ['-m', '-s', '--strategy', '-X', '--onto']);
        const action = sub === 'cherry-pick' ? 'cherryPick' : sub;
        return {
            category: 'git',
            mutatesState: true,
            action,
            branch: pos[0] ?? (rest.includes('--abort') ? '--abort' : rest.includes('--continue') ? '--continue' : undefined),
            path: repoDir,
        };
    }

    if (sub === 'worktree') {
        const wtAction = rest[0];
        if (wtAction !== 'add' && wtAction !== 'remove' && wtAction !== 'prune' && wtAction !== 'move') return null;
        const wtArgs = rest.slice(1);
        const branch = flagValue(wtArgs, ['-b', '-B']);
        const pos = positionalArgs(wtArgs, ['-b', '-B', '--reason']);
        return {
            category: 'git',
            mutatesState: true,
            action: 'worktree',
            subaction: wtAction,
            path: pos[0],
            branch: branch ?? pos[1],
        };
    }

    if (sub === 'branch') {
        if (rest.some((a) => ['--list', '-l', '-a', '--all', '-r', '--remotes', '-v', '-vv', '--show-current', '--contains', '--merged', '--no-merged'].includes(a))) {
            return null;
        }
        const isDelete = rest.some((a) => a === '-d' || a === '-D' || a === '--delete');
        const isRename = rest.some((a) => a === '-m' || a === '-M' || a === '--move');
        const pos = positionalArgs(rest, ['--set-upstream-to', '-u']);
        if (!isDelete && !isRename && pos.length === 0) return null;
        return {
            category: 'git',
            mutatesState: true,
            action: 'branch',
            subaction: isDelete ? 'delete' : isRename ? 'rename' : 'create',
            branch: pos.at(-1),
            path: repoDir,
        };
    }

    if (sub === 'tag') {
        if (rest.length === 0 || rest.some((a) => (
            a === '-l' || a === '--list' || a === '-v' || a === '--verify'
            || a === '--contains' || a === '--no-contains' || a === '--merged'
            || a === '--no-merged' || a === '--points-at' || a === '--sort'
            || a.startsWith('--sort=') || a.startsWith('--points-at=')
        ))) return null;
        const isDelete = rest.some((a) => a === '-d' || a === '--delete');
        const pos = positionalArgs(rest, ['-m', '-F', '-u']);
        if (pos.length === 0) return null;
        return {
            category: 'git',
            mutatesState: true,
            action: 'tag',
            subaction: isDelete ? 'delete' : 'create',
            branch: pos[0],
            message: flagValue(rest, ['-m']),
            path: repoDir,
        };
    }

    return null;
}

const GITHUB_URL_RE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:pull|issues|actions\/runs)\/\d+/;
const GITLAB_URL_RE = /https:\/\/[^\s/]+\/[^\s]+\/-\/(?:merge_requests|issues|pipelines)\/\d+/;

const GH_PR_ACTIONS = new Map<string, ForgeMilestone['action']>([
    ['create', 'prCreate'],
    ['merge', 'prMerge'],
    ['edit', 'prEdit'],
    ['ready', 'prEdit'],
    ['close', 'prClose'],
    ['review', 'prReview'],
]);

const GH_ISSUE_ACTIONS = new Map<string, ForgeMilestone['action']>([
    ['create', 'issueCreate'],
    ['edit', 'issueEdit'],
    ['close', 'issueClose'],
]);

function classifyForge(stmt: ShellStatement, output?: string): ForgeMilestone | null {
    const program = programBase(stmt.words[0]);
    const args = stmt.words.slice(1);
    if (args.includes('--help') || args.includes('--version')) return null;

    if (program === 'gh') {
        const group = args[0];
        const sub = args[1];
        const rest = args.slice(2);
        const repo = flagValue(rest, ['-R', '--repo']);
        const outUrl = output ? GITHUB_URL_RE.exec(output)?.[0] : undefined;

        if (group === 'api' && (flagValue(args, ['--method', '-X'])?.toUpperCase() === 'PATCH' || args.includes('-XPATCH'))) {
            const [endpoint] = positionalArgs(args.slice(1), ['--method', '-X', '--hostname', '-F', '-f', '--field', '--raw-field', '--input', '--jq', '-q', '-H', '--header']);
            const pull = /^\/?repos\/([^/\s]+\/[^/\s]+)\/pulls\/(\d+)$/.exec(endpoint ?? '');
            if (pull) {
                return { category: 'forge', mutatesState: true, provider: 'github', action: 'prEdit', repo: pull[1], target: `#${pull[2]}`, url: outUrl };
            }
        }

        if (group === 'pr') {
            const action = sub ? GH_PR_ACTIONS.get(sub) : undefined;
            if (!action) return null;
            const pos = positionalArgs(rest, ['-R', '--repo', '-t', '--title', '-b', '--body', '-F', '--body-file', '-B', '--base', '-H', '--head', '-l', '--label', '-a', '--assignee', '-r', '--reviewer']);
            const title = flagValue(rest, ['-t', '--title']);
            const prNumFromUrl = outUrl ? /\/pull\/(\d+)/.exec(outUrl)?.[1] : undefined;
            const prTarget = prNumFromUrl ? `#${prNumFromUrl}` : pos[0] ? (/^\d+$/.test(pos[0]) ? `#${pos[0]}` : pos[0]) : undefined;
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'github',
                action,
                repo,
                target: prTarget,
                title,
                url: outUrl,
            };
        }

        if (group === 'workflow' && sub === 'run') {
            const pos = positionalArgs(rest, ['-R', '--repo', '-r', '--ref', '-f', '-F', '--raw-field', '--field']);
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'github',
                action: 'workflowRun',
                repo,
                target: pos[0],
                title: flagValue(rest, ['-r', '--ref']),
                url: outUrl,
            };
        }

        if (group === 'run' && (sub === 'rerun' || sub === 'cancel')) {
            const pos = positionalArgs(rest, ['-R', '--repo', '-j', '--job']);
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'github',
                action: sub === 'rerun' ? 'runRerun' : 'runCancel',
                repo,
                target: pos[0],
                url: outUrl,
            };
        }

        if (group === 'issue') {
            const action = sub ? GH_ISSUE_ACTIONS.get(sub) : undefined;
            if (!action) return null;
            const pos = positionalArgs(rest, ['-R', '--repo', '-t', '--title', '-b', '--body', '-F', '--body-file', '-l', '--label', '-a', '--assignee']);
            const issueNumFromUrl = outUrl ? /\/issues\/(\d+)/.exec(outUrl)?.[1] : undefined;
            const target = issueNumFromUrl ? `#${issueNumFromUrl}` : pos[0] ? (/^\d+$/.test(pos[0]) ? `#${pos[0]}` : pos[0]) : undefined;
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'github',
                action,
                repo,
                target,
                title: flagValue(rest, ['-t', '--title']),
                url: outUrl,
            };
        }

        if ((group === 'variable' || group === 'secret') && (sub === 'set' || sub === 'delete')) {
            const pos = positionalArgs(rest, [
                '-R', '--repo', '-e', '--env', '-b', '--body', '-o', '--org', '-f', '--env-file',
                '-a', '--app', '-r', '--repos', '-v', '--visibility', '-u', '--user',
            ]);
            const env = flagValue(rest, ['-e', '--env']);
            const keyName = pos[0];
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'github',
                action: 'configSet',
                repo,
                target: [env, keyName].filter(Boolean).join(' · ') || `${group} ${sub}`,
            };
        }
    }

    if (program === 'glab') {
        const group = args[0];
        const sub = args[1];
        const rest = args.slice(2);
        const outUrl = output ? GITLAB_URL_RE.exec(output)?.[0] : undefined;
        if (group === 'mr' && (sub === 'create' || sub === 'merge')) {
            const pos = positionalArgs(rest, ['-R', '--repo', '-t', '--title', '-d', '--description', '-b', '--target-branch']);
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'gitlab',
                action: sub === 'create' ? 'mrCreate' : 'mrMerge',
                repo: flagValue(rest, ['-R', '--repo']),
                target: pos[0],
                title: flagValue(rest, ['-t', '--title']),
                url: outUrl,
            };
        }
        if (group === 'issue' && (sub === 'create' || sub === 'update' || sub === 'close')) {
            const pos = positionalArgs(rest, ['-R', '--repo', '-t', '--title', '-d', '--description']);
            return {
                category: 'forge',
                mutatesState: true,
                provider: 'gitlab',
                action: sub === 'create' ? 'issueCreate' : sub === 'close' ? 'issueClose' : 'issueEdit',
                repo: flagValue(rest, ['-R', '--repo']),
                target: pos[0],
                title: flagValue(rest, ['-t', '--title']),
                url: outUrl,
            };
        }
    }

    return null;
}

const memoryCliJsonSchema = z.object({
    status: z.string().optional(),
    replaced: z.boolean().optional(),
    memory: z.object({
        title: z.string().optional(),
        body: z.string().optional(),
        scope: z.enum(['project', 'global']).optional(),
        type: z.enum(['fact', 'preference', 'reference']).optional(),
    }).optional(),
    memories: z.array(z.unknown()).optional(),
});

function classifyMemoryCli(stmt: ShellStatement, output?: string): MemoryCliInsight | null {
    const cliIndex = programBase(stmt.words[0]) === 'openchamber' ? 0 : stmt.words.findIndex((w) => w.endsWith('native-cli.mjs'));
    if (cliIndex < 0 || stmt.words[cliIndex + 1] !== 'memory') return null;
    const rest = stmt.words.slice(cliIndex + 2);
    if (rest.includes('--help') || rest.includes('-h')) return null;
    const [sub] = positionalArgs(rest, ['--directory', '--scope', '--title', '--memory-id', '--body-file', '--backend', '--port', '-p']);
    if (sub !== 'save' && sub !== 'read' && sub !== 'delete' && sub !== 'list') return null;

    const scopeArg = flagValue(rest, ['--scope']);
    const titleArg = flagValue(rest, ['--title']);
    let parsedOut: z.infer<typeof memoryCliJsonSchema> | undefined;
    if (output) {
        const jsonStart = output.indexOf('{');
        if (jsonStart >= 0) {
            try {
                const candidate = memoryCliJsonSchema.safeParse(JSON.parse(output.slice(jsonStart)));
                if (candidate.success) parsedOut = candidate.data;
            } catch {
                parsedOut = undefined;
            }
        }
    }

    const scope = parsedOut?.memory?.scope ?? (scopeArg === 'global' || scopeArg === 'project' ? scopeArg : undefined);
    return {
        category: 'memory',
        mutatesState: sub === 'save' || sub === 'delete',
        action: sub,
        scope,
        title: parsedOut?.memory?.title ?? titleArg,
        body: parsedOut?.memory?.body,
        memoryType: parsedOut?.memory?.type,
        replaced: parsedOut?.replaced,
        count: parsedOut?.memories?.length,
    };
}

const SQL_WRITE_RE = /\b(?:INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM|ALTER\s+(?:TABLE|SYSTEM|DATABASE|INDEX)|DROP\s+(?:TABLE|DATABASE|INDEX|VIEW)|CREATE\s+(?:TABLE|INDEX|DATABASE)|TRUNCATE\s+)/i;

const SSH_VALUE_FLAGS = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w']);
const REMOTE_SYSTEM_MUTATORS = new Set(['chmod', 'chown', 'chgrp', 'mkdir', 'rmdir', 'install', 'kill', 'pkill', 'killall', 'reboot', 'shutdown', 'useradd', 'usermod']);
const PKG_MANAGERS = new Set(['apt', 'apt-get', 'yum', 'dnf', 'apk', 'brew']);
const PKG_WRITE_SUBS = new Set(['install', 'remove', 'purge', 'upgrade', 'dist-upgrade', 'autoremove', 'uninstall', 'reinstall']);
const DOCKER_RUN_VALUE_FLAGS = [
    '-a', '--attach', '-c', '--cpu-shares', '-p', '--publish', '-e', '--env', '--env-file', '-v', '--volume', '--mount',
    '-l', '--label', '--label-file', '-u', '--user', '--name', '--network', '--restart',
    '-w', '--workdir', '--entrypoint', '--platform', '-m', '--memory', '--cpus', '--gpus',
    '-h', '--hostname', '--add-host', '--cap-add', '--cap-drop', '--device', '--cidfile',
    '--dns', '--ipc', '--pid', '--uts', '--log-driver', '--log-opt', '--pull', '--security-opt', '--shm-size', '--tmpfs', '--ulimit',
];
const DOCKER_RUN_SHORT_VALUE_FLAGS = new Set(['a', 'c', 'e', 'h', 'l', 'm', 'p', 'u', 'v', 'w']);

function isMutatingRemoteCommand(remoteCmd: string): boolean {
    if (hasShellEdit({ command: remoteCmd })) return true;
    const statements = scanShellStatements(remoteCmd);
    for (const inner of statements) {
        if (inner.redirects.some((r) => !r.operator.startsWith('2') && r.target !== '/dev/null' && !/^\/dev\/std(?:out|err)$/.test(r.target))) {
            return true;
        }
        const prog = programBase(inner.words[0]);
        if (!prog) continue;
        if (REMOTE_SYSTEM_MUTATORS.has(prog)) return true;
        if (PKG_MANAGERS.has(prog) && inner.words.slice(1).some((w) => PKG_WRITE_SUBS.has(w))) return true;
        if (classifyRemoteOps(inner, true) || classifyGit(inner) || classifyForge(inner)) return true;
    }
    return false;
}

function classifyRemoteOps(stmt: ShellStatement, nested = false): RemoteOpsInsight | null {
    const program = programBase(stmt.words[0]);
    const args = stmt.words.slice(1);
    if (!program || args.includes('--help')) return null;

    if (program === 'ssh') {
        if (nested) return null;
        let host: string | undefined;
        const remoteParts: string[] = [];
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (!host) {
                if (SSH_VALUE_FLAGS.has(arg)) {
                    i++;
                    continue;
                }
                if (arg.startsWith('-')) continue;
                host = arg;
            } else {
                remoteParts.push(arg);
            }
        }
        const remoteCmd = remoteParts.join(' ').trim();
        if (!host || !remoteCmd || !isMutatingRemoteCommand(remoteCmd)) return null;
        return {
            category: 'remoteOps',
            mutatesState: true,
            kind: 'ssh',
            host,
            target: host,
            summary: firstNonEmptyLine(remoteCmd, 72),
        };
    }

    if (program === 'systemctl' || program === 'service' || program === 'pm2') {
        const pos = positionalArgs(args, ['-H', '--host', '-M', '--machine']);
        const action = program === 'service' ? pos[1] : pos[0];
        const unit = program === 'service' ? pos[0] : pos[1];
        if (!action || !['restart', 'reload', 'start', 'stop', 'enable', 'disable', 'daemon-reload', 'delete'].includes(action)) {
            return null;
        }
        return {
            category: 'remoteOps',
            mutatesState: true,
            kind: 'service',
            target: [action, unit].filter(Boolean).join(' '),
        };
    }

    if (program === 'systemd-run') {
        const unit = flagValue(args, ['--unit', '-u']);
        return {
            category: 'remoteOps',
            mutatesState: true,
            kind: 'service',
            target: unit ? `systemd-run ${unit}` : 'systemd-run',
        };
    }

    if (program === 'docker' || program === 'docker-compose') {
        const sub = program === 'docker-compose' ? 'compose' : args[0];
        const rest = program === 'docker-compose' ? args : args.slice(1);
        if (sub === 'exec') {
            const joined = rest.join(' ');
            if (/\b(?:psql|mysql|sqlite3)\b/.test(joined) && SQL_WRITE_RE.test(joined)) {
                const container = positionalArgs(rest, ['-u', '--user', '-e', '--env', '-w', '--workdir'])[0];
                const sqlMatch = SQL_WRITE_RE.exec(joined);
                return {
                    category: 'remoteOps',
                    mutatesState: true,
                    kind: 'database',
                    target: container ?? 'database',
                    summary: sqlMatch ? firstNonEmptyLine(joined.slice(sqlMatch.index), 64) : undefined,
                };
            }
            return null;
        }
        if (sub === 'run') {
            let hasRm = false;
            let hasDetach = false;
            let imageIndex = -1;
            for (let i = 0; i < rest.length; i++) {
                const arg = rest[i];
                if (arg === '--') {
                    imageIndex = i + 1;
                    break;
                }
                if (arg === '--rm' || arg === '--rm=true') {
                    hasRm = true;
                    continue;
                }
                if (arg === '--detach' || arg === '--detach=true') {
                    hasDetach = true;
                    continue;
                }
                if (arg.startsWith('--')) {
                    if (DOCKER_RUN_VALUE_FLAGS.includes(arg)) i++;
                    continue;
                }
                if (arg.startsWith('-') && arg.length > 1) {
                    for (let k = 1; k < arg.length; k++) {
                        const ch = arg[k];
                        if (DOCKER_RUN_SHORT_VALUE_FLAGS.has(ch)) {
                            if (k === arg.length - 1) i++;
                            break;
                        }
                        if (ch === 'd') hasDetach = true;
                    }
                    continue;
                }
                imageIndex = i;
                break;
            }
            if (hasRm && !hasDetach) {
                const innerCmd = imageIndex >= 0 ? rest.slice(imageIndex + 1).join(' ') : '';
                if (innerCmd && /\b(?:psql|mysql|sqlite3)\b/.test(innerCmd) && SQL_WRITE_RE.test(innerCmd)) {
                    const sqlMatch = SQL_WRITE_RE.exec(innerCmd);
                    const rawImage = imageIndex >= 0 ? rest[imageIndex] : undefined;
                    const safeImage = rawImage && !rawImage.includes('=') ? rawImage : undefined;
                    return {
                        category: 'remoteOps',
                        mutatesState: true,
                        kind: 'database',
                        target: flagValue(rest.slice(0, imageIndex), ['--name']) ?? safeImage ?? 'database',
                        summary: sqlMatch ? firstNonEmptyLine(innerCmd.slice(sqlMatch.index), 64) : undefined,
                    };
                }
                return null;
            }
            const preImage = imageIndex >= 0 ? rest.slice(0, imageIndex) : rest;
            const rawImage = imageIndex >= 0 ? rest[imageIndex] : undefined;
            const safeImage = rawImage && !rawImage.includes('=') ? rawImage : undefined;
            const candidate = flagValue(preImage, ['--name']) ?? safeImage;
            return {
                category: 'remoteOps',
                mutatesState: true,
                kind: 'container',
                target: ['run', candidate].filter(Boolean).join(' '),
            };
        }
        if (sub === 'stop' || sub === 'rm' || sub === 'restart') {
            const candidate = flagValue(rest, ['--name']) ?? positionalArgs(rest, DOCKER_RUN_VALUE_FLAGS).find((arg) => !arg.includes('='));
            return {
                category: 'remoteOps',
                mutatesState: true,
                kind: 'container',
                target: [sub, candidate].filter(Boolean).join(' '),
            };
        }
        if (sub === 'compose') {
            const composeAction = positionalArgs(rest, ['-f', '--file', '-p', '--project-name'])[0];
            if (composeAction === 'up' || composeAction === 'down' || composeAction === 'restart' || composeAction === 'stop') {
                return {
                    category: 'remoteOps',
                    mutatesState: true,
                    kind: 'container',
                    target: `compose ${composeAction}`,
                };
            }
        }
        return null;
    }

    if (program === 'psql' || program === 'mysql' || program === 'sqlite3') {
        const joined = args.join(' ');
        if (!SQL_WRITE_RE.test(joined)) return null;
        const db = flagValue(args, ['-d', '--dbname', '-D', '--database']) ?? (program === 'sqlite3' ? positionalArgs(args)[0] : undefined);
        const sqlMatch = SQL_WRITE_RE.exec(joined);
        return {
            category: 'remoteOps',
            mutatesState: true,
            kind: 'database',
            target: db ?? program,
            summary: sqlMatch ? firstNonEmptyLine(joined.slice(sqlMatch.index), 64) : undefined,
        };
    }

    return null;
}

const LARK_DOMAINS = new Map<string, LarkCliInsight['domain']>([
    ['docs', 'docs'],
    ['wiki', 'wiki'],
    ['sheets', 'sheets'],
    ['base', 'base'],
    ['task', 'task'],
    ['im', 'im'],
    ['calendar', 'calendar'],
    ['drive', 'drive'],
    ['approval', 'approval'],
    ['mail', 'mail'],
]);
const LARK_WRITE_ACTION_RE = /^\+?(?:create|update|edit|write|append|delete|remove|send|reply|upload|move|copy|patch|add|set|close|complete|approve|reject)/i;
const LARK_URL_RE = /https:\/\/[A-Za-z0-9_.-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/[^\s"'<>]+/;

function classifyLarkCli(stmt: ShellStatement, output?: string): LarkCliInsight | null {
    const program = programBase(stmt.words[0]);
    if (program !== 'lark-cli') return null;
    const args = stmt.words.slice(1);
    if (!args.length || args.includes('--help') || args.includes('--version')) return null;

    const first = args[0]?.toLowerCase() ?? '';
    const domain: LarkCliInsight['domain'] = LARK_DOMAINS.get(first) ?? 'other';
    const action = args[1] ?? first;
    const isApiWrite = first === 'api' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((args[1] ?? '').toUpperCase());
    const mutatesState = isApiWrite || LARK_WRITE_ACTION_RE.test(action);
    const title = flagValue(args, ['--title', '--name', '--summary', '--node-token', '--doc-token', '--token']);
    const joinedArgs = args.join(' ');
    const url = LARK_URL_RE.exec(output ?? '')?.[0] ?? LARK_URL_RE.exec(joinedArgs)?.[0];

    return {
        category: 'lark',
        mutatesState,
        domain,
        action,
        target: title,
        url,
    };
}

const INSIGHT_PRIORITY = {
    forge: 6,
    git: 5,
    memory: 4,
    remoteOps: 3,
    lark: 2,
    verification: 1,
} satisfies Record<ShellCommandInsight['category'], number>;

const shellStatementsOf = (input: ToolInput | undefined): ShellStatement[] => {
    const command = commandText.parse(input?.command);
    return command.trim() ? scanShellStatements(command, commandText.parse(input?.workdir)) : [];
};

export function classifyShellCommand(
    input: ToolInput | undefined,
    output?: string,
    status?: string,
): ShellCommandInsight | null {
    const statements = shellStatementsOf(input);

    let best: ShellCommandInsight | null = null;
    const consider = (candidate: ShellCommandInsight | null) => {
        if (!candidate) return;
        if (!best) {
            best = candidate;
            return;
        }
        if (candidate.mutatesState !== best.mutatesState) {
            if (candidate.mutatesState) best = candidate;
            return;
        }
        if (INSIGHT_PRIORITY[candidate.category] > INSIGHT_PRIORITY[best.category]) {
            best = candidate;
        }
    };

    for (const stmt of statements) {
        if (!stmt.words.length) continue;
        const program = programBase(stmt.words[0]);
        if (program === 'git') consider(classifyGit(stmt, output));
        else if (program === 'gh' || program === 'glab') consider(classifyForge(stmt, output));
        else if (program === 'lark-cli') consider(classifyLarkCli(stmt, output));
        else {
            consider(classifyMemoryCli(stmt, output));
            consider(classifyRemoteOps(stmt));
            consider(classifyVerification(stmt, output, status));
        }
    }

    return best;
}

export const hasMutatingShellCommand = (input: ToolInput | undefined): boolean => {
    const insight = classifyShellCommand(input);
    return insight !== null && insight.mutatesState;
};

export const hasVerificationCommand = (input: ToolInput | undefined): boolean => (
    shellStatementsOf(input).some((stmt) => stmt.words.length > 0 && classifyVerification(stmt) !== null)
);

export const endsWithVerificationCommand = (input: ToolInput | undefined): boolean => {
    const last = shellStatementsOf(input).filter((stmt) => stmt.words.length > 0).at(-1);
    return last !== undefined && classifyVerification(last) !== null;
};

const WORK_TREE_FROM_GIT = new Set(['merge', 'pull', 'rebase', 'cherry-pick', 'revert', 'am', 'switch']);
const RESET_WORK_TREE = new Set(['--hard', '--merge', '--keep']);

export const movesWorkTreeWithGit = (input: ToolInput | undefined): boolean => shellStatementsOf(input).some((stmt) => {
    if (programBase(stmt.words[0]) !== 'git') return false;
    const { sub, rest } = gitSubcommand(stmt);
    if (!sub || rest.includes('--help')) return false;
    if (sub === 'reset') return rest.some((arg) => RESET_WORK_TREE.has(arg));
    if (sub === 'stash') return rest[0] !== 'list' && rest[0] !== 'show';
    if (sub === 'checkout') return !rest.includes('--') && positionalArgs(rest, ['-b', '-B', '--orphan']).length > 0;
    return WORK_TREE_FROM_GIT.has(sub);
});
