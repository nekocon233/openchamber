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

const literal = (source: string) => {
    const start = /^\s*('''|"""|'|")/.exec(source);
    if (!start) return null;
    const quote = start[1];
    let value = '';
    for (let index = start[0].length; index < source.length; index++) {
        if (source.startsWith(quote, index)) return { value, rest: source.slice(index + quote.length) };
        const char = source[index];
        if (char === '\\') {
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

export const literalWrite = (argument: string): ShellInputChange[] => {
    const content = literal(argument);
    return content && /^\s*\)/.test(content.rest) ? [{ before: '', after: content.value }] : [];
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
