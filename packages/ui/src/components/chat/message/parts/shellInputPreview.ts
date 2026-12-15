import { isToolDiffPreviewOversized, TOOL_DIFF_PREVIEW_MAX_CHARS, TOOL_DIFF_PREVIEW_MAX_LINES } from './toolDiffPreview';

export type ShellInputChange = { before: string; after: string };
export type IndexedReplacement = { start: string; end: string; after: string; position: number };

export const shellPreviewFiles = (files: { path: string; label: string; preview?: () => ShellInputChange[] }[]) => {
    if (files.length > TOOL_DIFF_PREVIEW_MAX_LINES) return [];
    const sources: string[] = [];
    const previews = [];
    let remaining = TOOL_DIFF_PREVIEW_MAX_CHARS;
    for (const { path, label, preview } of files) {
        const commandPreview = preview?.() ?? [];
        for (const { before, after } of commandPreview) {
            remaining -= before.length + after.length;
            if (remaining < 0 || sources.length >= TOOL_DIFF_PREVIEW_MAX_LINES) return [];
            if (before) sources.push(before);
            if (after) sources.push(after);
        }
        previews.push({ id: path, title: path, operation: label, commandPreview });
    }
    return sources.length && !isToolDiffPreviewOversized(sources.join('\n')) ? previews : [];
};

