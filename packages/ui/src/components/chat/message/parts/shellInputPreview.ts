import { isToolDiffPreviewOversized, TOOL_DIFF_PREVIEW_MAX_CHARS, TOOL_DIFF_PREVIEW_MAX_LINES } from './toolDiffPreview';

export type ShellInputChange = { before: string; after: string };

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

export const classifyReplacementHelper = (body: string): ReplacementHelperKind | null => {
    if (UNSAFE_HELPER_BODY.test(body)) return null;
    const pairsParam = /^\s*,\s*(\w+)\s*(?:,[^)\n]*)?\)\s*:/.exec(body);
    if (pairsParam) {
        const loop = /\bfor\s+(\w+)\s*,\s*(\w+)(?:\s*,\s*\*?\w+)?\s+in\s+(\w+)\s*:/.exec(body);
        const replace = /\.replace\(\s*(\w+)\s*,\s*(\w+)\s*[,)]/.exec(body);
        if (loop && replace && pairsParam[1] === loop[3] && loop[1] === replace[1] && loop[2] === replace[2]) {
            return 'pairs';
        }
    }
    const singleParams = /^\s*,\s*(\w+)\s*,\s*(\w+)(?:\s*,[^)\n]*)?\)\s*:/.exec(body);
    if (singleParams && !/\bfor\b/.test(body)) {
        const replace = /\.replace\(\s*(\w+)\s*,\s*(\w+)\s*(?:,\s*(?:\w+|[1-9]\d*)\s*)?\)/.exec(body);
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
