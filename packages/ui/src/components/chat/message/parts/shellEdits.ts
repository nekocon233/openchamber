import { z } from 'zod';
import type { ToolInput } from '@/lib/opencode/model';
import { isAbsoluteFilePath, isFilePathWithinDirectory, toAbsoluteFilePath } from '@/lib/path-utils';
import { advanceShellWrapper, generatedTempDir, isBrowserRunDirectory, scanShellStatements, type ShellWrapperState } from './shellLexer';
import { isToolDiffPreviewOversized } from './toolDiffPreview';
import { literalOutput, patchInput, sedReplacement } from './shellInputPreview';
import { scriptEdits, type ShellEdit } from './shellScriptEdits';

export type { ShellEdit };

const commandText = z.string().catch('');
const writers = new Set(['cp', 'mv', 'rm', 'unlink', 'touch', 'truncate', 'ln', 'chmod', 'chown', 'tee']);
const interpreter = /^(?:python(?:\d+(?:\.\d+)?)?|node|nodejs|bun|deno)$/;
const streamTarget = /^(?:\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)|nul|&\d+|\/(?:private\/|var\/)?tmp\/.*\.log)$/i;
const scratchpad = /^\/(?:private\/|var\/)?tmp\/claude-\d+(?:\/|$)/;
const tempPath = /^\/(?:private\/|var\/)?tmp\//;
const reportVariable = /^(?:reports?|logs?)(?:_?dir)?$/i;
const reportFile = /\.(?:jsonl?|log|txt|out|err)$/i;
const mktemp = /^\$\(mktemp( -d)?(?: \/(?:private\/|var\/)?tmp\/(?:claude-\d+\/)?[\w.-]*XXX)?\)$/;
const tempRootLog = /^\/(?:private\/|var\/)?tmp\/[^/]+\.log$/i;
const xargsOptions = new Set(['-I', '-n', '-P', '-L', '-d', '-s', '-E', '--replace', '--max-args', '--max-procs']);

type TempBinding = { path: string; generated?: 'file' | 'directory' };
type ShellScope = {
    workdir: string;
    directory: string;
    previous: string;
    tempPaths: Map<string, TempBinding>;
};

const isTempReport = (path: string, scope: ShellScope, redirectProgram?: string): boolean => {
    if (!tempPath.test(path) && !path.startsWith('$')) return false;
    if (!reportFile.test(path) && !(redirectProgram && /\.(?:md|baseline|current)$|\/[^/.]+$/i.test(path))) return false;
    const slash = path.lastIndexOf('/');
    if (slash < 0) return false;
    const parent = path.slice(0, slash);
    if (parent === scope.directory || scope.directory.startsWith(parent + '/')) return false;
    if (parent.startsWith('$')) return scope.tempPaths.get(parent.slice(1))?.generated === 'directory';
    const suffix = generatedTempDir.exec(parent)?.[1];
    if (!suffix) return false;
    if ((redirectProgram === 'gh' || redirectProgram === 'glab') && /[A-Z0-9]/.test(suffix)) return true;
    for (const [name, binding] of scope.tempPaths) {
        if (binding.path === parent && reportVariable.test(name)) return true;
    }
    return false;
};

const readsLocalSession = (words: string[]) => words[0] === 'curl'
    && words.some((arg) => /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/api\/session\/?(?:\?|$)/.test(arg));

const isVerificationOutput = (words: string[], target: string, scope: ShellScope, sessionPipe = false): boolean => {
    if (!tempPath.test(target)) return false;
    const slash = target.lastIndexOf('/');
    const parent = target.slice(0, slash);
    if (!isBrowserRunDirectory(parent)) return false;
    const name = target.slice(slash + 1);
    const [program, action] = words;
    if (program === 'curl' || program === 'tee' || program === 'bun') {
        if (isFilePathWithinDirectory(target, scope.workdir) || isFilePathWithinDirectory(target, scope.directory)) return false;
        if (program === 'bun') return action === 'test' && name.endsWith('.out');
        return name === 'session.json' && (program === 'tee' ? sessionPipe : readsLocalSession(words));
    }
    const device = /^(?:[\w.-]+-)?(mobile|desktop)\.log$/i.exec(name);
    if (!device || !/^node(?:js)?$/.test(program)) return false;
    const script = words.slice(1).find((arg) => !arg.startsWith('-'));
    return Boolean(script && /^(?:\.\/)?(?:check|verify|test)\.[cm]?js$/.test(script) && words.includes(device[1]));
};