const literal = (source: string): { value: string; rest: string } | null => {
    const start = /^\s*([rR])?('''|"""|'|")/.exec(source);
    if (!start) return null;
    const isRaw = Boolean(start[1]);
    const quote = start[2];
    let value = '';
    for (let index = start[0].length; index < source.length; index++) {
        if (source.startsWith(quote, index)) return { value, rest: source.slice(index + quote.length) };
        const char = source[index];
        if (char === '\\') {
            if (isRaw) {
                const next = source[index + 1];
                if (next === undefined) return null;
                value += `\\${next}`;
                index++;
                continue;
            }
            const escape = source[++index];
            if (escape === 'n') value += '\n';
            else if (escape === 't') value += '\t';
            else if (escape === 'r') value += '\r';
            else if (escape === '\\' || escape === "'" || escape === '"') value += escape;
            else return null;
        } else {
            if (quote.length === 1 && char === '\n') return null;
            value += char;
        }
    }
    return null;
};

export const indexedReplacement = (code: string, index: number, variable: string, rest: string, position: number): IndexedReplacement | null => {
    const prefix = /^\s*(\w+)\[\s*:\s*(\w+)\s*\]\s*\+/.exec(rest);
    if (!prefix || prefix[1] !== variable) return null;
    const value = literal(rest.slice(prefix[0].length));
    const suffix = value && /^\s*\+\s*(\w+)\[\s*(\w+)\s*:\s*\][ \t]*(?=\r?\n|#|$)/.exec(value.rest);
    if (!value || !suffix || suffix[1] !== variable) return null;
    const startVar = prefix[2];
    const endVar = suffix[2];
    if (startVar === endVar || startVar === variable || endVar === variable) return null;
    const last = code.lastIndexOf('\n', index - 1);
    const middle = code.lastIndexOf('\n', last - 1);
    if (middle < 0) return null;
    const anchor = /^(\w+)\s*=\s*(\w+)\.index\(\s*(['"])([^'"\\\r\n]+)\3\s*(?:,\s*(\w+)\s*)?\)\s*$/;
    const start = anchor.exec(code.slice(code.lastIndexOf('\n', middle - 1) + 1, middle));
    const end = anchor.exec(code.slice(middle + 1, last));
    if (!start || !end || start[1] !== startVar || end[1] !== endVar || start[2] !== variable || end[2] !== variable
        || start[5] || (end[5] && end[5] !== startVar) || start[4] === end[4]) return null;
    return { start: start[4], end: end[4], after: value.value, position };
};

const literalStringAtom = (
    source: string,
    vars: ReadonlyMap<string, string>,
): { value: string; rest: string } | null => {
    const lit = literal(source);
    if (lit) return lit;
    const ident = /^\s*([a-zA-Z_]\w*)/.exec(source);
    if (!ident) return null;
    const bound = vars.get(ident[1]);
    if (bound === undefined) return null;
    const after = source.slice(ident[0].length);
    if (/^\s*[.([]/.test(after)) return null;
    return { value: bound, rest: after };
};

export const literalStringExpr = (
    source: string,
    vars: ReadonlyMap<string, string>,
): { value: string; rest: string } | null => {
    const first = literalStringAtom(source, vars);
    if (!first) return null;
    let value = first.value;
    let rest = first.rest;
    while (/^\s*\+/.test(rest)) {
        const next = literalStringAtom(rest.replace(/^\s*\+/, ''), vars);
        if (!next) return null;
        value += next.value;
        rest = next.rest;
    }
    return { value, rest };
};

export const parseLiteralReplaceChain = (
    source: string,
    vars: ReadonlyMap<string, string>,
    requireStatementEnd = true,
): { changes: ShellInputChange[]; rest: string } | null => {
    let rest = source;
    const changes: ShellInputChange[] = [];
    let sawReplace = false;
    while (/^\s*\.replace\s*\(/.test(rest)) {
        sawReplace = true;
        const afterOpen = rest.replace(/^\s*\.replace\s*\(/, '');
        const before = literalStringExpr(afterOpen, vars);
        if (!before || !/^\s*,/.test(before.rest)) return null;
        const after = literalStringExpr(before.rest.replace(/^\s*,/, ''), vars);
        if (!after) return null;
        const close = /^\s*(?:,\s*(\d+)\s*)?\)/.exec(after.rest);
        if (!close) return null;
        const count = close[1] !== undefined ? Number(close[1]) : undefined;
        const isLineEndingNormalization = before.value === '\r\n' && after.value === '\n';
        if (count !== 0 && !isLineEndingNormalization && before.value !== after.value) {
            changes.push({ before: before.value, after: after.value });
        }
        rest = after.rest.slice(close[0].length);
    }
    if (!sawReplace) return null;
    if (requireStatementEnd && !/^[ \t]*(?:[;\n#]|\/\/|$)/.test(rest)) return null;
    return { changes, rest };
};

export const parseReplaceCallArgs = (
    source: string,
    vars: ReadonlyMap<string, string>,
): ShellInputChange[] | null => {
    const before = literalStringExpr(source, vars);
    if (!before || !/^\s*,/.test(before.rest)) return null;
    const after = literalStringExpr(before.rest.replace(/^\s*,/, ''), vars);
    if (!after) return null;
    const close = /^\s*(?:,\s*(\d+)\s*)?\)/.exec(after.rest);
    if (!close) return null;
    const count = close[1] !== undefined ? Number(close[1]) : undefined;
    if (count === 0) return [];
    return before.value !== after.value ? [{ before: before.value, after: after.value }] : [];
};

export const literalWrite = (
    argument: string,
    vars?: ReadonlyMap<string, string>,
    trailingPattern: RegExp = /^[ \t]*(?:[;\n#]|\/\/|$)/,
): ShellInputChange[] => {
    const content = vars ? literalStringExpr(argument, vars) : literal(argument);
    const close = content ? /^\s*(?:,\s*(?:encoding\s*=\s*)?['"][^'"]+['"]\s*)?\)/.exec(content.rest) : null;
    return content && close && trailingPattern.test(content.rest.slice(close[0].length))
        ? [{ before: '', after: content.value }]
        : [];
};

export const literalOutput = ([program, first, second, extra]: string[]): string | undefined => {
    if (extra !== undefined) return;
    const text = program === 'echo' && second === undefined && !first?.startsWith('-') ? first
        : program === 'printf' && (first === '%s' || first === '%s\\n') ? second : undefined;
    return text && !/[$\x60\\*?{}[\]~]/.test(text) ? text : undefined;
};

const EMPTY_VARS: ReadonlyMap<string, string> = new Map();

export type ReplacementHelperKind = 'pairs' | 'single';

const UNSAFE_HELPER_BODY = /(?:^|;)[ \t]*(?:if|elif|else|while|try|except|finally)\b|\b(?:re\.(?:sub|compile|search|match)|json\.)/m;

const MUTATING_GUARD_CALL = /\b(?:open|write|write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|unlink(?:Sync)?|remove|rmSync|replace)\s*\(/;
const FAIL_FAST_EXCEPTION = /^raise[ \t]+(?:ValueError|RuntimeError|AssertionError|Exception|KeyError|LookupError|IndexError|TypeError|FileNotFoundError)\b/;
const SYSTEM_EXIT_CALL = /^(?:raise[ \t]+SystemExit|sys\.exit)\s*\(/;

const scanPythonQuote = (source: string, start: number): number => {
    const quote = source.startsWith("'''", start) || source.startsWith('"""', start)
        ? source.slice(start, start + 3)
        : source[start];
    if (quote !== "'" && quote !== '"' && quote !== "'''" && quote !== '"""') return -1;
    for (let index = start + quote.length; index < source.length; index++) {
        if (source.startsWith(quote, index)) return index + quote.length;
        if (source[index] === '\\') {
            index++;
            if (index >= source.length) return -1;
            continue;
        }
        if (quote.length === 1 && source[index] === '\n') return -1;
    }
    return -1;
};

const scanBalancedCall = (source: string, openIndex: number): { end: number; unquoted: string } | null => {
    let depth = 0;
    let unquoted = '';
    for (let index = openIndex; index < source.length; index++) {
        const ch = source[index];
        if (ch === "'" || ch === '"') {
            const afterQuote = scanPythonQuote(source, index);
            if (afterQuote < 0) return null;
            index = afterQuote - 1;
            continue;
        }
        if (ch === '#') return null;
        unquoted += ch;
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            if (depth === 0) return ch === ')' ? { end: index + 1, unquoted } : null;
            if (depth < 0) return null;
        }
    }
    return null;
};

