import React from 'react';
import { useStore } from 'zustand';

import { isShellTool } from '@/lib/opencode/tools';
import { attributedFileChanges } from './toolRenderUtils';
import type { Part, ToolPart } from '@/lib/opencode/model';
import { useDirectoryStore } from '@/sync/directory-sync-hooks';
import { isAbsoluteFilePath } from '@/lib/path-utils';
import { ConciseDiff } from './ConciseDiff';
import { conflictCommand } from './shellEdits';
import { scanShellStatements, type ShellStatement } from './shellLexer';
import { shellPreviewFiles } from './shellInputPreview';
import { isToolDiffPreviewOversized } from './toolDiffPreview';

const conflictSearch = /re\.finditer\(\s*r(["'])<<<<<<< ([\w./-]+)\\n\(\.\*\?\)=======\\n\(\.\*\?\)>>>>>>> ([\w./-]+)\\n\1,\s*(\w+),\s*re\.(?:S|DOTALL)\s*\)/;

const isVerificationStep = ({ words, redirects, hereDoc }: ShellStatement): boolean => {
    if (redirects.length || hereDoc) return false;
    if (words[0] !== 'git') return ['wc', 'for', 'echo', 'done'].includes(words[0]);
    if (words[1] === 'diff') return words.slice(2).every((arg) => arg === '--name-only' || arg === '--diff-filter=U');
    return words[1] === 'add' || words[1] === 'status';
};

const conflictScript = (part: ToolPart, path: string, role: 'inspect' | 'resolve') => {
    const state = part.state;
    if (state.status !== 'completed' || !isShellTool(part.tool) || !isAbsoluteFilePath(path)) return null;
    const { metadata, input, output } = state;
    if (metadata?.nativeInputTruncated || metadata?.nativeOutputTruncated || metadata?.openchamberToolSource === 'mcp'
        || metadata?.openchamberContentShell || attributedFileChanges(part.tool, input, metadata)) return null;
    const command = conflictCommand(input);
    if (!command) return null;
    const statements = scanShellStatements(command);
    const script = role === 'inspect' ? statements.at(-1) : statements[0];
    if (!script) return null;
    if (role === 'resolve' && !statements.slice(1).every(isVerificationStep)) return null;
    const doc = script.hereDoc;
    if (!doc?.closed || !doc.quoted || !/^python(?:\d+(?:\.\d+)?)?$/.test(doc.program)
        || script.redirects.length || !script.words.slice(1).every((arg) => arg === '-' || arg === '-I')) return null;
    const lines = doc.body.split(/[;\n]/).map((line) => line.trim()).filter(Boolean);
    if (lines.shift() !== 'import re') return null;
    const assigned = /^(\w+)\s*=\s*(['"])(\/[^'"\\]+)\2$/.exec(lines[0] ?? '');
    if (assigned) lines.shift();
    const read = /^(\w+)\s*=\s*open\((.+)\)\.read\(\)$/.exec(lines.shift() ?? '');
    if (!read) return null;
    const [, text, file] = read;
    if (assigned) {
        if (assigned[1] !== file || assigned[3] !== path || text === file) return null;
    } else if (file !== `'${path}'` && file !== `"${path}"`) return null;
    const search = lines.shift() ?? '';
    const match = conflictSearch.exec(search);
    if (!match || match[4] !== text) return null;
    const expression = search.replace(match[0], 'matches');
    return { lines, expression, file, text, ours: match[2], theirs: match[3], output, standalone: statements.length === 1 };
};

type ConflictScript = NonNullable<ReturnType<typeof conflictScript>>;

const readSides = ({ lines, expression, output }: ConflictScript) => {
    const loop = /^for (\w+) in matches:$/.exec(expression);
    if (!loop || lines.length !== 4 || isToolDiffPreviewOversized(output)) return null;
    const limit = (index: number, name: string) => {
        const line = 2 * (index - 1);
        if (lines[line] !== `print('---${name}---')` && lines[line] !== `print("---${name}---")`) return 0;
        const print = /^print\((\w+)\.group\(([12])\)(?:\[:(\d+)\])?\)$/.exec(lines[line + 1]);
        if (!print || print[1] !== loop[1] || Number(print[2]) !== index) return 0;
        return print[3] ? Number(print[3]) : Infinity;
    };
    const source = output.replace(/\r\n/g, '\n').replace(/\nShell cwd was reset to [^\n]+$/, '');
    if (!source.startsWith('---OURS---\n')) return null;
    const [left, right, extra] = source.slice('---OURS---\n'.length).split('\n---THEIRS---\n');
    if (!left?.endsWith('\n') || !right || extra !== undefined || /^(?:---OURS---|<<<<<<< |=======|>>>>>>> )/m.test(left + '\n' + right)) return null;
    const second = right.endsWith('\n\n') ? right.slice(0, -1) : right;
    if (left.length >= limit(1, 'OURS') || second.length >= limit(2, 'THEIRS')) return null;
    return { first: left, second: second.endsWith('\n') ? second : second + '\n' };
};

const resolvedBlock = (edit: ConflictScript, first: string, second: string) => {
    const { lines, text, file, output, standalone } = edit;
    const list = /^(\w+)\s*=\s*list\(matches\)$/.exec(edit.expression);
    if (!list || list[1] === text || list[1] === file) return null;
    const group = `${list[1]}[0]`;
    const code = lines.map((line) => line.replace(/"[^"]*"|'[^']*'|[ \t]+/g, (s) => s.trim()));
    if (code.shift() !== `assertlen(${list[1]})==1`) return null;
    let left = `${group}.group(1)`;
    const right = `${group}.group(2)`;
    const trim = /^(\w+)=(\w+)\[0\]\.group\(1\)\.rstrip\((['"])\\n\3\)\+(['"])\\n\\n\4$/.exec(code[0] ?? '');
    if (trim) {
        if (trim[2] !== list[1] || [text, file, list[1]].includes(trim[1])) return null;
        code.shift();
        left = trim[1];
    }
    const slice = code.shift() ?? '';
    const prefix = `${text}=${text}[:${group}.start()]+`;
    const suffix = `+${text}[${group}.end():]`;
    if (!slice.startsWith(prefix) || !slice.endsWith(suffix)) return null;
    const replacement = slice.slice(prefix.length, -suffix.length);
    if (code[0] === `assert'<<<<<<<'notin${text}` || code[0] === `assert"<<<<<<<"notin${text}`) code.shift();
    const write = code.shift();
    if (write !== `open(${file},'w').write(${text})` && write !== `open(${file},"w").write(${text})`) return null;
    if (code.length || !standalone) {
        const confirmation = /^print\((['"])([\w -]+)\1\)$/.exec(code[0] ?? '');
        if (code.length !== 1 || !confirmation || output.split(/\r?\n/, 1)[0] !== confirmation[2]) return null;
    }
    const ours = trim ? first.replace(/\n+$/, '') + '\n\n' : first;
    if (replacement === left + '+' + right) return ours + second;
    if (replacement === right + '+' + left) return second + ours;
    if (replacement === left) return ours;
    if (replacement === right) return second;
    return null;
};

const lastTool = (parts: Part[] = [], end = parts.length): ToolPart | undefined => {
    for (let i = end - 1; i >= 0; i--) {
        const item = parts[i];
        if (item.type === 'tool') return item;
    }
    return undefined;
};

const conflictPreview = (previous: ToolPart | undefined, part: ToolPart, path: string) => {
    if (!previous || previous.sessionID !== part.sessionID
        || previous.state.status !== 'completed' || part.state.status !== 'completed'
        || previous.state.time.end > part.state.time.start) return [];
    const read = conflictScript(previous, path, 'inspect');
    const edit = conflictScript(part, path, 'resolve');
    if (!read || !edit || read.ours !== edit.ours || read.theirs !== edit.theirs) return [];
    const sides = readSides(read);
    if (!sides) return [];
    const after = resolvedBlock(edit, sides.first, sides.second);
    if (after === null) return [];
    const before = '<<<<<<< ' + read.ours + '\n' + sides.first + '=======\n' + sides.second + '>>>>>>> ' + read.theirs + '\n';
    return shellPreviewFiles([{ path, label: '', preview: () => [{ before, after }] }]);
};

export const ShellConflictPreview = ({ part, path, directory }: { part: ToolPart; path: string; directory: string | undefined }) => {
    const store = useDirectoryStore(directory, { bootstrap: false });
    const messages = useStore(store, (state) => state.message[part.sessionID]);
    const previousId = React.useMemo(() => {
        if (!messages) return undefined;
        const index = messages.findIndex((message) => message.id === part.messageID);
        const current = messages[index];
        const previous = messages[index - 1];
        return current?.role === 'assistant' && current.parentID && previous?.role === 'assistant'
            && previous.parentID === current.parentID ? previous.id : undefined;
    }, [messages, part.messageID]);
    const current = useStore(store, (state) => state.part[part.messageID]);
    const earlier = useStore(store, (state) => previousId ? state.part[previousId] : undefined);
    const files = React.useMemo(() => {
        const index = current?.findIndex((item) => item.id === part.id) ?? -1;
        if (index < 0) return [];
        const previous = lastTool(current, index) ?? lastTool(earlier);
        return conflictPreview(previous, part, path);
    }, [part, current, earlier, path]);
    return files.length ? <ConciseDiff files={files} /> : null;
};