const conflictStages = ['', 'base', 'ours', 'theirs'];

export const conflictCommand = (input: ToolInput): string | null => {
    const command = commandText.parse(input.command);
    return command.includes('<<<<<<<') && command.includes('re.finditer(') && !isToolDiffPreviewOversized(command)
        ? command : null;
};

const conflictSource = (words: string[]) => {
    if (words[0] !== 'git') return null;
    const show = words[1] === '-C' ? 3 : 1;
    if (words[show] !== 'show' || words.length !== show + 2) return null;
    return /^:([123]):(.+)$/.exec(words[show + 1]);
};

const conflictSnapshots = (command: string, workdir: string) => {
    if (!command.includes('show') || !/:[123]:/.test(command)) return null;
    const groups = new Map<string, Map<string, string>>();
    for (const { words, redirects, directory } of scanShellStatements(command, workdir)) {
        const source = conflictSource(words);
        if (!source) continue;
        const root = words[1] === '-C' ? resolvePath(words[2], directory) : directory;
        for (const { operator, target } of redirects) {
            if ((operator !== '>' && operator !== '1>') || !tempPath.test(target) || /\/\.{1,2}\//.test(target)) continue;
            if (isFilePathWithinDirectory(target, workdir) || isFilePathWithinDirectory(target, root)) continue;
            const side = /([/_.-])(base|ours|theirs)(\.[\w.-]+)?$/i.exec(target);
            if (!side || side[2].toLowerCase() !== conflictStages[Number(source[1])]) continue;
            const template = target.slice(0, side.index + 1) + (side[3] ?? '');
            const key = JSON.stringify([root, source[2], template]);
            const group = groups.get(key) ?? new Map<string, string>();
            group.set(source[1], target);
            groups.set(key, group);
        }
    }
    const snapshots = new Set<string>();
    for (const group of groups.values()) {
        if (group.size < 2) continue;
        for (const target of group.values()) snapshots.add(target);
    }
    return snapshots;
};

const scriptKey = (path: string, scope: ShellScope) => path.startsWith('$') ? scope.tempPaths.get(path.slice(1)) ?? path : path;

const operandEntries = (args: string[], takesValue: string[] = []): { value: string; index: number }[] => {
    const entries: { value: string; index: number }[] = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--') {
            for (let tail = index + 1; tail < args.length; tail++) entries.push({ value: args[tail], index: tail });
            return entries;
        }
        if (takesValue.includes(arg)) index++;
        else if (!arg.startsWith('-')) entries.push({ value: arg, index });
    }
    return entries;
};

const operands = (args: string[], takesValue: string[] = []): string[] => (
    operandEntries(args, takesValue).map((entry) => entry.value)
);

function* targets(action: ShellEdit['action'], paths: string[]): Generator<ShellEdit> {
    if (!paths.length) yield { action };
    for (const path of paths) yield { action, path };
}

const baseNameOf = (filePath: string): string => {
    const trimmed = filePath.replace(/[\\/]+$/, '');
    const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
};

const hasRecursiveFlag = (args: string[]): boolean => (
    args.some((arg) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(arg))
);

const hasTargetDirectoryFlag = (args: string[]): boolean => (
    args.some((arg) => arg === '-t' || arg === '--target-directory' || arg.startsWith('--target-directory=') || /^-t.+/.test(arg))
);

const isDirectoryTarget = (destination: string): boolean => (
    destination.endsWith('/')
    || destination.endsWith('\\')
    || destination === '.'
    || destination === '..'
    || destination.endsWith('/.')
    || destination.endsWith('/..')
);