const isCleanTrailing = (rest: string): boolean => /^[ \t]*(?:#[^\n]*)?$/.test(rest);

const isNonZeroExitArg = (inner: string): boolean => {
    const trimmed = inner.trim();
    if (!trimmed) return false;
    if (/^-?[1-9]\d*$/.test(trimmed)) return true;
    const prefix = /^[fFrRuUbB]{0,2}/.exec(trimmed)?.[0] ?? '';
    const quoteStart = prefix.length;
    const quoteChar = trimmed[quoteStart];
    if (quoteChar !== "'" && quoteChar !== '"') return false;
    const quoteEnd = scanPythonQuote(trimmed, quoteStart);
    if (quoteEnd < 0 || trimmed.slice(quoteEnd).trim().length > 0) return false;
    const quoteLen = trimmed.startsWith("'''", quoteStart) || trimmed.startsWith('"""', quoteStart) ? 3 : 1;
    return quoteEnd - quoteStart > quoteLen * 2;
};

const isFailFastAbort = (stmt: string): boolean => {
    const exitMatch = SYSTEM_EXIT_CALL.exec(stmt);
    if (exitMatch) {
        const openIndex = exitMatch[0].length - 1;
        const call = scanBalancedCall(stmt, openIndex);
        if (!call || !isCleanTrailing(stmt.slice(call.end))) return false;
        return isNonZeroExitArg(stmt.slice(openIndex + 1, call.end - 1));
    }
    const excMatch = FAIL_FAST_EXCEPTION.exec(stmt);
    if (!excMatch) return false;
    const afterName = stmt.slice(excMatch[0].length);
    if (isCleanTrailing(afterName)) return true;
    const openOffset = afterName.search(/\S/);
    if (openOffset < 0 || afterName[openOffset] !== '(') return false;
    const call = scanBalancedCall(afterName, openOffset);
    return Boolean(call && isCleanTrailing(afterName.slice(call.end)) && !/[;]|:=/.test(call.unquoted));
};

const isSafeGuardLog = (stmt: string): boolean => {
    const match = /^print\s*\(/.exec(stmt);
    if (!match) return false;
    const call = scanBalancedCall(stmt, match[0].length - 1);
    if (!call || !isCleanTrailing(stmt.slice(call.end))) return false;
    return !/[;]|:=/.test(call.unquoted) && !MUTATING_GUARD_CALL.test(call.unquoted);
};

const splitIfHeader = (line: string): { inlineTail: string } | null => {
    const prefix = /^if[ \t]+/.exec(line);
    if (!prefix) return null;
    let depth = 0;
    let unquoted = '';
    for (let index = prefix[0].length; index < line.length; index++) {
        const ch = line[index];
        if (ch === "'" || ch === '"') {
            if (/(?:^|[^\w])(?:[fF][rR]?|[rR][fF])$/.test(unquoted)) return null;
            const afterQuote = scanPythonQuote(line, index);
            if (afterQuote < 0) return null;
            index = afterQuote - 1;
            continue;
        }
        if (ch === '#') return null;
        if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
            unquoted += ch;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
            if (depth < 0) return null;
            unquoted += ch;
            continue;
        }
        if (ch === ':' && depth === 0) {
            if (line[index + 1] === '=') {
                return null;
            }
            if (!line.slice(prefix[0].length, index).trim()) return null;
            if (/[;]|:=/.test(unquoted) || MUTATING_GUARD_CALL.test(unquoted)) return null;
            const rawTail = line.slice(index + 1).trim();
            return { inlineTail: rawTail.startsWith('#') ? '' : rawTail };
        }
        unquoted += ch;
    }
    return null;
};

export type IndentedScriptLine = { indent: number; trimmed: string };

export const consumeFailFastIfGuard = (lines: ReadonlyArray<IndentedScriptLine>, index: number): number => {
    const entry = lines[index];
    if (!entry) return -1;
    const header = splitIfHeader(entry.trimmed);
    if (!header) return -1;
    if (header.inlineTail) {
        if (!isFailFastAbort(header.inlineTail)) return -1;
        const next = lines[index + 1];
        if (next && next.indent > entry.indent) return -1;
        if (next && next.indent === entry.indent && /^(?:elif|else)\b/.test(next.trimmed)) return -1;
        return index + 1;
    }
    let end = index + 1;
    let guardIndent = -1;
    while (end < lines.length && lines[end].indent > entry.indent) {
        if (guardIndent < 0) guardIndent = lines[end].indent;
        else if (lines[end].indent !== guardIndent) return -1;
        end++;
    }
    if (end === index + 1) return -1;
    const next = lines[end];
    if (next && next.indent === entry.indent && /^(?:elif|else)\b/.test(next.trimmed)) return -1;
    for (let bodyIndex = index + 1; bodyIndex < end - 1; bodyIndex++) {
        if (!isSafeGuardLog(lines[bodyIndex].trimmed)) return -1;
    }
    return isFailFastAbort(lines[end - 1].trimmed) ? end : -1;
};

const stripFailFastIfGuards = (body: string): string => {
    const lines: IndentedScriptLine[] = [];
    for (const raw of body.split('\n')) {
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        lines.push({ indent: raw.length - raw.trimStart().length, trimmed });
    }
    const kept: string[] = [];
    for (let index = 0; index < lines.length; ) {
        const afterGuard = lines[index].indent > 0 ? consumeFailFastIfGuard(lines, index) : -1;
        if (afterGuard > 0) {
            index = afterGuard;
            continue;
        }
        kept.push(' '.repeat(lines[index].indent) + lines[index].trimmed);
        index++;
    }
    return kept.join('\n');
};

export const classifyReplacementHelper = (body: string): ReplacementHelperKind | null => {
    const sanitized = stripFailFastIfGuards(body);
    if (UNSAFE_HELPER_BODY.test(sanitized)) return null;
    const pairsParam = /^\s*,\s*(\w+)\s*(?:,[^)\n]*)?\)\s*:/.exec(sanitized);
    if (pairsParam) {
        const loop = /\bfor\s+(\w+)\s*,\s*(\w+)(?:\s*,\s*\*?\w+)?\s+in\s+(\w+)\s*:/.exec(sanitized);
        const replace = /\.replace\(\s*(\w+)\s*,\s*(\w+)\s*[,)]/.exec(sanitized);
        if (loop && replace && pairsParam[1] === loop[3] && loop[1] === replace[1] && loop[2] === replace[2]) {
            return 'pairs';
        }
    }
    const singleParams = /^\s*,\s*(\w+)\s*,\s*(\w+)(?:\s*,[^)\n]*)?\)\s*:/.exec(sanitized);
    if (singleParams && !/\bfor\b/.test(sanitized)) {
        const replace = /\.replace\(\s*(\w+)\s*,\s*(\w+)\s*(?:,\s*(?:\w+|[1-9]\d*)\s*)?\)/.exec(sanitized);
        if (replace && singleParams[1] === replace[1] && singleParams[2] === replace[2]) {
            return 'single';
        }
    }
    return null;
};

