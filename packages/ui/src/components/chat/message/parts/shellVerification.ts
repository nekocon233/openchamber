import { isThrowawayScriptPath, type ShellStatement } from './shellLexer';

export type VerificationInsight = {
    category: 'verification';
    mutatesState: false;
    kind: 'test' | 'typecheck' | 'lint' | 'build' | 'check';
    runner: string;
    passed?: number;
    failed?: number;
    skipped?: number;
    errors?: number;
    failureLines: string[];
    failing: boolean;
};

const programBase = (word: string | undefined): string => {
    if (!word) return '';
    const slash = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'));
    return slash >= 0 ? word.slice(slash + 1) : word;
};

const FAILURE_LINE = /^(?:FAIL(?:ED)?\b|not ok \d+|✗|×|error TS\d+|AssertionError|Error:(?!\s*[|>]-?\s*$)|E\s{3,}|●\s)/i;

type VerificationMetrics = {
    passed?: number;
    failed?: number;
    skipped?: number;
    errors?: number;
    failureLines: string[];
};

function parseVerificationMetrics(
    output: string | undefined,
    kind: VerificationInsight['kind'],
    isError: boolean,
): VerificationMetrics {
    if (!output) return { failureLines: [] };
    let passed: number | undefined;
    let failed: number | undefined;
    let skipped: number | undefined;
    let errors: number | undefined;

    if (kind === 'test') {
        const bunPass = /^\s*(\d+)\s+pass\b/m.exec(output);
        const bunFail = /^\s*(\d+)\s+fail\b/m.exec(output);
        const bunSkip = /^\s*(\d+)\s+skip\b/m.exec(output);
        const genPass = /\b(\d+)\s+passed\b/i.exec(output);
        const genFail = /\b(\d+)\s+failed\b/i.exec(output);
        const genSkip = /\b(\d+)\s+skipped\b/i.exec(output);
        const tapPass = /^# pass (\d+)$/m.exec(output);
        const tapFail = /^# fail (\d+)$/m.exec(output);
        const tapSkip = /^# skipped (\d+)$/m.exec(output);

        if (bunPass || bunFail) {
            passed = bunPass ? Number(bunPass[1]) : undefined;
            failed = bunFail ? Number(bunFail[1]) : undefined;
            skipped = bunSkip ? Number(bunSkip[1]) : undefined;
        } else if (genPass || genFail) {
            passed = genPass ? Number(genPass[1]) : undefined;
            failed = genFail ? Number(genFail[1]) : undefined;
            skipped = genSkip ? Number(genSkip[1]) : undefined;
        } else if (tapPass || tapFail) {
            passed = tapPass ? Number(tapPass[1]) : undefined;
            failed = tapFail ? Number(tapFail[1]) : undefined;
            skipped = tapSkip ? Number(tapSkip[1]) : undefined;
        }
    } else if (kind === 'typecheck' || kind === 'lint' || kind === 'check') {
        const tsErrors = output.match(/\berror TS\d+:/g);
        const countMatch = /\bFound\s+(\d+)\s+errors?\b/i.exec(output);
        const oxlintMatch = /\bFound\s+\d+\s+warnings?\s+and\s+(\d+)\s+errors?\b/i.exec(output);
        if (oxlintMatch) errors = Number(oxlintMatch[1]);
        else if (countMatch) errors = Number(countMatch[1]);
        else if (tsErrors) errors = tsErrors.length;
    }

    const failureLines: string[] = [];
    if (isError || (failed !== undefined && failed > 0) || (errors !== undefined && errors > 0)) {
        const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        for (const line of lines) {
            if (FAILURE_LINE.test(line) || /\berror TS\d+:/.test(line)) {
                failureLines.push(line.length > 140 ? `${line.slice(0, 140)}…` : line);
                if (failureLines.length >= 3) break;
            }
        }
        if (failureLines.length === 0 && isError) {
            for (const line of lines.slice(-2)) {
                failureLines.push(line.length > 140 ? `${line.slice(0, 140)}…` : line);
            }
        }
    }

    return { passed, failed, skipped, errors, failureLines };
}

type CheckRun = { kind: VerificationInsight['kind']; runner: string };

const runnerBinKind = (name: string): VerificationInsight['kind'] | null => {
    switch (name) {
        case 'vitest':
        case 'jest':
        case 'mocha':
        case 'pytest':
            return 'test';
        case 'tsc':
        case 'mypy':
            return 'typecheck';
        case 'eslint':
        case 'oxlint':
        case 'ruff':
            return 'lint';
        default:
            return null;
    }
};
const PACKAGE_MANAGERS = new Set(['bun', 'npm', 'pnpm', 'yarn', 'npx', 'bunx']);
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|py)$/;
const INLINE_CODE_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c']);
const SCRIPT_VALUE_FLAGS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--env-file']);
const MAKE_VALUE_FLAGS = new Set(['-C', '-f', '-j', '-l', '--directory', '--file']);

const isScriptPath = (word: string): boolean => word.includes('/') || SCRIPT_FILE.test(word);