const joinDirectoryTarget = (directory: string, name: string): string => {
    if (!name) return directory;
    return directory.endsWith('/') || directory.endsWith('\\') ? `${directory}${name}` : `${directory}/${name}`;
};

function* transferEdits(action: 'move' | 'copy', args: string[], paths: string[]): Generator<ShellEdit> {
    if (hasTargetDirectoryFlag(args) || paths.length < 2) {
        yield { action };
        return;
    }
    const destination = paths[paths.length - 1];
    const sources = paths.slice(0, -1);
    const destIsDir = isDirectoryTarget(destination);
    if (sources.length === 1 && !destIsDir) {
        yield { action, from: sources[0], path: destination };
        return;
    }
    if (destIsDir) {
        for (const source of sources) {
            const name = baseNameOf(source);
            yield { action, from: source, path: joinDirectoryTarget(destination, name) };
        }
        return;
    }
    yield { action };
}

function* commandEdits(
    words: string[],
    singleQuoted: readonly boolean[],
    scope: ShellScope,
    scripts: ReadonlyMap<string | TempBinding, string>,
): Generator<ShellEdit> {
    const [program, ...args] = words;
    const argSingleQuoted = singleQuoted.slice(1);
    if (!program || args.includes('--help') || args.includes('--version')) return;
    if (program === 'apply_patch' || (program === 'patch' && !args.includes('--dry-run'))) {
        yield { action: 'edit' };
        return;
    }
    if (!args.length) return;
    if (writers.has(program)) {
        const valueFlags = program === 'touch'
            ? ['-t', '-d', '-r', '--reference', '--date']
            : program === 'truncate'
                ? ['-s', '--size']
                : [];
        const paths = operands(args, valueFlags);
        if (program === 'tee') {
            for (const path of paths) if (!streamTarget.test(path)) yield { action: 'write', path };
        } else if (program === 'rm' || program === 'unlink') {
            const recursive = program === 'rm' && hasRecursiveFlag(args);
            for (const edit of targets('delete', operands(args))) yield recursive ? { ...edit, recursive: true } : edit;
        } else if (program === 'touch') {
            yield* targets(args.includes('-c') || args.includes('--no-create') ? 'edit' : 'create', paths);
        } else if (program === 'cp') {
            yield* transferEdits('copy', args, paths);
        } else if (program === 'mv') {
            yield* transferEdits('move', args, paths);
        } else if (program === 'ln') {
            const literalDestination = paths.length === 2 && !hasTargetDirectoryFlag(args) && !isDirectoryTarget(paths[1]);
            yield { action: 'write', path: literalDestination ? paths[1] : undefined };
        } else {
            yield* targets('edit', program === 'truncate' ? paths : operands(args).slice(1));
        }
        return;
    }
    if (program === 'sed' || program === 'gsed' || program === 'perl' || program === 'ruby') {
        if (!args.some((arg) => /^(-[a-zA-Z]*i|--in-place(?:=|$))/.test(arg))) return;
        const flags = ['-e', '-f', '--expression', '--file'];
        const entries = operandEntries(args, flags);
        if (entries[0]?.value === '' && args.includes('-i')) entries.shift();
        const scriptFlags = args.filter((arg) => /^(-[ef]|--(?:expression|file)(?:=|$))/.test(arg));
        const simple = (program === 'sed' || program === 'gsed') && !args.some((arg) => /^(-[a-zA-Z]*[rE]|--regexp-extended)/.test(arg));
        let expression: string | undefined;
        let exprSingleQuoted = false;
        if (!scriptFlags.length) {
            const first = entries.shift();
            expression = first?.value;
            exprSingleQuoted = first ? Boolean(argSingleQuoted[first.index]) : false;
        } else if (scriptFlags.length === 1 && scriptFlags[0] === '-e') {
            const exprIndex = args.indexOf('-e') + 1;
            expression = args[exprIndex];
            exprSingleQuoted = Boolean(argSingleQuoted[exprIndex]);
        }
        const paths = entries.map((entry) => entry.value);
        const preview = simple && expression ? () => sedReplacement(expression, exprSingleQuoted) : undefined;
        for (const edit of targets('edit', paths)) yield { ...edit, preview };
        return;
    }
    if (program === 'git') {
        const offset = args[0] === '-C' ? 2 : 0;
        const action = args[offset];
        if ((action === 'rm' || action === 'mv') && args.some((arg) => ['-n', '--dry-run', '--cached'].includes(arg))) return;
        if (action === 'apply' && !args.some((arg) => ['--check', '--stat', '--numstat', '--summary'].includes(arg))) {
            yield { action: 'edit' };
        } else if (action === 'restore' || action === 'mv' || action === 'rm' || (action === 'checkout' && args.includes('--'))) {
            const tail = args.slice(args.includes('--') ? args.indexOf('--') + 1 : offset + 1);
            const names = operands(tail, ['--source', '-s']);
            if (action === 'mv') {
                for (const edit of transferEdits('move', tail, names)) {
                    yield offset ? inDirectory(edit, args[1]) : edit;
                }
            } else {
                const recursive = action === 'rm' && hasRecursiveFlag(tail);
                for (const edit of targets(action === 'rm' ? 'delete' : 'edit', names)) {
                    const tagged = recursive ? { ...edit, recursive: true } : edit;
                    yield offset ? inDirectory(tagged, args[1]) : tagged;
                }
            }
        }
    } else if (interpreter.test(program)) {
        const flag = args.findIndex((arg) => ['-c', '-e', '--eval', 'eval'].includes(arg));
        if (flag >= 0) yield* scriptEdits(args[flag + 1] ?? '', scope);
        else if (scripts.size) {
            const script = args.find((arg) => !arg.startsWith('-'));
            const source = script && scripts.get(scriptKey(resolvePath(script, scope.directory), scope));
            if (source) yield* scriptEdits(source, scope);
        }
    }
}

