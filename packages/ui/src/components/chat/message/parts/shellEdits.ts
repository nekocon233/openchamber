import { z } from 'zod';
import type { ToolInput } from '@/lib/opencode/model';
import { toAbsoluteFilePath } from '@/lib/path-utils';

export type ShellEdit = { action: 'create' | 'write' | 'edit' | 'delete'; path?: string };

const commandText = z.string().catch('');
const writers = new Set(['cp', 'mv', 'rm', 'unlink', 'touch', 'truncate', 'ln', 'chmod', 'chown', 'tee']);
const wrappers = new Set(['command', 'env', 'sudo', 'exec', 'then', 'do', 'else']);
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
    const helperActions = new Map<string, ShellEdit['action']>();
    let helper: { name: string; parameter: string } | undefined;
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
            helper = { name: definition, parameter };
            helperActions.delete(definition);
        } else if (invocation) {
            if (openDepth) openDepth++;
            const action = helperActions.get(invocation);
            if (action) yield { action, path: readPath(rest) };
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
            yield { action, path };
        } else if (openDepth && token === '(') openDepth++;
        else if (openDepth && token === ')') openDepth--;
        else if (openDepth === 1 && token === ',') {
            const mode = writeMode.exec(rest)?.[1];
            if (mode && openHelper) helperActions.set(openHelper, mode.includes('x') ? 'create' : 'edit');
            else if (mode) yield { action: mode.includes('x') ? 'create' : 'write', path: openPath };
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

function* commandEdits(words: string[], directory: string, scripts: ReadonlyMap<string, string>): Generator<ShellEdit> {
    const [program, ...args] = words;
    if (!program || args.includes('--help') || args.includes('--version')) return;
    if (program === 'apply_patch' || (program === 'patch' && !args.includes('--dry-run'))) {
        yield { action: 'edit' };
        return;
    }
    if (!args.length) return;
    if (writers.has(program)) {
        const paths = operands(args, program === 'touch' ? ['-t', '-d', '-r', '--reference', '--date'] : ['-s', '--size']);
        if (program === 'tee') {
            for (const path of paths) if (!streamTarget.test(path)) yield { action: 'write', path };
        } else if (program === 'rm' || program === 'unlink') {
            yield* targets('delete', operands(args));
        } else if (program === 'touch') {
            yield* targets(args.includes('-c') || args.includes('--no-create') ? 'edit' : 'create', paths);
        } else if (program === 'cp' || program === 'mv' || program === 'ln') {
            const literalDestination = program === 'cp' && paths.length === 2 && !args.includes('-t') && !paths[1].endsWith('/');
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
        const hasScript = args.some((arg) => /^(-[ef]|--(?:expression|file)(?:=|$))/.test(arg));
        yield* targets('edit', hasScript ? paths : paths.slice(1));
        return;
    }
    if (program === 'git') {
        const offset = args[0] === '-C' ? 2 : 0;
        const action = args[offset];
        if ((action === 'rm' || action === 'mv') && args.some((arg) => ['-n', '--dry-run', '--cached'].includes(arg))) return;
        if (action === 'apply' && !args.some((arg) => ['--check', '--stat', '--numstat', '--summary'].includes(arg))) {
            yield { action: 'edit' };
        } else if (action === 'restore' || action === 'mv' || action === 'rm' || (action === 'checkout' && args.includes('--'))) {
            const names = operands(args.slice(args.includes('--') ? args.indexOf('--') + 1 : offset + 1), ['--source', '-s']);
            for (const edit of targets(action === 'rm' ? 'delete' : 'edit', action === 'mv' ? names.slice(-1) : names)) {
                yield offset ? inDirectory(edit, args[1]) : edit;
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
    return directory.replace(/\/$/, '') + '/' + path.replace(/^\.\//, '');
};

const inDirectory = (edit: ShellEdit, directory: string): ShellEdit =>
    edit.path && directory ? { ...edit, path: resolvePath(edit.path, directory) } : edit;

function* patchEdits(lines: string[]): Generator<ShellEdit> {
    let found = false;
    for (const line of lines) {
        const match = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
        if (!match) continue;
        found = true;
        yield { action: match[1] === 'Add' ? 'create' : match[1] === 'Delete' ? 'delete' : 'edit', path: match[2] };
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
    const command = commandText.parse(input.command).replace(/\\\r?\n/g, '') + '\n';
    const tokens = /#[^\n]*|<<-?[ \t]*['"]?([\w-]+)['"]?|\d*>>?&\d+|\d*>>?|[\n;|&()]|(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\<>;|&()])+/g;
    const words: string[] = [];
    const scopes: { directory: string; previous: string; scratchDirectories: Map<string, string> }[] = [];
    let scratchDirectories = new Map<string, string>();
    const scripts = new Map<string, string>();
    let directory = '';
    let previous = '';
    let scriptPath = '';
    let hereDoc: { end: string; program: string } | undefined;
    let redirect = false;
    for (let match = tokens.exec(command); match; match = tokens.exec(command)) {
        const [token, delimiter] = match;
        if (token.startsWith('#') || /^\d*>>?&/.test(token)) continue;
        if (delimiter) {
            hereDoc = { end: delimiter, program: words[0] };
            continue;
        }
        if (/^\d*>>?$/.test(token)) {
            redirect = true;
            continue;
        }
        if (/^[\n;|&()]$/.test(token)) {
            const [program] = words;
            if (program === 'cd') {
                const target = words.length > 1 ? words[words.length - 1] : '';
                const next = target === '-' ? previous : target && resolvePath(target, directory);
                previous = directory;
                directory = next;
            } else if (!(hereDoc && program === 'apply_patch')) {
                for (const edit of commandEdits(words, directory, scripts)) yield inDirectory(edit, directory);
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
                while (tokens.lastIndex < command.length) {
                    end = tokens.lastIndex;
                    tokens.lastIndex = command.indexOf('\n', end) + 1;
                    if (command.slice(end, tokens.lastIndex).trim() === hereDoc.end) break;
                }
                if (interpreter.test(hereDoc.program) || hereDoc.program === 'apply_patch') {
                    const body = command.slice(start, end);
                    const edits = hereDoc.program === 'apply_patch' ? patchEdits(body.split(/\r?\n/)) : scriptEdits(body);
                    for (const edit of edits) yield inDirectory(edit, directory);
                } else if (hereDoc.program === 'cat' && scriptPath) {
                    scripts.set(scriptPath, command.slice(start, end));
                }
                hereDoc = undefined;
            }
            if (!hereDoc) scriptPath = '';
            words.length = 0;
            redirect = false;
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
            if (!streamTarget.test(word)) {
                const path = resolvePath(word, directory);
                if (words[0] === 'cat' && scratchpad.test(path)) scriptPath = path;
                yield { action: 'write', path };
            }
            redirect = false;
            continue;
        }
        if (words[0] === 'xargs' && !word.startsWith('-') && !xargsOptions.has(words[words.length - 1])) words.length = 0;
        if (words.length) words.push(word);
        else if (!wrappers.has(word)) words.push(word.slice(word.lastIndexOf('/') + 1));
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
    return [...targets.values()];
};
