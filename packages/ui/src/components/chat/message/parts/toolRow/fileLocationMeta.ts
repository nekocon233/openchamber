import {
    isAbsoluteFilePath,
    isFilePathWithinDirectory,
    normalizeFilePath,
    toAbsoluteFilePath,
} from '@/lib/path-utils';
import { getRelativePath } from './toolPaths';

export type FileLocationBadge =
    | { kind: 'worktree'; label: string }
    | { kind: 'repo'; label: string }
    | { kind: 'memory' }
    | { kind: 'config' };

export type CriticalFileKind = 'workflow' | 'env' | 'deps' | 'schema' | 'rules';

export type FileLocationMeta = {
    location: FileLocationBadge | null;
    displayPath: string;
    criticalKind: CriticalFileKind | null;
    warning: boolean;
};

const isCaseInsensitivePath = (normalized: string): boolean => (
    /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')
);

const isNonRepoParentDir = (parentDir: string): boolean => (
    parentDir === '/'
    || /^[A-Za-z]:\/$/.test(parentDir)
    || /^\/\/[^/]+\/$/.test(parentDir)
    || /^\/(?:tmp|var\/tmp|private\/tmp)\/$/i.test(parentDir)
);

type CriticalFileDetection = {
    kind: CriticalFileKind | null;
    warning: boolean;
};

const detectCriticalKind = (normalizedPath: string): CriticalFileDetection => {
    if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(normalizedPath) || /(?:^|\/)\.gitlab-ci\.ya?ml$/i.test(normalizedPath)) {
        return { kind: 'workflow', warning: false };
    }
    if (/^\/etc\//i.test(normalizedPath)) {
        return { kind: 'env', warning: true };
    }
    if (/(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.env)$/i.test(normalizedPath)) {
        return { kind: 'env', warning: true };
    }
    if (/(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|(?:docker-)?compose[^/]*\.ya?ml)$/i.test(normalizedPath)) {
        return { kind: 'env', warning: false };
    }
    if (/(?:^|\/)(?:package\.json|package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|pyproject\.toml|requirements[^/]*\.txt)$/i.test(normalizedPath)) {
        return { kind: 'deps', warning: false };
    }
    if (/(?:^|\/)(?:migrations?\/.+|[^/]+\.sql|schema\.prisma)$/i.test(normalizedPath)) {
        return { kind: 'schema', warning: false };
    }
    if (/(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|MEMORY\.md|SKILL\.md)$/i.test(normalizedPath)) {
        return { kind: 'rules', warning: false };
    }
    return { kind: null, warning: false };
};

export function analyzeFileLocation(rawPath: string, currentDirectory: string): FileLocationMeta {
    const trimmed = rawPath.trim();
    const currentNorm = normalizeFilePath(currentDirectory);
    const normalized = trimmed
        ? (currentNorm && !isAbsoluteFilePath(trimmed)
            ? toAbsoluteFilePath(currentNorm, trimmed)
            : normalizeFilePath(trimmed))
        : '';
    const critical = detectCriticalKind(normalized);
    const defaultDisplay = getRelativePath(rawPath, currentDirectory);

    if (!normalized) {
        return { location: null, displayPath: defaultDisplay, criticalKind: critical.kind, warning: critical.warning };
    }

    const claudeMemory = /\/\.claude\/projects\/[^/]+\/memory\/(.+)$/.exec(normalized);
    if (claudeMemory?.[1]) {
        return {
            location: { kind: 'memory' },
            displayPath: claudeMemory[1],
            criticalKind: critical.kind ?? 'rules',
            warning: false,
        };
    }

    const insideCurrent = Boolean(currentNorm && isFilePathWithinDirectory(normalized, currentNorm));

    if (!insideCurrent) {
        if (normalized.startsWith('/etc/')) {
            return {
                location: { kind: 'config' },
                displayPath: normalized,
                criticalKind: critical.kind ?? 'env',
                warning: true,
            };
        }
        const dotConfig = /\/\.config\/([^/]+\/.+)$/.exec(normalized);
        if (dotConfig?.[1]) {
            return {
                location: { kind: 'config' },
                displayPath: dotConfig[1],
                criticalKind: critical.kind,
                warning: critical.warning,
            };
        }

        const worktreeMatch = /(?:^|\/)(?:[^/]+-worktrees|\.?worktrees)\/([^/]+)\/(.+)$/.exec(normalized);
        if (worktreeMatch?.[1] && worktreeMatch[2]) {
            return {
                location: { kind: 'worktree', label: worktreeMatch[1] },
                displayPath: worktreeMatch[2],
                criticalKind: critical.kind,
                warning: critical.warning,
            };
        }

        if (currentNorm) {
            const parentSlash = currentNorm.lastIndexOf('/');
            if (parentSlash > 0) {
                const parentDir = currentNorm.slice(0, parentSlash + 1);
                if (!isNonRepoParentDir(parentDir)) {
                    const caseInsensitive = isCaseInsensitivePath(currentNorm) || isCaseInsensitivePath(normalized);
                    const matchesParent = caseInsensitive
                        ? normalized.toLowerCase().startsWith(parentDir.toLowerCase())
                        : normalized.startsWith(parentDir);
                    if (matchesParent) {
                        const rest = normalized.slice(parentDir.length);
                        const slash = rest.indexOf('/');
                        if (slash > 0) {
                            const sibling = rest.slice(0, slash);
                            const rel = rest.slice(slash + 1);
                            if (sibling && rel && !sibling.endsWith('-worktrees')) {
                                return {
                                    location: { kind: 'repo', label: sibling },
                                    displayPath: rel,
                                    criticalKind: critical.kind,
                                    warning: critical.warning,
                                };
                            }
                        }
                    }
                }
            }
        }
    }

    return {
        location: null,
        displayPath: defaultDisplay,
        criticalKind: critical.kind,
        warning: critical.warning,
    };
}
