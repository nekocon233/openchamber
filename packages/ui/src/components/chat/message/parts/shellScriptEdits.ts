import { isFilePathWithinDirectory } from '@/lib/path-utils';
import { isBrowserRunDirectory } from './shellLexer';
import {
    classifyReplacementHelper,
    consumeFailFastIfGuard,
    indexedReplacement,
    literalStringExpr,
    literalWrite,
    parseLiteralReplaceChain,
    parseReplaceCallArgs,
    parseReplacementPairList,
    replacementPairs,
    singleReplacementArgs,
    type IndentedScriptLine,
    type IndexedReplacement,
    type ReplacementHelperKind,
    type ShellInputChange,
} from './shellInputPreview';

export type ShellEdit = {
    action: 'create' | 'write' | 'edit' | 'delete' | 'move' | 'copy';
    path?: string;
    from?: string;
    recursive?: boolean;
    patch?: boolean;
    preview?: () => ShellInputChange[];
    indexed?: IndexedReplacement;
};

const scriptTokens = /#[^\n]*|\/\/[^\n]*|'''(?:\\[\s\S]|[^'\\]|'(?!''))*'''|"""(?:\\[\s\S]|[^"\\]|"(?!""))*"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\b(?:((?:pathlib\.)?Path\(\s*(?:'[^'\n]+'|"[^"\n]+"|[a-zA-Z_]\w*)\s*\)|\w+)\.)?(open|write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|writeTextFile(?:Sync)?|Bun\.write|unlink(?:Sync)?|os\.remove|rmSync)\s*\(|\b([a-zA-Z_]\w*)[ \t]*([+\-*/%&|^]?=)(?!=)|^def[ \t]+(\w+)\([ \t]*(\w*)|^for[ \t]+([a-zA-Z_]\w*)[ \t]*,[ \t]*([a-zA-Z_]\w*)(?:[ \t]*,[ \t]*\*?[a-zA-Z_]\w*)?[ \t]+in[ \t]+([a-zA-Z_]\w*)[ \t]*:|\b([a-zA-Z_]\w*)\(|[(),]/gm;
const writeMode = /^\s*(?:mode\s*=\s*)?['"]([rbt]*[wax+][rwbta+x]*)['"]/;
const keywordWriteMode = /^\s*mode\s*=\s*['"]([rbt]*[wax+][rwbta+x]*)['"]/;
const literalPath = /^\s*(?:(?:pathlib\.)?Path\(\s*)?(?:'([^'\\\n]+)'|"([^"\\\n]+)")\s*\)?[ \t]*(?=[,);\n#]|$)/;

type ScriptFileBuffer = {
    path: string;
    changes: ShellInputChange[];
    valid: boolean;
    indexed?: IndexedReplacement;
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

const isUnconditionalTopLevel = (code: string, index: number, parenDepth: number, jsWrite = false): boolean => {
    if (parenDepth > 0 || lineIndentAt(code, index) > 0) return false;
    const lineStart = code.lastIndexOf('\n', index - 1) + 1;
    const prefix = code.slice(lineStart, index);
    if (!prefix.trim()) return true;
    if (CONTROL_PREFIX_RE.test(prefix)) return false;
    if (prefix.includes(':') && (!jsWrite || prefix.replace(/[{,]\s*\w+\s*:/g, '').includes(':'))) return false;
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
    const bodyLines: IndentedScriptLine[] = [];
    for (const line of signatureAndBody.slice(sig[0].length).split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (!/^[ \t]/.test(line)) break;
        bodyLines.push({ indent: line.length - line.trimStart().length, trimmed });
    }
    if (!bodyLines.length) return null;
    const bodyIndent = bodyLines[0].indent;
    let bufferVar: string | null = null;
    let replaceCount = 0;
    for (let index = 0; index < bodyLines.length; ) {
        const { indent, trimmed: line } = bodyLines[index];
        if (indent !== bodyIndent) return null;
        const afterGuard = consumeFailFastIfGuard(bodyLines, index);
        if (afterGuard > 0) {
            index = afterGuard;
            continue;
        }
        if (/^(?:if|elif|else|for|while|try|except|finally|with|return|def|class)\b/.test(line)) return null;
        const globalMatch = /^global\s+([a-zA-Z_]\w*)[ \t]*(?:#.*)?$/.exec(line);
        if (globalMatch) {
            if (bufferVar && bufferVar !== globalMatch[1]) return null;
            bufferVar = globalMatch[1];
            index++;
            continue;
        }
        if (!bufferVar) return null;
        const replaceRe = new RegExp(
            `^(?:assert\\b[^;\\n]*;[ \\t]*)?${bufferVar}[ \\t]*=[ \\t]*${bufferVar}\\.replace\\([ \\t]*${firstParam}[ \\t]*,[ \\t]*${secondParam}[ \\t]*(?:,[ \\t]*(?:[a-zA-Z_]\\w*|[1-9]\\d*)[ \\t]*)?\\)[ \\t]*(?:#.*)?$`,
        );
        if (replaceRe.test(line)) {
            replaceCount++;
            index++;
            continue;
        }
        if (/^assert\b/.test(line) && !line.includes(';')) {
            index++;
            continue;
        }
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

const extractDefBodyEnd = (code: string, start: number): number => {
    const headerEnd = code.indexOf('\n', start);
    if (headerEnd < 0) return code.length;
    const headerLine = code.slice(start, headerEnd);
    const colonAfterParen = /^[^)\n]*\)\s*:(.*)$/.exec(headerLine);
    if (colonAfterParen && colonAfterParen[1].replace(/#.*$/, '').trim().length > 0) {
        return headerEnd;
    }
    let pos = headerEnd + 1;
    while (pos < code.length) {
        const nextNl = code.indexOf('\n', pos);
        const lineEnd = nextNl < 0 ? code.length : nextNl;
        const line = code.slice(pos, lineEnd);
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && !/^[ \t]/.test(line)) {
            return pos;
        }
        pos = nextNl < 0 ? code.length : nextNl + 1;
    }
    return code.length;
};

const parsePairLoopBody = (
    rest: string,
    firstVar: string,
    secondVar: string,
    fileBuffers: ReadonlyMap<string, ScriptFileBuffer>,
): { bufferVar: string; bodyEndOffset: number } | null => {
    const firstNl = rest.indexOf('\n');
    const afterColon = firstNl < 0 ? rest : rest.slice(0, firstNl);
    if (afterColon.replace(/#.*$/, '').trim().length > 0 || firstNl < 0) return null;
    const bodyLines: IndentedScriptLine[] = [];
    let pos = firstNl + 1;
    let bodyEndOffset = pos;
    while (pos < rest.length) {
        const nextNl = rest.indexOf('\n', pos);
        const lineEnd = nextNl < 0 ? rest.length : nextNl;
        const line = rest.slice(pos, lineEnd);
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) {
            pos = nextNl < 0 ? rest.length : nextNl + 1;
            continue;
        }
        if (!/^[ \t]/.test(line)) break;
        bodyLines.push({ indent: line.length - line.trimStart().length, trimmed });
        pos = nextNl < 0 ? rest.length : nextNl + 1;
        bodyEndOffset = pos;
    }
    if (!bodyLines.length) return null;
    const bodyIndent = bodyLines[0].indent;
    let bufferVar: string | null = null;
    let replaceCount = 0;
    const replaceRe = new RegExp(
        `^([a-zA-Z_]\\w*)[ \\t]*=[ \\t]*\\1\\.replace\\([ \\t]*${firstVar}[ \\t]*,[ \\t]*${secondVar}[ \\t]*(?:,[ \\t]*(?:[a-zA-Z_]\\w*|[1-9]\\d*)[ \\t]*)?\\)[ \\t]*(?:#.*)?$`,
    );
    for (let index = 0; index < bodyLines.length; ) {
        const { indent, trimmed: line } = bodyLines[index];
        if (indent !== bodyIndent) return null;
        const afterGuard = consumeFailFastIfGuard(bodyLines, index);
        if (afterGuard > 0) {
            index = afterGuard;
            continue;
        }
        if (/^(?:if|elif|else|for|while|try|except|finally|with|break|continue|return|def|class)\b/.test(line)) return null;
        if (line.includes(';')) return null;
        const replaceMatch = replaceRe.exec(line);
        if (replaceMatch) {
            if (bufferVar && bufferVar !== replaceMatch[1]) return null;
            bufferVar = replaceMatch[1];
            replaceCount++;
            index++;
            continue;
        }
        if (/^assert\b/.test(line)) {
            index++;
            continue;
        }
        const localCountAssign = /^([a-zA-Z_]\w*)[ \t]*=[ \t]*(?:[a-zA-Z_]\w*\.count\([^)\n]*\)|[a-zA-Z_]\w*\[\d+\][ \t]+if[ \t]+[a-zA-Z_]\w*[ \t]+else[ \t]+\d+)[ \t]*(?:#.*)?$/.exec(line);
        if (localCountAssign && !fileBuffers.has(localCountAssign[1])) {
            index++;
            continue;
        }
        return null;
    }
    return bufferVar && replaceCount === 1 ? { bufferVar, bodyEndOffset } : null;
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

type ScriptDirectory = { workdir: string; directory: string };

const writeHelper = (code: string, index: number) => {
    const head = code.slice(Math.max(0, index - 256), index);
    const declaration = /(?:^|[;\n])\s*const\s+([a-zA-Z_]\w*)\s*=\s*(?:async\s*)?(\w+|\([\w, \t]*\))\s*=>\s*(?:\{\s*)?(?:await\s+)?$/.exec(head)
        ?? /(?:^|[;\n])\s*(?:async\s+)?function\s+([a-zA-Z_]\w*)\s*\(([\w, \t]*)\)\s*\{\s*(?:await\s+)?$/.exec(head);
    if (!declaration) return null;
    const name = declaration[1];
    const references = /\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\$])*`|[a-zA-Z_$][\w$]*/g;
    const start = index - head.length + declaration.index;
    let used = false;
    for (const match of code.matchAll(references)) {
        if (match[0] !== name || (match.index >= start && match.index < index) || code.slice(0, match.index).trimEnd().endsWith('.')) continue;
        used = true;
        const call = /^\s*\(\s*(?:(\w+)\s*(?:\+\s*['"][\w.-]+['"])?|['"][\w.-]+['"])\s*\)/.exec(code.slice(match.index + name.length));
        if (!call) return { used, parameter: undefined };
        if (call[1] && new RegExp(`\\b${call[1]}\\s*=\\s*(?![=>])`).test(code)
            && !new RegExp(`\\bconst\\s+${call[1]}\\s*=\\s*['"][\\w.-]+['"]\\s*(?:[;\\n]|$)`).test(code)) return { used, parameter: undefined };
    }
    return { used, parameter: declaration[2].replace(/[()]/g, '').trim() };
};

const browserOutput = (args: string, path: string | undefined, scope: ScriptDirectory, parameter?: string): boolean => {
    const namedImage = !path && parameter && /^\s*(['"])(\/[^'"\\\n]+\/)\1\s*\+\s*(\w+)\s*\+\s*(['"])\.(?:png|jpe?g|webp)\4\s*,\s*/i.exec(args);
    const target = path ?? (namedImage && namedImage[3] === parameter ? namedImage[2] : undefined);
    if (!target?.startsWith('/') || /\/\.{1,2}\//.test(target)) return false;
    const parent = target.slice(0, target.lastIndexOf('/'));
    const temporary = isBrowserRunDirectory(parent);
    if (!temporary && parent !== '/mnt/data') return false;
    if (isFilePathWithinDirectory(target, scope.directory) || isFilePathWithinDirectory(target, scope.workdir)) return false;
    const first = namedImage || /^\s*(?:'[^'\\\n]+'|"[^"\\\n]+"|\w+)\s*,\s*/.exec(args);
    if (!first) return false;
    const value = args.slice(first[0].length);
    if (namedImage || /\.(?:png|jpe?g|webp)$/i.test(target)) {
        return /^(?:Buffer\.from\(\s*)?\(?\s*await\s+[\w.]+\.(?:send\(\s*['"]Page\.captureScreenshot['"]|screenshot\()/.test(value);
    }
    if (!temporary) return false;
    if (/\/(?:chrome|chromium|browser)\.pid$/.test(target)) return /^(?:String\(\s*)?\w+\.pid\s*\)/.test(value);
    return /\/cdp(?:\.url)?$/.test(target) && /^\w+\.webSocketDebuggerUrl\s*\)/.test(value);
};

export function* scriptEdits(code: string, scope: ScriptDirectory): Generator<ShellEdit> {
    const bindings = new Map<string, string>();
    const stringLiterals = new Map<string, string>();
    const pairLists = new Map<string, { changes: ShellInputChange[]; assignedEnd: number }>();
    const fileBuffers = new Map<string, ScriptFileBuffer>();
    const readPaths = new Set<string>();
    const helperActions = new Map<string, { action: ShellEdit['action']; replaceKind: ReplacementHelperKind | null }>();
    const replaceHelpers = new Map<string, string>();
    const globalMutatorHelpers = new Map<string, string[]>();
    let helper: { name: string; parameter: string; start: number; bodyEnd: number; pathAliases: Set<string> } | undefined;
    const readPath = (source: string) => {
        const literal = literalPath.exec(source);
        if (literal) return literal[1] ?? literal[2];
        const pathVar = /^\s*(?:pathlib\.)?Path\(\s*([a-zA-Z_]\w*)\s*\)\s*(?=[,)]|$)/.exec(source);
        if (pathVar) return bindings.get(pathVar[1]);
        const variable = /^\s*(\w+)\s*(?=[,)]|$)/.exec(source);
        return variable ? bindings.get(variable[1]) : undefined;
    };
    let openDepth = 0;
    let parenDepth = 0;
    let skipUntil = -1;
    let openPath: string | undefined;
    let openHelper: string | undefined;
    let openIndent = 0;
    let openDirectTopLevel = false;
    let openWithTopLevel = false;
    let openCommaCount = 0;
    for (const match of code.matchAll(scriptTokens)) {
        const [token, receiver, call, assignment, assignOp, definition, parameter, forVar1, forVar2, forList, invocation] = match;
        if (match.index < skipUntil) continue;
        const rest = code.slice(match.index + token.length);
        const depthBefore = parenDepth;
        if (token === '(' || definition || call || invocation) parenDepth++;
        else if (token === ')' && parenDepth > 0) parenDepth--;

        if (helper && match.index >= helper.bodyEnd) {
            helper = undefined;
        }
        if (definition) {
            const start = match.index + token.length;
            const bodyEnd = extractDefBodyEnd(code, start);
            helper = { name: definition, parameter, start, bodyEnd, pathAliases: new Set(parameter ? [parameter] : []) };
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
        } else if (forList) {
            if (!helper && depthBefore === 0) {
                const entry = pairLists.get(forList);
                const untouched = entry && !new RegExp(`\\b${forList}\\s*(?:\\.|\\[)`).test(code.slice(entry.assignedEnd, match.index));
                const parsedLoop = untouched ? parsePairLoopBody(rest, forVar1, forVar2, fileBuffers) : null;
                const buf = parsedLoop ? fileBuffers.get(parsedLoop.bufferVar) : undefined;
                if (entry && parsedLoop && buf && buf.valid) {
                    fileBuffers.set(parsedLoop.bufferVar, { ...buf, changes: [...buf.changes, ...entry.changes] });
                    skipUntil = match.index + token.length + parsedLoop.bodyEndOffset;
                }
            }
        } else if (invocation) {
            if (openDepth) openDepth++;
            const writer = helperActions.get(invocation);
            if (writer) {
                let snapshot: ShellInputChange[] = [];
                if (writer.replaceKind && isUnconditionalTopLevel(code, match.index, depthBefore)) {
                    snapshot = writer.replaceKind === 'pairs'
                        ? replacementPairs(rest, stringLiterals)
                        : singleReplacementArgs(rest, stringLiterals);
                }
                yield {
                    action: writer.action,
                    path: readPath(rest),
                    preview: snapshot.length > 0 ? () => snapshot : undefined,
                };
            }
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
                    pairLists.delete(name);
                    const existing = fileBuffers.get(name);
                    if (existing) fileBuffers.set(name, { ...existing, changes: [], valid: false });
                }
            }
        } else if (assignment) {
            if (depthBefore > 0) continue;
            if (helper) {
                if (assignOp === '=') {
                    const aliasMatch = /^\s*(?:(?:pathlib\.)?Path\(\s*)?([a-zA-Z_]\w*)\s*\)?[ \t]*(?:[;\n#]|$)/.exec(rest);
                    if (aliasMatch && helper.pathAliases.has(aliasMatch[1])) {
                        helper.pathAliases.add(assignment);
                    }
                }
                continue;
            }
            const topLevel = isUnconditionalTopLevel(code, match.index, depthBefore);
            const isSimpleAssign = assignOp === '=';
            if (!isSimpleAssign || !topLevel) {
                bindings.delete(assignment);
                stringLiterals.delete(assignment);
                pairLists.delete(assignment);
                const existing = fileBuffers.get(assignment);
                if (existing) fileBuffers.set(assignment, { ...existing, changes: [], valid: false });
                continue;
            }
            const path = readPath(rest);
            if (path) bindings.set(assignment, path);
            else bindings.delete(assignment);

            const readCall = parseScriptFileRead(rest, readPath);
            if (readCall) {
                readPaths.add(readCall.path);
                stringLiterals.delete(assignment);
                pairLists.delete(assignment);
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
                    pairLists.delete(assignment);
                    const chain = sourceBuf.valid
                        ? parseLiteralReplaceChain(rest.slice(replaceTarget[0].length), stringLiterals)
                        : null;
                    fileBuffers.set(assignment, chain
                        ? { ...sourceBuf, changes: [...sourceBuf.changes, ...chain.changes] }
                        : { path: sourceBuf.path, changes: [], valid: false });
                } else {
                    const current = fileBuffers.get(assignment);
                    const indexed = current?.valid && !current.indexed
                        ? indexedReplacement(code, match.index, assignment, rest, current.changes.length) : null;
                    if (current && indexed) {
                        fileBuffers.set(assignment, { ...current, indexed });
                        continue;
                    }
                    const litExpr = literalStringExpr(rest, stringLiterals);
                    if (litExpr && statementEndsCleanly(litExpr.rest)) {
                        stringLiterals.set(assignment, litExpr.value);
                        pairLists.delete(assignment);
                        fileBuffers.delete(assignment);
                    } else {
                        stringLiterals.delete(assignment);
                        const parsedList = parseReplacementPairList(rest, stringLiterals);
                        if (parsedList && statementEndsCleanly(parsedList.rest)) {
                            pairLists.set(assignment, {
                                changes: parsedList.changes,
                                assignedEnd: match.index + token.length + (rest.length - parsedList.rest.length),
                            });
                            fileBuffers.delete(assignment);
                        } else {
                            pairLists.delete(assignment);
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
            const openTargetVar = /^\s*(\w+)\s*,/.exec(rest)?.[1];
            openHelper = helper && openTargetVar && helper.pathAliases.has(openTargetVar) ? helper.name : undefined;
            openCommaCount = 0;
        } else if (call) {
            if (helper && call === 'write_text' && receiver) {
                const inner = /^(?:pathlib\.)?Path\(\s*(\w+)\s*\)$/.exec(receiver)?.[1] ?? receiver;
                if (helper.pathAliases.has(inner)) {
                    helperActions.set(helper.name, {
                        action: 'edit',
                        replaceKind: classifyReplacementHelper(code.slice(helper.start, helper.bodyEnd)),
                    });
                    continue;
                }
            }
            const method = call === 'write_text' || call === 'write_bytes' || (call === 'unlink' && receiver !== 'os' && receiver !== 'fs');
            const path = readPath(method ? receiver ?? '' : rest);
            const jsWrite = /^(?:writeFile(?:Sync)?|Bun\.write)$/.test(call);
            if (jsWrite) {
                const writer = writeHelper(code, match.index);
                if (writer?.used === false || browserOutput(rest, path, scope, writer?.parameter)) continue;
            }
            const baseAction: ShellEdit['action'] = /^(?:unlink|os\.remove|rmSync)/.test(call) ? 'delete' : 'write';
            let snapshot: ShellInputChange[] = [];
            let indexed: IndexedReplacement | undefined;
            if (isUnconditionalTopLevel(code, match.index, depthBefore, jsWrite)) {
                if (call === 'write_text') {
                    snapshot = scriptWriteArgPreview(rest, path, stringLiterals, fileBuffers);
                    const variable = /^\s*(\w+)\s*\)[ \t]*(?=#|\r?\n|$)/.exec(rest);
                    const buffer = variable && fileBuffers.get(variable[1]);
                    if (buffer?.valid && buffer.path === path) indexed = buffer.indexed;
                } else if (jsWrite) {
                    const firstArg = literalPath.exec(rest) ?? /^\s*[a-zA-Z_]\w*\s*(?=,)/.exec(rest);
                    if (firstArg) {
                        const secondArg = rest.slice(firstArg[0].length).replace(/^\s*,/, '');
                        snapshot = scriptWriteArgPreview(secondArg, path, stringLiterals, fileBuffers);
                    }
                }
            }
            const isWholeFileOverwrite = !indexed && snapshot.length > 0 && snapshot.every((change) => change.before === '');
            const action: ShellEdit['action'] = baseAction === 'write' && !isWholeFileOverwrite && Boolean(path && readPaths.has(path))
                ? 'edit'
                : baseAction;
            yield { action, path, indexed, preview: snapshot.length > 0 ? () => snapshot : undefined };
        } else if (openDepth && token === '(') openDepth++;
        else if (openDepth && token === ')') {
            openDepth--;
            if (openDepth === 0 && !helper && openPath) {
                readPaths.add(openPath);
            }
        } else if (openDepth === 1 && token === ',') {
            openCommaCount++;
            const mode = (openCommaCount === 1 ? writeMode : keywordWriteMode).exec(rest)?.[1];
            if (mode && openHelper && helper) {
                helperActions.set(openHelper, {
                    action: mode.includes('x') ? 'create' : 'edit',
                    replaceKind: classifyReplacementHelper(code.slice(helper.start, helper.bodyEnd)),
                });
            } else if (mode) {
                if (mode.includes('r') && !helper && openPath) {
                    readPaths.add(openPath);
                }
                const directWrite = /^[^)\n]*\)\s*\.write\s*\(/.exec(rest);
                const argRest = directWrite
                    ? (openDirectTopLevel ? rest.slice(directWrite[0].length) : null)
                    : (openWithTopLevel ? withBlockWriteArg(rest, openIndent) : null);
                const snapshot = argRest
                    ? scriptWriteArgPreview(argRest, openPath, stringLiterals, fileBuffers, !directWrite)
                    : [];
                const baseAction: ShellEdit['action'] = mode.includes('x') ? 'create'
                    : mode.includes('r') && mode.includes('+') ? 'edit' : 'write';
                const isWholeFileOverwrite = snapshot.length > 0 && snapshot.every((change) => change.before === '');
                const action: ShellEdit['action'] = baseAction === 'write' && !isWholeFileOverwrite && Boolean(openPath && readPaths.has(openPath))
                    ? 'edit'
                    : baseAction;
                yield {
                    action,
                    path: openPath,
                    preview: snapshot.length > 0 ? () => snapshot : undefined,
                };
            }
            if (mode) openDepth = 0;
        }
    }
}
