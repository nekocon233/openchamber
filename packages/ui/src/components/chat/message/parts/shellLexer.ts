import { isAbsoluteFilePath, toAbsoluteFilePath } from '@/lib/path-utils';

export const generatedTempDir = /^\/(?:private\/|var\/)?tmp\/[\w.-]+\.([a-zA-Z0-9]{6,12})$/;
export const claudeScratchpad = /^\/(?:private\/|var\/)?tmp\/claude-\d+(?:\/|$)/;
const tempRootDirectory = /^\/(?:private\/|var\/)?tmp\/[^/]+/;

export const isBrowserRunDirectory = (path: string): boolean => {
    const suffix = generatedTempDir.exec(path)?.[1];
    return Boolean(suffix && /[A-Z0-9]/.test(suffix)
        && /[-_/](?:proof|check|verify|replay|display|screenshots?|playwright|visuals?)\.[a-z0-9]+$/i.test(path));
};

export type ShellRedirect = {
    operator: string;
    target: string;
};

export type ShellStatement = {
    words: string[];
    directory: string;
    redirects: ShellRedirect[];
    hereDoc?: {
        program: string;
        quoted: boolean;
        closed: boolean;
        body: string;
        literal: boolean;
    };
};

const SHELL_WRAPPERS = new Set(['command', 'env', 'sudo', 'exec', 'then', 'do', 'else', 'timeout', 'nohup', 'time']);

