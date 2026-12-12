import { z } from 'zod';
import type { ToolInput } from '@/lib/opencode/model';
import { isAbsoluteFilePath, toAbsoluteFilePath } from '@/lib/path-utils';
import { advanceShellWrapper, type ShellWrapperState } from './shellLexer';
import { isToolDiffPreviewOversized } from './toolDiffPreview';
import { literalOutput, literalWrite, patchInput, replacementPairs, sedReplacement, writesReplacementPairs, type ShellInputChange } from './shellInputPreview';

export type ShellEdit = {
    action: 'create' | 'write' | 'edit' | 'delete' | 'move' | 'copy';
    path?: string;
    from?: string;
    recursive?: boolean;
    patch?: boolean;
    preview?: () => ShellInputChange[];
};

const commandText = z.string().catch('');
const writers = new Set(['cp', 'mv', 'rm', 'unlink', 'touch', 'truncate', 'ln', 'chmod', 'chown', 'tee']);
const interpreter = /^(?:python(?:\d+(?:\.\d+)?)?|node|nodejs|bun|deno)$/;
const streamTarget = /^(?:\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)|nul|&\d+|\/(?:private\/|var\/)?tmp\/.*\.log)$/i;
const scratchpad = /^\/(?:private\/|var\/)?tmp\/claude-\d+\/s\/[^/]+\/scratchpad(?:\/|$)/;
const tempRootLog = /^\/(?:private\/|var\/)?tmp\/[^/]+\.log$/i;
const xargsOptions = new Set(['-I', '-n', '-P', '-L', '-d', '-s', '-E', '--replace', '--max-args', '--max-procs']);

const scriptTokens = /#[^\n]*|\/\/[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\b(?:(Path\(\s*(?:'[^'\n]+'|"[^"\n]+")\s*\)|\w+)\.)?(open|write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|writeTextFile(?:Sync)?|Bun\.write|unlink(?:Sync)?|os\.remove|rmSync)\s*\(|\b([a-zA-Z_]\w*)[ \t]*=(?!=)|^def[ \t]+(\w+)\([ \t]*(\w+)|\b([a-zA-Z_]\w*)\(|[(),]/gm;
const writeMode = /^\s*(?:mode\s*=\s*)?['"]([rbt]*[wax+][rwbta+x]*)['"]/;
const literalPath = /^\s*(?:Path\(\s*)?(?:'([^'\\\n]+)'|"([^"\\\n]+)")\s*\)?[ \t]*(?=[,);\n#]|$)/;

function* scriptEdits(code: string): Generator<ShellEdit> {
    const bindings = new Map<string, string>();
    const helperActions = new Map<string, { action: ShellEdit['action']; replaces: boolean }>();
    let helper: { name: string; parameter: string; start: number } | undefined;
    const readPath = (source: string) => {
        const literal = literalPath.exec(source);
        if (literal) return literal[1] ?? literal[2];
        const variable = /^\s*(\w+)\s*(?=[,)]|$)/.exec(source);
        return variable ? bindings.get(variable[1]) : undefined;
    };
    let openDepth = 0;
    let openPath: string | undefined;
    let openHelper: string | undefined;
    for (const match of code.matchAll(scriptTokens)) {
        const [token, receiver, call, assignment, definition, parameter, invocation] = match;
        const rest = code.slice(match.index + token.length);
        if (code[match.index - 1] === '\n' && !/^\s/.test(token)) helper = undefined;
        if (definition) {
            helper = { name: definition, parameter, start: match.index + token.length };
            helperActions.delete(definition);
        } else if (invocation) {
            if (openDepth) openDepth++;
            const writer = helperActions.get(invocation);
            if (writer) yield {
                action: writer.action,
                path: readPath(rest),
                preview: writer.replaces ? () => replacementPairs(rest) : undefined,
            };
        } else if (assignment) {
            const path = readPath(rest);
            if (path) bindings.set(assignment, path);
            else bindings.delete(assignment);
        } else if (call === 'open') {
            openDepth = 1;
            openPath = readPath(rest);
            openHelper = helper && /^\s*(\w+)\s*,/.exec(rest)?.[1] === helper.parameter ? helper.name : undefined;
        } else if (call) {
            const method = call === 'write_text' || call === 'write_bytes' || (call === 'unlink' && receiver !== 'os' && receiver !== 'fs');
            const path = readPath(method ? receiver ?? '' : rest);
            const action = /^(?:unlink|os\.remove|rmSync)/.test(call) ? 'delete' : 'write';
            const preview = call === 'write_text' ? () => literalWrite(rest)
                : /^(?:writeFile(?:Sync)?|Bun\.write)$/.test(call) ? () => {
                    const file = literalPath.exec(rest);
                    return file ? literalWrite(rest.slice(file[0].length).replace(/^\s*,/, '')) : [];
                } : undefined;
            yield { action, path, preview };
        } else if (openDepth && token === '(') openDepth++;
        else if (openDepth && token === ')') openDepth--;
        else if (openDepth === 1 && token === ',') {
            const mode = writeMode.exec(rest)?.[1];
            if (mode && openHelper && helper) {
                helperActions.set(openHelper, {
                    action: mode.includes('x') ? 'create' : 'edit',
                    replaces: writesReplacementPairs(code.slice(helper.start, match.index)),
                });
            } else if (mode) {
                yield {
                    action: mode.includes('x') ? 'create' : 'write',
                    path: openPath,
                    preview: () => {
                        const write = /^[^)\n]*\)\s*\.write\(/.exec(rest);
                        return write ? literalWrite(rest.slice(write[0].length)) : [];
                    },
                };
            }
            openDepth = 0;
        }
    }
}