const skipFirstCallArg = (call: string): string | null => {
    const lit = literal(call);
    if (lit) return /^\s*,/.test(lit.rest) ? lit.rest.replace(/^\s*,/, '') : null;
    const ident = /^\s*[a-zA-Z_]\w*\s*,/.exec(call);
    return ident ? call.slice(ident[0].length) : null;
};

export const parseReplacementPairList = (
    source: string,
    vars: ReadonlyMap<string, string> = EMPTY_VARS,
): { changes: ShellInputChange[]; rest: string } | null => {
    const open = /^\s*([[(])/.exec(source);
    if (!open) return null;
    const closeBracket = open[1] === '[' ? ']' : ')';
    let rest = source.slice(open[0].length);
    const changes: ShellInputChange[] = [];
    while (/^\s*\(/.test(rest)) {
        const before = literalStringExpr(rest.replace(/^\s*\(/, ''), vars);
        if (!before || !/^\s*,/.test(before.rest)) return null;
        const after = literalStringExpr(before.rest.replace(/^\s*,/, ''), vars);
        if (!after) return null;
        const end = /^\s*(?:,\s*(\d+)\s*)?,?\s*\)\s*(?:,|(?=\]|\)))/.exec(after.rest);
        if (!end) return null;
        const count = end[1] !== undefined ? Number(end[1]) : undefined;
        const isLineEndingNormalization = before.value === '\r\n' && after.value === '\n';
        if (count !== 0 && !isLineEndingNormalization && before.value !== after.value) {
            changes.push({ before: before.value, after: after.value });
        }
        rest = after.rest.slice(end[0].length);
    }
    const closeMatch = new RegExp(`^\\s*\\${closeBracket}`).exec(rest);
    if (!closeMatch) return null;
    return { changes, rest: rest.slice(closeMatch[0].length) };
};

export const replacementPairs = (call: string, vars: ReadonlyMap<string, string> = EMPTY_VARS): ShellInputChange[] => {
    const secondArg = skipFirstCallArg(call);
    if (!secondArg) return [];
    const parsed = parseReplacementPairList(secondArg, vars);
    return parsed && /^\s*(?:,[^)\n]*)?\)/.test(parsed.rest) ? parsed.changes : [];
};

