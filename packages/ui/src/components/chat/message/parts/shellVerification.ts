import type { ShellStatement } from './shellLexer';

export type VerificationInsight = {
    category: 'verification';
    mutatesState: false;
    kind: 'test' | 'typecheck' | 'lint' | 'build';
    runner: string;
    passed?: number;
    failed?: number;
    skipped?: number;
    errors?: number;
    failureLines: string[];
};

const programBase = (word: string | undefined): string => {
    if (!word) return '';
    const slash = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'));
    return slash >= 0 ? word.slice(slash + 1) : word;
};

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

        if (bunPass || bunFail) {
            passed = bunPass ? Number(bunPass[1]) : undefined;
            failed = bunFail ? Number(bunFail[1]) : undefined;
            skipped = bunSkip ? Number(bunSkip[1]) : undefined;
        } else if (genPass || genFail) {
            passed = genPass ? Number(genPass[1]) : undefined;
            failed = genFail ? Number(genFail[1]) : undefined;
            skipped = genSkip ? Number(genSkip[1]) : undefined;
        }
    } else if (kind === 'typecheck' || kind === 'lint') {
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
            if (/^(?:FAIL|FAILED|✗|×|error TS\d+|AssertionError|Error:|E\s{3,}|●\s)/i.test(line) || /\berror TS\d+:/.test(line)) {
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

export function classifyVerification(stmt: ShellStatement, output?: string, status?: string): VerificationInsight | null {
    const program = programBase(stmt.words[0]);
    const args = stmt.words.slice(1);
    if (!program || args.includes('--help') || args.includes('--version')) return null;

    let kind: VerificationInsight['kind'] | null = null;
    let runner = program;

    if (program === 'bun' || program === 'npm' || program === 'pnpm' || program === 'yarn' || program === 'npx') {
        const first = args[0] === 'run' ? args[1] : args[0];
        if (!first) return null;
        if (first === 'test' || first.startsWith('test:') || first === 'vitest' || first === 'jest' || first === 'playwright') {
            kind = 'test';
            runner = first === 'test' ? `${program} test` : first;
        } else if (first === 'typecheck' || first === 'type-check' || first.startsWith('type-check:') || first === 'tsc') {
            kind = 'typecheck';
            runner = first;
        } else if (first === 'lint' || first.startsWith('lint:') || first === 'check:changed' || first === 'oxlint' || first === 'eslint') {
            kind = 'lint';
            runner = first;
        } else if (first === 'build' || first.startsWith('build:') || first === 'vite') {
            if (first !== 'vite' || args.includes('build')) {
                kind = 'build';
                runner = first === 'build' ? `${program} build` : first;
            }
        }
    } else if (program === 'vitest' || program === 'jest' || program === 'pytest') {
        kind = 'test';
        runner = program;
    } else if ((program === 'python' || program === 'python3') && args[0] === '-m' && args[1] === 'pytest') {
        kind = 'test';
        runner = 'pytest';
    } else if (program === 'go' && (args[0] === 'test' || args[0] === 'build')) {
        kind = args[0] === 'test' ? 'test' : 'build';
        runner = `go ${args[0]}`;
    } else if (program === 'cargo' && (args[0] === 'test' || args[0] === 'build' || args[0] === 'check')) {
        kind = args[0] === 'test' ? 'test' : args[0] === 'check' ? 'typecheck' : 'build';
        runner = `cargo ${args[0]}`;
    } else if (program === 'tsc' || program === 'mypy') {
        kind = 'typecheck';
        runner = program;
    } else if (program === 'oxlint' || program === 'eslint' || program === 'ruff') {
        kind = 'lint';
        runner = program;
    } else if (program === 'docker' && args[0] === 'build') {
        kind = 'build';
        runner = 'docker build';
    } else if (program === 'vite' && args[0] === 'build') {
        kind = 'build';
        runner = 'vite build';
    }

    if (!kind) return null;
    const isError = status === 'error' || status === 'failed';
    const metrics = parseVerificationMetrics(output, kind, isError);
    return {
        category: 'verification',
        mutatesState: false,
        kind,
        runner,
        ...metrics,
    };
}