const WRAPPER_VALUE_FLAGS = new Map<string, ReadonlySet<string>>([
    ['sudo', new Set(['-u', '-g', '-C', '-U', '-h', '-p', '-r', '-t', '-T', '-D', '-R', '--user', '--group', '--close-from', '--other-user', '--host', '--prompt', '--role', '--type', '--command-timeout', '--chdir', '--chroot'])],
    ['env', new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string'])],
    ['exec', new Set(['-a'])],
    ['timeout', new Set(['-k', '-s', '--kill-after', '--signal'])],
]);

export type ShellWrapperState = {
    name: string;
    expectValue: boolean;
    needsDuration: boolean;
};

type ShellWrapperStep = {
    consumed: boolean;
    next: ShellWrapperState | null;
};

export const advanceShellWrapper = (
    word: string,
    active: ShellWrapperState | null,
): ShellWrapperStep => {
    if (active) {
        if (active.expectValue) {
            return { consumed: true, next: { ...active, expectValue: false } };
        }
        if (word === '--') {
            return { consumed: true, next: null };
        }
        if (active.name === 'env' && /^[A-Za-z_]\w*=/.test(word)) {
            return { consumed: true, next: active };
        }
        if (word.startsWith('-')) {
            const valueFlags = WRAPPER_VALUE_FLAGS.get(active.name);
            return {
                consumed: true,
                next: valueFlags?.has(word) ? { ...active, expectValue: true } : active,
            };
        }
        if (active.needsDuration && /^\d+(?:\.\d+)?[smhd]?$/.test(word)) {
            return { consumed: true, next: null };
        }
    }
    if (SHELL_WRAPPERS.has(word)) {
        if (word === 'then' || word === 'do' || word === 'else') {
            return { consumed: true, next: null };
        }
        return { consumed: true, next: { name: word, expectValue: false, needsDuration: word === 'timeout' } };
    }
    return { consumed: false, next: null };
};

const SHELL_TOKENS = /#[^\n]*|<<-?[ \t]*['"]?([\w-]+)['"]?|\d*>>?&\d+|\d*>>?|[\n;|&()]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\\r?\n|\\.|[^\s'"\\<>;|&()])+/g;

const unquoteShellWord = (word: string): string => (
    word.replace(/^(['"])([\s\S]*)\1$/, '$2').replace(/\\([ \t])/g, '$1')
);

const resolveShellPath = (targetPath: string, directory: string): string => {
    if (!directory || /^(?:[/~]|[a-zA-Z]:[\\/])/.test(targetPath)) return targetPath;
    if (targetPath.startsWith('$') && !/^\$(?:\{\w+\}|\w+)[.-][^/]*$/.test(targetPath)) return targetPath;
    if (isAbsoluteFilePath(directory)) return toAbsoluteFilePath(directory, targetPath);
    return `${directory.replace(/\/$/, '')}/${targetPath.replace(/^\.\//, '')}`;
};

export const isThrowawayScriptPath = (path: string, directory: string): boolean => {
    const location = resolveShellPath(path, directory);
    if (claudeScratchpad.test(location)) return true;
    const root = tempRootDirectory.exec(location)?.[0];
    return root !== undefined && generatedTempDir.test(root);
};

const expandAssignedVariable = (rawToken: string, vars: ReadonlyMap<string, string>): string => {
    const word = unquoteShellWord(rawToken);
    if (!vars.size || rawToken.startsWith("'")) return word;
    const variable = /^"?\$(?:\{(\w+)\}|(\w+))"?(?=\/|$)/.exec(word);
    const base = variable && vars.get(variable[1] ?? variable[2]);
    return base && variable ? base + word.slice(variable[0].length) : word;
};

export function scanShellStatements(command: string, initialDirectory = ''): ShellStatement[] {
    const source = `${command}\n`;
    const statements: ShellStatement[] = [];
    const tokens = new RegExp(SHELL_TOKENS.source, 'g');
    const words: string[] = [];
    let redirects: ShellRedirect[] = [];
    const scopes: { directory: string; previous: string; vars: Map<string, string> }[] = [];
    let vars = new Map<string, string>();
    let directory = initialDirectory;
    let previous = '';
    let redirectOp = '';
    let activeWrapper: ShellWrapperState | null = null;
    let pendingHereDoc: { end: string; program: string; quoted: boolean; stripTabs: boolean; statement?: ShellStatement } | undefined;

    const flushStatement = (): ShellStatement | undefined => {
        activeWrapper = null;
        if (!words.length && !redirects.length) return undefined;
        const [program] = words;
        if (program === 'cd') {
            const target = words.length > 1 ? words[words.length - 1] : '';
            const next = target === '-' ? previous : target ? resolveShellPath(target, directory) : directory;
            previous = directory;
            directory = next;
            words.length = 0;
            redirects = [];
            return undefined;
        }
        const statement: ShellStatement = {
            words: [...words],
            directory,
            redirects,
        };
        statements.push(statement);
        words.length = 0;
        redirects = [];
        return statement;
    };

    for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
        const [raw, delimiter] = match;
        const token = raw.startsWith("'") ? raw : raw.replace(/\\\r?\n/g, '');
        if (!token || token.startsWith('#')) continue;
        if (/^\d*>>?&/.test(token)) continue;
        if (delimiter) {
            pendingHereDoc = {
                end: delimiter,
                program: words[0] ?? '',
                quoted: /['"]/.test(token),
                stripTabs: token.startsWith('<<-'),
            };
            continue;
        }
        if (/^\d*>>?$/.test(token)) {
            redirectOp = token;
            continue;
        }
        if (/^[\n;|&()]$/.test(token)) {
            const stmt = flushStatement();
            if (pendingHereDoc && !pendingHereDoc.statement && stmt) {
                pendingHereDoc.statement = stmt;
            }
            if (token === '(') {
                scopes.push({ directory, previous, vars });
                vars = new Map(vars);
            } else if (token === ')') {
                const parent = scopes.pop();
                if (parent) ({ directory, previous, vars } = parent);
            }
            if (token === '\n' && pendingHereDoc) {
                const start = tokens.lastIndex;
                let end = start;
                let closed = false;
                while (tokens.lastIndex < source.length) {
                    end = tokens.lastIndex;
                    const nextNl = source.indexOf('\n', end);
                    tokens.lastIndex = nextNl === -1 ? source.length : nextNl + 1;
                    const line = source.slice(end, nextNl === -1 ? source.length : nextNl).replace(/\r$/, '');
                    if ((pendingHereDoc.stripTabs ? line.replace(/^\t+/, '') : line) === pendingHereDoc.end) {
                        closed = true;
                        break;
                    }
                }
                const rawBody = source.slice(start, end);
                const body = pendingHereDoc.stripTabs ? rawBody.replace(/^\t+/gm, '') : rawBody;
                const literal = pendingHereDoc.quoted || !/[$\\\x60]/.test(body);
                if (pendingHereDoc.statement) {
                    pendingHereDoc.statement.hereDoc = {
                        program: pendingHereDoc.program,
                        quoted: pendingHereDoc.quoted,
                        closed,
                        body,
                        literal,
                    };
                }
                pendingHereDoc = undefined;
            }
            redirectOp = '';
            continue;
        }

        const assignment = !redirectOp && (!words.length || words[0] === 'export') && /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(token);
        if (assignment) {
            const value = expandAssignedVariable(assignment[2], vars);
            vars.set(assignment[1], value);
            continue;
        }

        const word = expandAssignedVariable(token, vars);
        if (redirectOp) {
            redirects.push({ operator: redirectOp, target: word });
            redirectOp = '';
            continue;
        }

        if (!words.length) {
            const step = advanceShellWrapper(word, activeWrapper);
            activeWrapper = step.next;
            if (step.consumed) continue;
        }
        words.push(word);
    }

    flushStatement();
    return statements;
}