export const singleReplacementArgs = (call: string, vars: ReadonlyMap<string, string> = EMPTY_VARS): ShellInputChange[] => {
    const secondArg = skipFirstCallArg(call);
    if (!secondArg) return [];
    return parseReplaceCallArgs(secondArg, vars) ?? [];
};

const parseSedSubstitution = (
    expression: string,
    start: number,
    singleQuoted: boolean,
): { change: ShellInputChange; next: number } | null => {
    let index = start;
    while (index < expression.length && /\s/.test(expression[index])) index++;
    const addr = /^\d+(?:,\d+)?/.exec(expression.slice(index));
    if (addr) index += addr[0].length;
    if (expression[index] !== 's') return null;
    const delim = expression[index + 1];
    if (!delim || !'|/#:'.includes(delim)) return null;
    index += 2;

    let before = '';
    const beforeStart = index;
    let closedBefore = false;
    while (index < expression.length) {
        const char = expression[index];
        if (char === delim) {
            closedBefore = true;
            index++;
            break;
        }
        if (char === '\\') {
            const next = expression[index + 1];
            if (next === undefined) return null;
            if (next === delim || '.^$*[]\\/'.includes(next)) {
                before += next;
                index += 2;
                continue;
            }
            return null;
        }
        if (char === '^' && index === beforeStart) {
            index++;
            continue;
        }
        if (char === '$' && expression[index + 1] === delim) {
            index++;
            continue;
        }
        if ('.*[]'.includes(char)) return null;
        if (!singleQuoted && (char === '$' || char === '`')) return null;
        before += char;
        index++;
    }
    if (!closedBefore || !before) return null;

    let after = '';
    let closedAfter = false;
    while (index < expression.length) {
        const char = expression[index];
        if (char === delim) {
            closedAfter = true;
            index++;
            break;
        }
        if (char === '\\') {
            const next = expression[index + 1];
            if (next === undefined) return null;
            if (next === delim || next === '\\' || next === '&' || next === '/') {
                after += next;
                index += 2;
                continue;
            }
            if (next === 'n') {
                after += '\n';
                index += 2;
                continue;
            }
            if (next === 't') {
                after += '\t';
                index += 2;
                continue;
            }
            return null;
        }
        if (char === '&') return null;
        if (!singleQuoted && (char === '$' || char === '`')) return null;
        after += char;
        index++;
    }
    if (!closedAfter) return null;

    const flagsMatch = /^([a-zA-Z0-9]*)/.exec(expression.slice(index));
    const flags = flagsMatch?.[1] ?? '';
    if (!/^g?$/.test(flags)) return null;
    index += flags.length;

    return { change: { before, after }, next: index };
};

