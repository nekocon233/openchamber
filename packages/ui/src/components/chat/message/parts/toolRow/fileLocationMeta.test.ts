import { describe, expect, test } from 'bun:test';

import { analyzeFileLocation } from './fileLocationMeta';

describe('file location and critical file metadata', () => {
    test('detects worktrees, sibling repos, memory files and config paths outside the active workspace', () => {
        expect(analyzeFileLocation('/opt/openchamber-worktrees/feat-vis/packages/ui/src/App.tsx', '/opt/openchamber')).toEqual({
            location: { kind: 'worktree', label: 'feat-vis' },
            displayPath: 'packages/ui/src/App.tsx',
            criticalKind: null,
            warning: false,
        });

        expect(analyzeFileLocation('/opt/perohub/host/web/src/App.tsx', '/opt/openchamber')).toEqual({
            location: { kind: 'repo', label: 'perohub' },
            displayPath: 'host/web/src/App.tsx',
            criticalKind: null,
            warning: false,
        });

        expect(analyzeFileLocation('/home/user/.claude/projects/-opt-openchamber/memory/MEMORY.md', '/opt/openchamber')).toEqual({
            location: { kind: 'memory' },
            displayPath: 'MEMORY.md',
            criticalKind: 'rules',
            warning: false,
        });

        expect(analyzeFileLocation('/home/user/.config/magpie/providers.json', '/opt/openchamber')).toEqual({
            location: { kind: 'config' },
            displayPath: 'magpie/providers.json',
            criticalKind: null,
            warning: false,
        });

        expect(analyzeFileLocation('/etc/nginx/sites-enabled/app.conf', '/opt/openchamber')).toEqual({
            location: { kind: 'config' },
            displayPath: '/etc/nginx/sites-enabled/app.conf',
            criticalKind: 'env',
            warning: true,
        });
    });

    test('tags critical files and limits warning tone to system and env configs', () => {
        expect(analyzeFileLocation('/opt/openchamber/.github/workflows/ci.yml', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'workflow',
            warning: false,
        });

        expect(analyzeFileLocation('/opt/openchamber/.env.production', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'env',
            warning: true,
        });

        expect(analyzeFileLocation('/opt/openchamber/Dockerfile', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'env',
            warning: false,
        });

        expect(analyzeFileLocation('/opt/openchamber/package.json', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'deps',
            warning: false,
        });

        expect(analyzeFileLocation('/opt/openchamber/db/migrations/001_init.sql', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'schema',
            warning: false,
        });

        expect(analyzeFileLocation('/opt/openchamber/AGENTS.md', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: 'rules',
            warning: false,
        });
    });

    test('leaves ordinary workspace files and generic tmp paths unbadged', () => {
        expect(analyzeFileLocation('/opt/openchamber/packages/ui/src/index.ts', '/opt/openchamber')).toMatchObject({
            location: null,
            criticalKind: null,
            warning: false,
        });

        expect(analyzeFileLocation('/tmp/an-isolated-worktree-with-a-long-name/packages/ui/src/example.ts', '/workspace')).toMatchObject({
            location: null,
            criticalKind: null,
            warning: false,
        });
    });

    test('handles Windows drive roots, case-insensitive drive letters and relative sibling paths', () => {
        expect(analyzeFileLocation('C:\\Windows\\System32\\drivers\\etc\\hosts', 'C:\\openchamber')).toMatchObject({
            location: null,
        });

        expect(analyzeFileLocation('c:\\work\\openchamber\\src\\App.tsx', 'C:\\work\\openchamber')).toMatchObject({
            location: null,
        });

        expect(analyzeFileLocation('c:\\work\\perohub\\src\\App.tsx', 'C:\\work\\openchamber')).toEqual({
            location: { kind: 'repo', label: 'perohub' },
            displayPath: 'src/App.tsx',
            criticalKind: null,
            warning: false,
        });

        expect(analyzeFileLocation('../perohub/src/App.tsx', '/opt/openchamber')).toEqual({
            location: { kind: 'repo', label: 'perohub' },
            displayPath: 'src/App.tsx',
            criticalKind: null,
            warning: false,
        });
    });
});
