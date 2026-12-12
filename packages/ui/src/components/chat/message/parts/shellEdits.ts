import { z } from 'zod';
import type { ToolInput } from '@/lib/opencode/model';
import { isAbsoluteFilePath, toAbsoluteFilePath } from '@/lib/path-utils';
import { advanceShellWrapper, type ShellWrapperState } from './shellLexer';
import { isToolDiffPreviewOversized } from './toolDiffPreview';
import {
    literalOutput,
    literalStringExpr,
    literalWrite,
    parseLiteralReplaceChain,
    parseReplaceCallArgs,
    patchInput,
    replacementPairs,
    sedReplacement,
    writesReplacementPairs,
    type ShellInputChange,
} from './shellInputPreview';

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
const scratchpad = /^\/(?:private\/|var\/)?tmp\/claude-\d+\/[^/]+\/[^/]+\/scratchpad(?:\/|$)/;
const tempRootLog = /^\/(?:private\/|var\/)?tmp\/[^/]+\.log$/i;
const xargsOptions = new Set(['-I', '-n', '-P', '-L', '-d', '-s', '-E', '--replace', '--max-args', '--max-procs']);

const scriptTokens = /#[^\n]*|\/\/[^\n]*|'''(?:\\[\s\S]|[^'\\]|'(?!''))*'''|"""(?:\\[\s\S]|[^"\\]|"(?!""))*"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\b(?:((?:pathlib\.)?Path\(\s*(?:'[^'\n]+'|"[^"\n]+")\s*\)|\w+)\.)?(open|write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|writeTextFile(?:Sync)?|Bun\.write|unlink(?:Sync)?|os\.remove|rmSync)\s*\(|\b([a-zA-Z_]\w*)[ \t]*([+\-*/%&|^]?=)(?!=)|^def[ \t]+(\w+)\([ \t]*(\w*)|\b([a-zA-Z_]\w*)\(|[(),]/gm;
const writeMode = /^\s*(?:mode\s*=\s*)?['"]([rbt]*[wax+][rwbta+x]*)['"]/;
const literalPath = /^\s*(?:(?:pathlib\.)?Path\(\s*)?(?:'([^'\\\n]+)'|"([^"\\\n]+)")\s*\)?[ \t]*(?=[,);\n#]|$)/;

type ScriptFileBuffer = {
    path: string;
    changes: ShellInputChange[];
    valid: boolean;
};

const lineIndentAt = (code: string, index: number): number => {
    const lineStart = code.lastIndexOf('\n', index - 1) + 1;
    let indent = 0;
    while (lineStart + indent < index && (code[lineStart + indent] === ' ' || code[lineStart + indent] === '\t')) {
        indent++;
    }
    return indent;
};

const CONTROL_PREFIX_RE = /(?:^|;)[ \t]*(?:if|elif|else|for|while|try|except|finally|with|def|class)\b/;

const isUnconditionalTopLevel = (code: string, index: number, parenDepth: number): boolean => {
    if (parenDepth > 0 || lineIndentAt(code, index) > 0) return false;
    const lineStart = code.lastIndexOf('\n', index - 1) + 1;
    const prefix = code.slice(lineStart, index);
    if (!prefix.trim()) return true;
    if (prefix.includes(':') || CONTROL_PREFIX_RE.test(prefix)) return false;
    return /;[ \t]*$/.test(prefix);
};

const isTopLevelWithOpen = (code: string, index: number, parenDepth: number): boolean => {
    if (parenDepth > 0 || lineIndentAt(code, index) > 0) return false;
    const lineStart = code.lastIndexOf('\n', index - 1) + 1;
    return /^[ \t]*with[ \t]+$/.test(code.slice(lineStart, index));
};

const statementEndsCleanly = (rest: string): boolean => /^[ \t]*(?:[;\n#]|\/\/|$)/.test(rest);

const parseScriptFileRead = (
    rest: string,
    readPath: (source: string) => string | undefined,
): { path: string; rest: string } | null => {
    const openMatch = /^\s*open\s*\(/.exec(rest);
    if (openMatch) {
        const afterOpen = rest.slice(openMatch[0].length);
        const target = readPath(afterOpen);
        const closeRead = target ? /^[^)\n]*\)\s*\.read\s*\(\s*\)/.exec(afterOpen) : null;
        if (target && closeRead) {
            return { path: target, rest: afterOpen.slice(closeRead[0].length) };
        }
    }
    const pathReadMatch = /^\s*((?:pathlib\.)?Path\(\s*(?:'[^'\\\n]+'|"[^"\\\n]+")\s*\)|(?:pathlib\.)?Path\(\s*[a-zA-Z_]\w*\s*\)|[a-zA-Z_]\w*)\s*\.read_text\s*\([^)\n]*\)/.exec(rest);
    if (pathReadMatch) {
        const rawTarget = pathReadMatch[1];
        const inner = /^(?:pathlib\.)?Path\(/.test(rawTarget)
            ? rawTarget.replace(/^(?:pathlib\.)?Path\(/, '').slice(0, -1)
            : rawTarget;
        const target = readPath(inner);
        if (target) {
            return { path: target, rest: rest.slice(pathReadMatch[0].length) };
        }
    }
    const fsReadMatch = /^\s*(?:fs\.)?readFileSync\s*\(/.exec(rest);
    if (fsReadMatch) {
        const afterOpen = rest.slice(fsReadMatch[0].length);
        const target = readPath(afterOpen);
        const close = target ? /^[^)\n]*\)/.exec(afterOpen) : null;
        if (target && close) {
            return { path: target, rest: afterOpen.slice(close[0].length) };
        }
    }
    return null;
};

const scriptWriteArgPreview = (
    argRest: string,
    targetPath: string | undefined,
    stringLiterals: ReadonlyMap<string, string>,
    fileBuffers: ReadonlyMap<string, ScriptFileBuffer>,
    requireEndOfBlock = false,
): ShellInputChange[] => {
    const trailingPattern = requireEndOfBlock ? /^[ \t]*(?:#[^\n]*)?$/ : /^[ \t]*(?:[;\n#]|\/\/|$)/;
    const varOnly = /^\s*([a-zA-Z_]\w*)\s*(?:,\s*(?:encoding\s*=\s*)?['"][^'"]+['"]\s*)?\)/.exec(argRest);
    if (varOnly) {
        if (!trailingPattern.test(argRest.slice(varOnly[0].length))) return [];
        const name = varOnly[1];
        const buf = fileBuffers.get(name);
        if (buf && buf.valid && targetPath && buf.path === targetPath && buf.changes.length > 0) {
            return [...buf.changes];
        }
        const bound = stringLiterals.get(name);
        if (bound !== undefined) {
            return [{ before: '', after: bound }];
        }
        return [];
    }
    const inlineReplace = /^\s*([a-zA-Z_]\w*)(?=\s*\.replace\s*\()/.exec(argRest);
    if (inlineReplace) {
        const buf = fileBuffers.get(inlineReplace[1]);
        if (buf && buf.valid && targetPath && buf.path === targetPath) {
            const chain = parseLiteralReplaceChain(argRest.slice(inlineReplace[0].length), stringLiterals, false);
            const close = chain ? /^\s*(?:,\s*(?:encoding\s*=\s*)?['"][^'"]+['"]\s*)?\)/.exec(chain.rest) : null;
            if (chain && close && trailingPattern.test(chain.rest.slice(close[0].length))) {
                const combined = [...buf.changes, ...chain.changes];
                if (combined.length > 0) return combined;
            }
        }
        return [];
    }
    return literalWrite(argRest, stringLiterals, trailingPattern);
};

const detectBufferReplaceHelper = (signatureAndBody: string, firstParam: string): string | null => {
    if (!firstParam) return null;
    const sig = /^\s*,\s*([a-zA-Z_]\w*)(?:\s*,[^)\n]*)?\)\s*:\s*\r?\n/.exec(signatureAndBody);
    if (!sig) return null;
    const secondParam = sig[1];
    const bodyLines: string[] = [];
    for (const line of signatureAndBody.slice(sig[0].length).split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (!/^[ \t]/.test(line)) break;
        bodyLines.push(trimmed);
    }
    if (!bodyLines.length) return null;
    let bufferVar: string | null = null;
    let replaceCount = 0;
    for (const line of bodyLines) {
        if (/^(?:if|elif|else|for|while|try|except|finally|with|return|def|class)\b/.test(line)) return null;
        const globalMatch = /^global\s+([a-zA-Z_]\w*)[ \t]*(?:#.*)?$/.exec(line);
        if (globalMatch) {
            if (bufferVar && bufferVar !== globalMatch[1]) return null;
            bufferVar = globalMatch[1];
            continue;
        }
        if (!bufferVar) return null;
        const replaceRe = new RegExp(
            `^(?:assert\\b[^;\\n]*;[ \\t]*)?${bufferVar}[ \\t]*=[ \\t]*${bufferVar}\\.replace\\([ \\t]*${firstParam}[ \\t]*,[ \\t]*${secondParam}[ \\t]*(?:,[ \\t]*(?:[a-zA-Z_]\\w*|[1-9]\\d*)[ \\t]*)?\\)[ \\t]*(?:#.*)?$`,
        );
        if (replaceRe.test(line)) {
            replaceCount++;
            continue;
        }
        if (/^assert\b/.test(line) && !line.includes(';')) continue;
        return null;
    }
    return bufferVar && replaceCount === 1 ? bufferVar : null;
};

const detectGlobalTargets = (signatureAndBody: string): string[] => {
    const sig = /^[^)\n]*\)\s*:\s*\r?\n/.exec(signatureAndBody);
    if (!sig) return [];
    const globals: string[] = [];
    for (const line of signatureAndBody.slice(sig[0].length).split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (!/^[ \t]/.test(line)) break;
        const match = /^global\s+([a-zA-Z_]\w*(?:\s*,\s*[a-zA-Z_]\w*)*)/.exec(trimmed);
        if (match) {
            for (const name of match[1].split(',')) globals.push(name.trim());
        }
    }
    return globals;
};

const withBlockWriteArg = (rest: string, withIndent: number): string | null => {
    const header = /^[^)\n]*\)\s+as\s+([a-zA-Z_]\w*)\s*:[ \t]*(?:#[^\n]*)?\r?\n/.exec(rest);
    if (!header) return null;
    const handle = header[1];
    const body = rest.slice(header[0].length);
    const nonEmpty: { indent: number; trimmed: string; raw: string }[] = [];
    for (const line of body.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const indent = line.length - line.trimStart().length;
        if (indent <= withIndent) break;
        if (trimmed.startsWith('#')) continue;
        nonEmpty.push({ indent, trimmed, raw: line });
    }
    if (nonEmpty.length === 0) return null;
    const startRe = new RegExp(`^${handle}\\.write\\s*\\(`);
    if (!startRe.test(nonEmpty[0].trimmed)) return null;
    const joined = nonEmpty.map((entry) => entry.raw).join('\n');
    const firstWriteIdx = joined.indexOf(`${handle}.write`);
    if (firstWriteIdx < 0) return null;
    return joined.slice(firstWriteIdx).replace(startRe, '');
};

function* scriptEdits(code: string): Generator<ShellEdit> {
    const bindings = new Map<string, string>();
    const stringLiterals = new Map<string, string>();
    const fileBuffers = new Map<string, ScriptFileBuffer>();
    const helperActions = new Map<string, { action: ShellEdit['action']; replaces: boolean }>();
    const replaceHelpers = new Map<string, string>();
    const globalMutatorHelpers = new Map<string, string[]>();
    let helper: { name: string; parameter: string; start: number } | undefined;
    const readPath = (source: string) => {
        const literal = literalPath.exec(source);
        if (literal) return literal[1] ?? literal[2];
        const variable = /^\s*(\w+)\s*(?=[,)]|$)/.exec(source);
        return variable ? bindings.get(variable[1]) : undefined;
    };
    let openDepth = 0;
    let parenDepth = 0;
    let openPath: string | undefined;
    let openHelper: string | undefined;
    let openIndent = 0;
    let openDirectTopLevel = false;
    let openWithTopLevel = false;
    for (const match of code.matchAll(scriptTokens)) {
        const [token, receiver, call, assignment, assignOp, definition, parameter, invocation] = match;
        const rest = code.slice(match.index + token.length);
        const depthBefore = parenDepth;
        if (token === '(' || definition || call || invocation) parenDepth++;
        else if (token === ')' && parenDepth > 0) parenDepth--;

        if (helper && code.lastIndexOf('\n', match.index - 1) >= helper.start && lineIndentAt(code, match.index) === 0) {
            helper = undefined;
        }
        if (definition) {
            helper = { name: definition, parameter, start: match.index + token.length };
            helperActions.delete(definition);
            const bufferVar = detectBufferReplaceHelper(rest, parameter);
            if (bufferVar) {
                replaceHelpers.set(definition, bufferVar);
                globalMutatorHelpers.delete(definition);
            } else {
                replaceHelpers.delete(definition);
                const globals = detectGlobalTargets(rest);
                if (globals.length) globalMutatorHelpers.set(definition, globals);
                else globalMutatorHelpers.delete(definition);
            }
        } else if (invocation) {
            if (openDepth) openDepth++;
            const writer = helperActions.get(invocation);
            if (writer) yield {
                action: writer.action,
                path: readPath(rest),
                preview: writer.replaces ? () => replacementPairs(rest) : undefined,
            };
            const targetBufferVar = !helper ? replaceHelpers.get(invocation) : undefined;
            if (targetBufferVar) {
                const buf = fileBuffers.get(targetBufferVar);
                if (buf) {
                    const parsed = buf.valid && isUnconditionalTopLevel(code, match.index, depthBefore)
                        ? parseReplaceCallArgs(rest, stringLiterals)
                        : null;
                    fileBuffers.set(targetBufferVar, parsed
                        ? { ...buf, changes: [...buf.changes, ...parsed] }
                        : { ...buf, changes: [], valid: false });
                }
            }
            const mutatedGlobals = !helper ? globalMutatorHelpers.get(invocation) : undefined;
            if (mutatedGlobals) {
                for (const name of mutatedGlobals) {
                    bindings.delete(name);
                    stringLiterals.delete(name);
                    const existing = fileBuffers.get(name);
                    if (existing) fileBuffers.set(name, { ...existing, changes: [], valid: false });
                }
            }
        } else if (assignment) {
            if (depthBefore > 0 || helper) continue;
            const topLevel = isUnconditionalTopLevel(code, match.index, depthBefore);
            const isSimpleAssign = assignOp === '=';
            if (!isSimpleAssign || !topLevel) {
                bindings.delete(assignment);
                stringLiterals.delete(assignment);
                const existing = fileBuffers.get(assignment);
                if (existing) fileBuffers.set(assignment, { ...existing, changes: [], valid: false });
                continue;
            }
            const path = readPath(rest);
            if (path) bindings.set(assignment, path);
            else bindings.delete(assignment);

            if (!helper) {
                const readCall = parseScriptFileRead(rest, readPath);
                if (readCall) {
                    stringLiterals.delete(assignment);
                    if (statementEndsCleanly(readCall.rest)) {
                        fileBuffers.set(assignment, { path: readCall.path, changes: [], valid: true });
                    } else {
                        const chained = parseLiteralReplaceChain(readCall.rest, stringLiterals);
                        fileBuffers.set(assignment, chained
                            ? { path: readCall.path, changes: chained.changes, valid: true }
                            : { path: readCall.path, changes: [], valid: false });
                    }
                } else {
                    const replaceTarget = /^\s*([a-zA-Z_]\w*)(?=\s*\.replace\s*\()/.exec(rest);
                    const sourceBuf = replaceTarget ? fileBuffers.get(replaceTarget[1]) : undefined;
                    if (replaceTarget && sourceBuf) {
                        stringLiterals.delete(assignment);
                        const chain = sourceBuf.valid
                            ? parseLiteralReplaceChain(rest.slice(replaceTarget[0].length), stringLiterals)
                            : null;
                        fileBuffers.set(assignment, chain
                            ? { path: sourceBuf.path, changes: [...sourceBuf.changes, ...chain.changes], valid: true }
                            : { path: sourceBuf.path, changes: [], valid: false });
                    } else {
                        const litExpr = literalStringExpr(rest, stringLiterals);
                        if (litExpr && statementEndsCleanly(litExpr.rest)) {
                            stringLiterals.set(assignment, litExpr.value);
                            fileBuffers.delete(assignment);
                        } else {
                            stringLiterals.delete(assignment);
                            const existing = fileBuffers.get(assignment);
                            if (existing) fileBuffers.set(assignment, { ...existing, changes: [], valid: false });
                        }
                    }
                }
            }
        } else if (call === 'open') {
            openDepth = 1;
            openPath = readPath(rest);
            openIndent = lineIndentAt(code, match.index);
            openDirectTopLevel = isUnconditionalTopLevel(code, match.index, depthBefore);
            openWithTopLevel = isTopLevelWithOpen(code, match.index, depthBefore);
            openHelper = helper?.parameter && /^\s*(\w+)\s*,/.exec(rest)?.[1] === helper.parameter ? helper.name : undefined;
        } else if (call) {
            const method = call === 'write_text' || call === 'write_bytes' || (call === 'unlink' && receiver !== 'os' && receiver !== 'fs');
            const path = readPath(method ? receiver ?? '' : rest);
            const action = /^(?:unlink|os\.remove|rmSync)/.test(call) ? 'delete' : 'write';
            let snapshot: ShellInputChange[] = [];
            if (isUnconditionalTopLevel(code, match.index, depthBefore)) {
                if (call === 'write_text') {
                    snapshot = scriptWriteArgPreview(rest, path, stringLiterals, fileBuffers);
                } else if (/^(?:writeFile(?:Sync)?|Bun\.write)$/.test(call)) {
                    const firstArg = literalPath.exec(rest) ?? /^\s*[a-zA-Z_]\w*\s*(?=,)/.exec(rest);
                    if (firstArg) {
                        const secondArg = rest.slice(firstArg[0].length).replace(/^\s*,/, '');
                        snapshot = scriptWriteArgPreview(secondArg, path, stringLiterals, fileBuffers);
                    }
                }
            }
            yield { action, path, preview: snapshot.length > 0 ? () => snapshot : undefined };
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
                const directWrite = /^[^)\n]*\)\s*\.write\s*\(/.exec(rest);
                const argRest = directWrite
                    ? (openDirectTopLevel ? rest.slice(directWrite[0].length) : null)
                    : (openWithTopLevel ? withBlockWriteArg(rest, openIndent) : null);
                const snapshot = argRest
                    ? scriptWriteArgPreview(argRest, openPath, stringLiterals, fileBuffers, !directWrite)
                    : [];
                yield {
                    action: mode.includes('x') ? 'create' : 'write',
                    path: openPath,
                    preview: snapshot.length > 0 ? () => snapshot : undefined,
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
    const variable = /^"?\$(?:\{(\w+)\}|(\w+))"?(?=[/.-]|$)/.exec(word);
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
            const path = shellWord(assignment[2], scratchDirectories);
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