export const sedReplacement = (expression: string, singleQuoted = false): ShellInputChange[] => {
    const changes: ShellInputChange[] = [];
    let index = 0;
    while (index < expression.length) {
        while (index < expression.length && /[\s;]/.test(expression[index])) index++;
        if (index >= expression.length) break;
        const parsed = parseSedSubstitution(expression, index, singleQuoted);
        if (!parsed) return [];
        if (parsed.change.before !== parsed.change.after) changes.push(parsed.change);
        index = parsed.next;
        while (index < expression.length && /\s/.test(expression[index])) index++;
        if (index < expression.length) {
            if (expression[index] !== ';') return [];
            index++;
        }
    }
    return changes;
};

export const patchInput = (lines: string[], start: number): ShellInputChange[] => {
    const changes: ShellInputChange[] = [];
    let before: string[] = [];
    let after: string[] = [];
    const flush = () => {
        if (before.length || after.length) changes.push({ before: before.join(''), after: after.join('') });
        before = [];
        after = [];
    };
    for (let index = start; index < lines.length; index++) {
        const line = lines[index];
        if (index === start && line.startsWith('*** Move to: ')) continue;
        if (line.startsWith('*** ')) break;
        if (line.startsWith('-')) before.push(line.slice(1) + '\n');
        else if (line.startsWith('+')) after.push(line.slice(1) + '\n');
        else flush();
    }
    flush();
    return changes;
};
