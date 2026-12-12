import { z } from 'zod';
import type { ToolInput } from '@/lib/opencode/model';

const commandText = z.string().catch('');
const writers = new Set(['cp', 'mv', 'rm', 'touch', 'truncate', 'ln', 'chmod', 'chown']);
const wrappers = new Set(['command', 'env', 'sudo', 'exec', 'then', 'do', 'else']);
const interpreter = /^(?:python(?:\d+(?:\.\d+)?)?|node|nodejs|bun|deno)$/;
const streamTarget = /^(?:\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)|nul|&\d+|\/(?:private\/|var\/)?tmp\/.*\.log)$/i;
const xargsOptions = new Set(['-I', '-n', '-P', '-L', '-d', '-s', '-E', '--replace', '--max-args', '--max-procs']);

const scriptTokens = /#[^\n]*|\/\/[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\b(open|write_text|write_bytes|writeFile(?:Sync)?|appendFile(?:Sync)?|createWriteStream|writeTextFile(?:Sync)?|Bun\.write)\s*\(|[(),]/g;
const writeMode = /^\s*(?:mode\s*=\s*)?['"][rbt]*[wax+][rwbta+x]*['"]/;

const writesInScript = (code: string): boolean => {
    let openDepth = 0;
    for (const match of code.matchAll(scriptTokens)) {
        const [token, call] = match;
        if (call && call !== 'open') return true;
        if (call === 'open') openDepth = 1;
        else if (openDepth && token === '(') openDepth++;
        else if (openDepth && token === ')') openDepth--;
        else if (openDepth === 1 && token === ',' && writeMode.test(code.slice(match.index + 1))) return true;
    }
    return false;
};

const editsFiles = (words: string[]): boolean => {
    const [program, ...args] = words;
    if (!program || args.includes('--help') || args.includes('--version')) return false;
    if (program === 'apply_patch') return true;
    if (program === 'patch') return !args.includes('--dry-run');
    if (!args.length) return false;
    if (writers.has(program)) return true;
    if (program === 'tee') return args.some((arg) => !arg.startsWith('-') && !streamTarget.test(arg));
    if (program === 'sed' || program === 'gsed' || program === 'perl' || program === 'ruby') {
        return args.some((arg) => /^(-[a-zA-Z]*i|--in-place(?:=|$))/.test(arg));
    }
    if (program === 'git') {
        const action = args[0] === '-C' ? args[2] : args[0];
        if (action === 'apply') return !args.some((arg) => ['--check', '--stat', '--numstat', '--summary'].includes(arg));
        return action === 'restore' || action === 'mv' || action === 'rm' || (action === 'checkout' && args.includes('--'));
    }
    if (interpreter.test(program)) {
        const flag = args.findIndex((arg) => ['-c', '-e', '--eval', 'eval'].includes(arg));
        return flag >= 0 && writesInScript(args[flag + 1] ?? '');
    }
    return false;
};

export const hasShellEdit = (input: ToolInput): boolean => {
    const command = commandText.parse(input.command);
    const words: string[] = [];
    let hereDoc: { end: string; script: boolean; start: number } | undefined;
    const lines = command.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
        if (hereDoc) {
            if (line.trim() !== hereDoc.end) continue;
            if (hereDoc.script && writesInScript(lines.slice(hereDoc.start, index).join('\n'))) return true;
            hereDoc = undefined;
            continue;
        }
        let redirect = false;
        for (const [token, delimiter] of line.matchAll(/#[^\n]*|'[^']*'|"(?:\\.|[^"\\])*"|\\.|<<-?\s*['"]?([\w-]+)['"]?|>>?&\d+|>>?|[;|&()]|[^\s'"\\<>;|&()]+/g)) {
            if (token.startsWith('#')) break;
            if (delimiter) {
                hereDoc = { end: delimiter, script: interpreter.test(words[0]), start: index + 1 };
                continue;
            }
            if (token === '>' || token === '>>') {
                redirect = true;
                continue;
            }
            if (token.startsWith('>&')) continue;
            if (/^[;|&()]/.test(token)) {
                if (editsFiles(words)) return true;
                words.length = 0;
                continue;
            }
            const word = token.replace(/^(['"])(.*)\1$/, '$2');
            if (redirect) {
                if (!streamTarget.test(word)) return true;
                redirect = false;
                continue;
            }
            if (!words.length) {
                if (wrappers.has(word) || /^[A-Za-z_]\w*=/.test(word)) continue;
                words.push(word.slice(word.lastIndexOf('/') + 1));
            } else if (words[0] === 'xargs' && !word.startsWith('-') && !xargsOptions.has(words[words.length - 1])) {
                words.length = 0;
                words.push(word.slice(word.lastIndexOf('/') + 1));
            } else {
                words.push(word);
            }
        }
        if (editsFiles(words)) return true;
        words.length = 0;
    }
    return false;
};