const operands = (args: string[], takesValue: string[] = []): string[] => {
    const paths: string[] = [];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--') return paths.concat(args.slice(index + 1));
        if (takesValue.includes(arg)) index++;
        else if (!arg.startsWith('-')) paths.push(arg);
    }
    return paths;
};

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

function* commandEdits(words: string[], directory: string, scripts: ReadonlyMap<string, string>): Generator<ShellEdit> {
    const [program, ...args] = words;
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
        const paths = operands(args, flags);
        if (paths[0] === '' && args.includes('-i')) paths.shift();
        const scriptFlags = args.filter((arg) => /^(-[ef]|--(?:expression|file)(?:=|$))/.test(arg));
        const simple = (program === 'sed' || program === 'gsed') && !args.some((arg) => /^(-[a-zA-Z]*[rE]|--regexp-extended)/.test(arg));
        const expression = !scriptFlags.length ? paths.shift()
            : scriptFlags.length === 1 && scriptFlags[0] === '-e' ? args[args.indexOf('-e') + 1] : undefined;
        const preview = simple && expression ? () => sedReplacement(expression) : undefined;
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
        if (flag >= 0) yield* scriptEdits(args[flag + 1] ?? '');
        else if (scripts.size) {
            const script = args.find((arg) => !arg.startsWith('-'));
            const source = script && scripts.get(resolvePath(script, directory));
            if (source) yield* scriptEdits(source);
        }
    }
}