const nameKind = (name: string): VerificationInsight['kind'] | null => {
    const words = name.toLowerCase().split(/[-_.:]+/).filter(Boolean);
    if (words.some((word) => word === 'test' || word === 'tests') || /\.spec$/i.test(name)) return 'test';
    if (words[0] === 'type' && words[1] === 'check') return 'typecheck';
    for (const word of [words[0], words.at(-1)]) {
        if (word === 'verify') return 'test';
        if (word === 'typecheck') return 'typecheck';
        if (word === 'lint') return 'lint';
        if (word === 'check') return 'check';
        if (word === 'build') return 'build';
    }
    return null;
};

const runnerKind = (bin: string, next: string | undefined): VerificationInsight['kind'] | null => (
    bin === 'playwright' ? (next === 'test' ? 'test' : null) : runnerBinKind(bin)
);

const scriptRun = (path: string, directory: string): CheckRun | null => {
    const segments = path.split(/[\\/]/).filter(Boolean);
    const stem = (segments.at(-1) ?? '').replace(SCRIPT_FILE, '');
    const bin = runnerBinKind(stem);
    if (bin) return { kind: bin, runner: stem };
    if (isThrowawayScriptPath(path, directory)) return null;
    const kind = nameKind(stem) ?? (segments.at(-2) === 'verify' ? 'test' : null);
    return kind ? { kind, runner: segments.slice(-2).join('/') } : null;
};

const scriptArgumentRun = (args: readonly string[], directory: string): CheckRun | null => {
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--test') return { kind: 'test', runner: 'node --test' };
        if (arg === '-m') return args[index + 1] === 'pytest' ? { kind: 'test', runner: 'pytest' } : null;
        if (INLINE_CODE_FLAGS.has(arg)) return null;
        if (SCRIPT_VALUE_FLAGS.has(arg)) {
            index++;
            continue;
        }
        if (arg.startsWith('-')) continue;
        return scriptRun(arg, directory);
    }
    return null;
};

const packageScriptRun = (program: string, args: readonly string[], directory: string): CheckRun | null => {
    const rest = args[0] === 'run' || args[0] === 'x' || args[0] === 'exec' ? args.slice(1) : args;
    const index = rest.findIndex((arg) => !arg.startsWith('-'));
    const first = rest[index];
    if (!first) return null;
    if (program === 'bun' && isScriptPath(first)) return scriptRun(first, directory);
    if (first === 'vite') return rest.includes('build') ? { kind: 'build', runner: first } : null;
    const kind = runnerKind(first, rest[index + 1]) ?? nameKind(first);
    if (!kind) return null;
    return { kind, runner: first === 'test' || first === 'build' ? `${program} ${first}` : first };
};

const makeRun = (args: readonly string[]): CheckRun | null => {
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (MAKE_VALUE_FLAGS.has(arg)) {
            index++;
            continue;
        }
        if (arg.startsWith('-') || arg.includes('=')) continue;
        const kind = nameKind(arg);
        return kind ? { kind, runner: `make ${arg}` } : null;
    }
    return null;
};

const subcommandRun = (program: string, subcommand: string | undefined, kinds: Readonly<Partial<Record<string, VerificationInsight['kind']>>>): CheckRun | null => {
    const kind = subcommand ? kinds[subcommand] : undefined;
    return kind && subcommand ? { kind, runner: `${program} ${subcommand}` } : null;
};

const checkRun = (program: string, args: readonly string[], directory: string): CheckRun | null => {
    if (PACKAGE_MANAGERS.has(program)) return packageScriptRun(program, args, directory);
    switch (program) {
        case 'node':
        case 'tsx':
        case 'ts-node':
        case 'python':
        case 'python3':
            return scriptArgumentRun(args, directory);
        case 'deno':
            return args[0] === 'run' ? scriptArgumentRun(args.slice(1), directory) : subcommandRun(program, args[0], { test: 'test', check: 'typecheck', lint: 'lint' });
        case 'go':
        case 'dotnet':
            return subcommandRun(program, args[0], { test: 'test', build: 'build' });
        case 'cargo':
            return subcommandRun(program, args[0], { test: 'test', check: 'typecheck', build: 'build' });
        case 'docker':
        case 'vite':
            return subcommandRun(program, args[0], { build: 'build' });
        case 'make':
            return makeRun(args);
        default: {
            const kind = runnerKind(program, args[0]);
            return kind ? { kind, runner: program } : null;
        }
    }
};

export function classifyVerification(stmt: ShellStatement, output?: string, status?: string): VerificationInsight | null {
    const program = programBase(stmt.words[0]);
    const args = stmt.words.slice(1);
    if (!program || args.includes('--help') || args.includes('--version')) return null;
    const run = checkRun(program, args, stmt.directory);
    if (!run) return null;
    const isError = status === 'error' || status === 'failed';
    const metrics = parseVerificationMetrics(output, run.kind, isError);
    return {
        category: 'verification',
        mutatesState: false,
        ...run,
        ...metrics,
        failing: isError || Boolean(metrics.failed) || Boolean(metrics.errors),
    };
}