const resolvePath = (path: string, directory: string): string => {
    if (!directory || /^(?:[/~]|[a-zA-Z]:[\\/])/.test(path)) return path;
    if (path.startsWith('$') && !/^\$(?:\{\w+\}|\w+)[.-][^/]*$/.test(path)) return path;
    if (isAbsoluteFilePath(directory)) return toAbsoluteFilePath(directory, path);
    return directory.replace(/\/$/, '') + '/' + path.replace(/^\.\//, '');
};

export const shellFileExcerpt = (command: string, workdir: string | undefined, path: string, output: string): string | null => {
    if (/[<>`&]|\$\(|\|\|/.test(command) || isToolDiffPreviewOversized(output)) return null;
    let read: string | undefined;
    const lines = output.replace(/\r\n/g, '\n').split('\n');
    let first = 0;
    let last = lines.length - (lines.at(-1) === '' ? 1 : 0);
    const steps = scanShellStatements(command, workdir);
    for (const [index, { words, directory }] of steps.entries()) {
        const [program, arg, range, pathArg] = words;
        if (!index && /^git status --short(?: --branch)?$/.test(words.join(' '))) {
            while (first < last && /^(?:##|[ MADRCUT?!]{2}) /.test(lines[first])) first++;
        } else if (!read && program === 'date' && (words.length === 1 || (arg === '-Is' && words.length === 2))) {
            first++;
        } else if (!read && program === 'tail' && arg === '-n' && /^\d+$/.test(range) && words.length === 4 && pathArg.endsWith('.log')) {
            first += Number(range);
        } else if (read && program === 'stat' && arg === '-c' && range === '%y' && words.length === 4) {
            last--;
        } else if (read && index === steps.length - 1 && words.join(' ') === 'git diff --check') {
            break;
        } else if (program === 'cat' && words.length === 2 && !read) {
            read = resolvePath(arg, directory);
        } else if (program === 'sed' && arg === '-n' && /^\d+(?:,\d+)?p$/.test(range)) {
            if (words.length === 4 && !read) read = resolvePath(pathArg, directory);
            else if (words.length !== 3 || steps[index - 1]?.words[0] !== 'cat') return null;
        } else return null;
    }
    return read === path ? lines.slice(first, last).join('\n') : null;
};

const inDirectory = (edit: ShellEdit, directory: string): ShellEdit => {
    if (!directory) return edit;
    const nextPath = edit.path ? resolvePath(edit.path, directory) : edit.path;
    const nextFrom = edit.from ? resolvePath(edit.from, directory) : edit.from;
    return nextPath !== edit.path || nextFrom !== edit.from
        ? { ...edit, path: nextPath, from: nextFrom }
        : edit;
};

function* patchEdits(lines: string[]): Generator<ShellEdit> {
    let found = false;
    for (const [index, line] of lines.entries()) {
        const match = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
        if (!match) continue;
        found = true;
        yield {
            action: match[1] === 'Add' ? 'create' : match[1] === 'Delete' ? 'delete' : 'edit',
            path: /^\*\*\* Move to: (.+)$/.exec(lines[index + 1] ?? '')?.[1] ?? match[2],
            patch: true, preview: () => patchInput(lines, index + 1),
        };
    }
    if (!found) yield { action: 'edit' };
}

const unquote = (word: string) => word.replace(/^(['"])([\s\S]*)\1$/, '$2').replace(/\\([ \t])/g, '$1');

const normalizeTempPath = (path: string) => tempPath.test(path) && path.includes('/..')
    ? toAbsoluteFilePath('/', path.slice(1)) : path;

const isScratchPath = (path: string, scope: ShellScope) => scratchpad.test(normalizeTempPath(path))
    || (path.startsWith('$') && scope.tempPaths.get(path.slice(1))?.generated !== undefined);

const shellWord = (token: string, tempPaths: ReadonlyMap<string, TempBinding>) => {
    const word = unquote(token);
    if (!tempPaths.size) return normalizeTempPath(word);
    if (token.startsWith("'")) return word.startsWith('$') ? token : normalizeTempPath(word);
    const variable = /^"?\$(?:\{(\w+)\}|(\w+))"?(?=[/.-]|$)/.exec(word);
    if (!variable) return normalizeTempPath(word);
    const name = variable[1] ?? variable[2];
    const base = tempPaths.get(name);
    if (!base) return normalizeTempPath(word);
    return normalizeTempPath(base.path + word.slice(variable[0].length));
};

function* requestedEdits(input: ToolInput, scope: ShellScope): Generator<ShellEdit> {
    const command = commandText.parse(input.command) + '\n';
    const tokens = /#[^\n]*|<<-?[ \t]*['"]?([\w-]+)['"]?|\d*>>?&\d+|\d*>>?|[\n;|&()]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\$\((?:mktemp(?: [\w./-]+)*|basename (?:"\$\w+"|\$\w+))\)|\\\r?\n|\\.|[^\s'"\\<>;|&()])+/g;
    const words: string[] = [];
    const singleQuoted: boolean[] = [];
    const scopes: ShellScope[] = [];
    const assignments: RegExpExecArray[] = [];
    const captures = new Set<string>();
    const snapshots = conflictSnapshots(command, scope.directory);
    const scripts = new Map<string | TempBinding, string>();
    let sessionPipe = false;
    let outputPath = '';
    let hereDoc: { end: string; program: string; quoted: boolean; stripTabs: boolean; target?: string } | undefined;
    let redirect = '';
    let activeWrapper: ShellWrapperState | null = null;
    for (let match = tokens.exec(command); match; match = tokens.exec(command)) {
        const [raw, delimiter] = match;
        const token = raw.startsWith("'") ? raw : raw.replace(/\\\r?\n/g, '');
        if (!token || token.startsWith('#')) continue;
        if (/^\d*>>?&/.test(token)) {
            if (/^1?>/.test(token)) outputPath = '';
            continue;
        }
        if (delimiter) {
            hereDoc = { end: delimiter, program: words[0], quoted: /['"]/.test(token), stripTabs: token.startsWith('<<-') };
            continue;
        }
        if (/^\d*>>?$/.test(token)) {
            redirect = token;
            continue;
        }
        if (/^[\n;|&()]$/.test(token)) {
            const [program] = words;
            if (!program || program === 'export') {
                for (const [, name, value] of assignments) {
                    const path = shellWord(value, scope.tempPaths);
                    const generated = !value.startsWith("'") && mktemp.exec(path);
                    if (generated) scope.tempPaths.set(name, { path: '$' + name, generated: generated[1] ? 'directory' : 'file' });
                    else if (tempPath.test(path)) scope.tempPaths.set(name, { path });
                    else scope.tempPaths.delete(name);
                }
            }
            assignments.length = 0;
            if (hereDoc?.program === 'cat' && hereDoc.target === undefined) {
                hereDoc.target = isScratchPath(outputPath, scope) || words.slice(1).every((arg) => arg === '-') ? outputPath : '';
            }
            if (program === 'cd') {
                const target = words.length > 1 ? words[words.length - 1] : '';
                const next = target === '-' ? scope.previous : target && resolvePath(target, scope.directory);
                scope.previous = scope.directory;
                scope.directory = next;
            } else if (!(hereDoc && program === 'apply_patch')) {
                for (const edit of commandEdits(words, singleQuoted, scope, scripts)) {
                    const resolved = inDirectory(edit, scope.directory);
                    const copiesReport = resolved.action === 'copy' && resolved.from && isTempReport(resolved.from, scope);
                    if ((program === 'tee' || copiesReport) && resolved.path
                        && (isTempReport(resolved.path, scope) || isVerificationOutput(words, resolved.path, scope, sessionPipe))) {
                        captures.add(resolved.path);
                        continue;
                    }
                    if (resolved.action === 'delete' && resolved.path && captures.has(resolved.path)
                        && (snapshots?.has(resolved.path) || isTempReport(resolved.path, scope, program))) continue;
                    yield resolved;
                }
                if (outputPath && (program === 'echo' || program === 'printf')) {
                    const after = literalOutput(words);
                    if (after) yield { action: 'write', path: outputPath, preview: () => [{ before: '', after }] };
                }
            }
            if (token === '(') {
                scopes.push({ ...scope, tempPaths: new Map(scope.tempPaths) });
            }
            if (token === ')') {
                const parent = scopes.pop();
                if (parent) Object.assign(scope, parent);
            }
            if (token === '\n' && hereDoc) {
                const start = tokens.lastIndex;
                let end = start;
                let closed = false;
                while (tokens.lastIndex < command.length) {
                    end = tokens.lastIndex;
                    tokens.lastIndex = command.indexOf('\n', end) + 1;
                    const line = command.slice(end, tokens.lastIndex - 1).replace(/\r$/, '');
                    if ((hereDoc.stripTabs ? line.replace(/^\t+/, '') : line) === hereDoc.end) {
                        closed = true;
                        break;
                    }
                }
                const source = command.slice(start, end);
                const body = hereDoc.stripTabs ? source.replace(/^\t+/gm, '') : source;
                const literal = hereDoc.quoted || !/[$\\\x60]/.test(body);
                if (closed && (interpreter.test(hereDoc.program) || hereDoc.program === 'apply_patch')) {
                    const edits = hereDoc.program === 'apply_patch' ? patchEdits(body.split(/\r?\n/)) : scriptEdits(body, scope);
                    for (const edit of edits) {
                        if (!literal) {
                            delete edit.preview;
                            delete edit.indexed;
                        }
                        yield inDirectory(edit, scope.directory);
                    }
                } else if (closed && hereDoc.target) {
                    if (isScratchPath(hereDoc.target, scope)) scripts.set(scriptKey(hereDoc.target, scope), body);
                    else if (literal) {
                        yield { action: 'write', path: hereDoc.target, preview: () => [{ before: '', after: body }] };
                    }
                }
                hereDoc = undefined;
            }
            outputPath = '';
            sessionPipe = token === '|' && readsLocalSession(words);
            words.length = 0;
            singleQuoted.length = 0;
            redirect = '';
            activeWrapper = null;
            continue;
        }
        const assignment = !redirect && (!words.length || words[0] === 'export') && /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(token);
        if (assignment) {
            assignments.push(assignment);
            continue;
        }
        const word = shellWord(token, scope.tempPaths);
        if (redirect) {
            const target = resolvePath(word, scope.directory);
            const capture = isTempReport(target, scope, words[0]) || isVerificationOutput(words, target, scope) || (snapshots?.has(target)
                && (redirect === '>' || redirect === '1>') && conflictSource(words));
            if (capture) captures.add(target);
            const path = streamTarget.test(word) || capture ? '' : target;
            if (/^1?>/.test(redirect)) outputPath = path;
            if (path) yield { action: 'write', path };
            redirect = '';
            continue;
        }
        const isSingleQuoted = token.length >= 2 && token.startsWith("'") && token.endsWith("'") && !token.slice(1, -1).includes("'");
        if (words[0] === 'xargs' && !word.startsWith('-') && !xargsOptions.has(words[words.length - 1])) {
            words.length = 0;
            singleQuoted.length = 0;
        }
        if (words.length) {
            words.push(word);
            singleQuoted.push(isSingleQuoted);
        } else {
            const step = advanceShellWrapper(word, activeWrapper);
            activeWrapper = step.next;
            if (!step.consumed) {
                words.push(word.slice(word.lastIndexOf('/') + 1));
                singleQuoted.push(isSingleQuoted);
            }
        }
    }
}

function* shellEdits(input: ToolInput): Generator<ShellEdit> {
    const workdir = commandText.parse(input.workdir ?? '');
    const scope: ShellScope = { workdir, directory: workdir, previous: '', tempPaths: new Map() };
    for (const edit of requestedEdits(input, scope)) {
        const { path } = edit;
        if (path && isScratchPath(path, scope)) {
            if (edit.action === 'move' && edit.from && !isScratchPath(edit.from, scope)) {
                yield { action: 'delete', path: edit.from };
            }
            continue;
        }
        if (path && edit.action === 'write' && tempRootLog.test(path)) continue;
        yield edit;
    }
}

export const hasShellEdit = (input: ToolInput): boolean => !shellEdits(input).next().done;

const mergeShellEdit = (previous: ShellEdit, next: ShellEdit): ShellEdit => {
    if (next.action === 'delete' || next.action === 'move' || next.action === 'copy') return next;
    const prevPreview = previous.preview;
    const nextPreview = next.preview;
    if (!prevPreview) return next;
    const mergedAction = previous.action === 'edit' || next.action === 'edit' ? 'edit' : next.action;
    if (!nextPreview) {
        if (next.action === 'edit') {
            return { ...next, action: mergedAction, preview: prevPreview };
        }
        return next;
    }
    const nextChanges = nextPreview();
    if ((next.action === 'write' || next.action === 'create') && nextChanges.length > 0 && nextChanges.every((change) => change.before === '')) {
        return { ...next, preview: () => nextChanges };
    }
    return {
        ...next,
        action: mergedAction,
        preview: () => [...prevPreview(), ...nextChanges],
    };
};

export const shellEditTargets = (input: ToolInput): ShellEdit[] => {
    const targets = new Map<string, ShellEdit>();
    for (const edit of shellEdits(input)) {
        if (!edit.path || /[$*?{}]/.test(edit.path)) {
            targets.set('', { action: edit.action });
        } else {
            const existing = targets.get(edit.path);
            targets.set(edit.path, existing ? mergeShellEdit(existing, edit) : edit);
        }
    }
    const edits = [...targets.values()];
    if (edits.some((edit) => edit.preview || edit.indexed) && isToolDiffPreviewOversized(commandText.parse(input.command))) {
        for (const edit of edits) {
            delete edit.preview;
            delete edit.indexed;
        }
    }
    return edits;
};