const resolvePath = (path: string, directory: string): string => {
    if (!directory || /^(?:[/~]|[a-zA-Z]:[\\/])/.test(path)) return path;
    if (path.startsWith('$') && !/^\$(?:\{\w+\}|\w+)[.-][^/]*$/.test(path)) return path;
    if (isAbsoluteFilePath(directory)) return toAbsoluteFilePath(directory, path);
    return directory.replace(/\/$/, '') + '/' + path.replace(/^\.\//, '');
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

const normalizeScratchPath = (path: string) => scratchpad.test(path) && path.includes('/..')
    ? toAbsoluteFilePath('/', path.slice(1)) : path;

const shellWord = (token: string, scratchDirectories: ReadonlyMap<string, string>) => {
    const word = unquote(token);
    if (!scratchDirectories.size || token.startsWith("'")) return normalizeScratchPath(word);
    const variable = /^"?\$(?:\{(\w+)\}|(\w+))"?(?=\/|$)/.exec(word);
    const base = variable && scratchDirectories.get(variable[1] ?? variable[2]);
    return normalizeScratchPath(base && variable ? base + word.slice(variable[0].length) : word);
};

function* requestedEdits(input: ToolInput): Generator<ShellEdit> {
    const command = commandText.parse(input.command) + '\n';
    const tokens = /#[^\n]*|<<-?[ \t]*['"]?([\w-]+)['"]?|\d*>>?&\d+|\d*>>?|[\n;|&()]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\\r?\n|\\.|[^\s'"\\<>;|&()])+/g;
    const words: string[] = [];
    const scopes: { directory: string; previous: string; scratchDirectories: Map<string, string> }[] = [];
    let scratchDirectories = new Map<string, string>();
    const scripts = new Map<string, string>();
    let directory = commandText.parse(input.workdir ?? '');
    let previous = '';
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
            if (hereDoc?.program === 'cat' && hereDoc.target === undefined) {
                hereDoc.target = scratchpad.test(outputPath) || words.slice(1).every((arg) => arg === '-') ? outputPath : '';
            }
            if (program === 'cd') {
                const target = words.length > 1 ? words[words.length - 1] : '';
                const next = target === '-' ? previous : target && resolvePath(target, directory);
                previous = directory;
                directory = next;
            } else if (!(hereDoc && program === 'apply_patch')) {
                for (const edit of commandEdits(words, directory, scripts)) yield inDirectory(edit, directory);
                if (outputPath && (program === 'echo' || program === 'printf')) {
                    const after = literalOutput(words);
                    if (after) yield { action: 'write', path: outputPath, preview: () => [{ before: '', after }] };
                }
            }
            if (token === '(') {
                scopes.push({ directory, previous, scratchDirectories });
                scratchDirectories = new Map(scratchDirectories);
            }
            if (token === ')') {
                const parent = scopes.pop();
                if (parent) ({ directory, previous, scratchDirectories } = parent);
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
                    const edits = hereDoc.program === 'apply_patch' ? patchEdits(body.split(/\r?\n/)) : scriptEdits(body);
                    for (const edit of edits) {
                        if (!literal) delete edit.preview;
                        yield inDirectory(edit, directory);
                    }
                } else if (closed && hereDoc.target) {
                    if (scratchpad.test(hereDoc.target)) scripts.set(hereDoc.target, body);
                    else if (literal) {
                        yield { action: 'write', path: hereDoc.target, preview: () => [{ before: '', after: body }] };
                    }
                }
                hereDoc = undefined;
            }
            outputPath = '';
            words.length = 0;
            redirect = '';
            activeWrapper = null;
            continue;
        }
        const assignment = !redirect && (!words.length || words[0] === 'export') && /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(token);
        if (assignment) {
            const path = unquote(assignment[2]);
            if (scratchpad.test(path)) scratchDirectories.set(assignment[1], path);
            else scratchDirectories.delete(assignment[1]);
            continue;
        }
        const word = shellWord(token, scratchDirectories);
        if (redirect) {
            const path = streamTarget.test(word) ? '' : resolvePath(word, directory);
            if (/^1?>/.test(redirect)) outputPath = path;
            if (path) yield { action: 'write', path };
            redirect = '';
            continue;
        }
        if (words[0] === 'xargs' && !word.startsWith('-') && !xargsOptions.has(words[words.length - 1])) words.length = 0;
        if (words.length) words.push(word);
        else {
            const step = advanceShellWrapper(word, activeWrapper);
            activeWrapper = step.next;
            if (!step.consumed) words.push(word.slice(word.lastIndexOf('/') + 1));
        }
    }
}

function* shellEdits(input: ToolInput): Generator<ShellEdit> {
    for (const edit of requestedEdits(input)) {
        const { path } = edit;
        if (path && scratchpad.test(normalizeScratchPath(path))) continue;
        if (path && edit.action === 'write' && tempRootLog.test(path)) continue;
        yield edit;
    }
}

export const hasShellEdit = (input: ToolInput): boolean => !shellEdits(input).next().done;

export const shellEditTargets = (input: ToolInput): ShellEdit[] => {
    const targets = new Map<string, ShellEdit>();
    for (const edit of shellEdits(input)) {
        if (!edit.path || /[$*?{}]/.test(edit.path)) {
            targets.set('', { action: edit.action });
        } else {
            targets.set(edit.path, edit);
        }
    }
    const edits = [...targets.values()];
    if (edits.some((edit) => edit.preview) && isToolDiffPreviewOversized(commandText.parse(input.command))) {
        for (const edit of edits) delete edit.preview;
    }
    return edits;
};
