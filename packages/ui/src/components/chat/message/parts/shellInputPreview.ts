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

export const writesReplacementPairs = (body: string): boolean => {
    const parameter = /^\s*,\s*(\w+)\s*\)\s*:/.exec(body);
    const loop = /\bfor\s+(\w+)\s*,\s*(\w+)(?:\s*,\s*\*\w+)?\s+in\s+(\w+)\s*:/.exec(body);
    const replace = /\.replace\(\s*(\w+)\s*,\s*(\w+)\s*[,)]/.exec(body);
    return Boolean(parameter && loop && replace && parameter[1] === loop[3] && loop[1] === replace[1] && loop[2] === replace[2]);
};

export const replacementPairs = (call: string): ShellInputChange[] => {
    const path = literal(call);
    if (!path || !/^\s*,\s*\[/.test(path.rest)) return [];
    let source = path.rest.replace(/^\s*,\s*\[/, '');
    const changes: ShellInputChange[] = [];
    while (/^\s*\(/.test(source)) {
        const before = literal(source.replace(/^\s*\(/, ''));
        if (!before || !/^\s*,/.test(before.rest)) return [];
        const after = literal(before.rest.replace(/^\s*,/, ''));
        const end = after && /^\s*(?:,\s*\d+\s*)?,?\s*\)\s*(?:,|(?=\]))/.exec(after.rest);
        if (!after || !end) return [];
        if (before.value !== after.value) changes.push({ before: before.value, after: after.value });
        source = after.rest.slice(end[0].length);
    }
    return /^\s*\]\s*\)/.test(source) ? changes : [];
};

export const sedReplacement = (expression: string): ShellInputChange[] => {
    if (!/^s[|/#:]/.test(expression)) return [];
    const [, before, after, flags, extra] = expression.split(expression[1]);
    if (!before || flags === undefined || extra !== undefined || !/^g?$/.test(flags)) return [];
    if (/[\\.^$*[\]\x60]/.test(before.replace(/\\[.^$*[\]]/g, '')) || /[\\&$\x60]/.test(after)) return [];
    return [{ before: before.replace(/\\([.^$*[\]])/g, '$1'), after }];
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
