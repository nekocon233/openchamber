import { describe, expect, it } from 'vitest';
import { buildSkillReadPart } from './skill-records.js';
import { partsForCodexItem } from './codex/items.js';
import { projectCodexTurns } from './codex/projector.js';
import { showsWithFileChangesOnly } from '@openchamber/ui/components/chat/message/parts/toolRenderUtils';
import { selectLoadedSkills } from '@openchamber/ui/components/chat/work-status/loadedSkills';

const context = { sessionId: 'ncx_thread', threadId: 'thread', messageId: 'assistant', start: 1, end: 2 };
describe('native skill and MCP provenance', () => {
  it('uses a successful manifest read, including relative paths, as loading evidence', () => {
    const part = buildSkillReadPart({ filePath: 'SKILL.md', cwd: '/skills/example', id: 'skill', sessionID: 'ncl_session', messageID: 'assistant', start: 1, end: 2 });
    expect(part).toMatchObject({ tool: 'skill', state: { input: { name: 'example' }, metadata: { dir: '/skills/example', source: 'read' } } });
    expect(buildSkillReadPart({ filePath: '/work/README.md', id: 'read' })).toBeNull();
  });
  it('shows explicit Codex skill input once and tolerates malformed unrelated items', () => {
    const records = projectCodexTurns({
      sessionId: 'ncx_thread', threadId: 'thread', cwd: '/work', threadModel: 'model',
      turns: [{ id: 'turn', status: 'completed', items: [null, { type: 'userMessage', id: 'user', content: [
        { type: 'text', text: 'Use the skill' }, { type: 'skill', name: 'example', path: '/skills/example/SKILL.md' },
      ] }] }],
    });
    expect(records.flatMap((record) => record.parts).filter((part) => part.type === 'tool' && part.tool === 'skill')).toHaveLength(1);
    expect(records.map((record) => record.info.role)).toEqual(['user', 'assistant']);
  });
  it('shows the skill a compound Codex command read, excluding other skills listed alongside it', () => {
    const command = 'cat .agents/skills/guide/SKILL.md\npwd\nfor file in .agents/skills/*/SKILL.md; do head -4 "$file"; done';
    const item = {
      type: 'commandExecution', id: 'exec', command: `/bin/bash -lc "${command}"`,
      commandActions: [{ type: 'unknown', command }], status: 'completed', exitCode: 0,
      aggregatedOutput: '---\nname: guide\n---\nInstructions\n/project\n---\nname: other\n---\n',
    };
    const records = projectCodexTurns({
      sessionId: context.sessionId, threadId: context.threadId, cwd: '/project', threadModel: 'model',
      turns: [{ id: 'turn', status: 'completed', items: [item] }],
    });
    const assistant = records.find((record) => record.info.role === 'assistant');
    expect(assistant.parts.map((part) => part.tool)).toEqual(['bash', 'skill']);
    expect(assistant.parts.filter((part) => showsWithFileChangesOnly(part)).map((part) => part.tool)).toEqual(['skill']);
    expect(selectLoadedSkills([assistant.info], { [assistant.info.id]: assistant.parts })).toEqual([
      { id: 'guide', name: 'guide', directory: '/project/.agents/skills/guide' },
    ]);
  });

  it('keeps structured Codex reads and adds only missing skills from the shell output', () => {
    const item = {
      type: 'commandExecution', id: 'mixed', command: 'read skills', cwd: '/work', status: 'completed', exitCode: 0,
      commandActions: [
        { type: 'read', command: 'cat one/SKILL.md', path: 'one/SKILL.md' },
        { type: 'search', command: 'rg -n TODO', path: null },
        { type: 'unknown', command: 'cat skills/two/SKILL.md | head -100' },
      ],
      aggregatedOutput: '---\nname: one\n---\nFirst\n---\nname: two\n---\nSecond',
    };
    const [bash, ...skills] = partsForCodexItem(item, context);
    expect(skills.map((part) => part.state.input.id)).toEqual(['one', 'two']);
    expect(skills[0].id).toBe(`${bash.id}_s0`);
    expect(skills[1].state.metadata.dir).toBe('/work/skills/two');
  });

  it('requires a successful Codex command and matching output for inferred reads', () => {
    const item = {
      type: 'commandExecution', id: 'shell', command: 'cat /skills/demo/SKILL.md', commandActions: [],
      status: 'completed', exitCode: 0, aggregatedOutput: '---\nname: demo\n---\nGuide',
    };
    const tools = (changes, end = 2) => partsForCodexItem({ ...item, ...changes }, { ...context, end }).map((part) => part.tool);
    expect(tools({})).toEqual(['bash', 'skill']);
    expect(tools({ command: '/bin/bash -lc "cat /skills/demo/SKILL.md"' })).toEqual(['bash', 'skill']);
    expect(tools({}, null)).toEqual(['bash']);
    expect(tools({ status: 'failed' })).toEqual(['bash']);
    expect(tools({ exitCode: 1 })).toEqual(['bash']);
    expect(tools({ exitCode: null })).toEqual(['bash']);
    expect(tools({ command: 'echo cat /skills/demo/SKILL.md' })).toEqual(['bash']);
    expect(tools({ aggregatedOutput: '---\nname: other\n---' })).toEqual(['bash']);
    const scan = 'for file in /skills/*/SKILL.md; do echo "$file"; head -3 "$file"; done';
    const other = '/skills/other/SKILL.md\n---\nname: other\n---\n';
    const headers = '/skills/demo/SKILL.md\n---\nname: demo\n---\n' + other;
    expect(tools({ command: 'false && cat /skills/demo/SKILL.md\n' + scan, aggregatedOutput: headers })).toEqual(['bash']);
    expect(tools({
      command: 'cat /skills/demo/SKILL.md\n' + scan,
      aggregatedOutput: '---\nname: demo\n---\n---\nGuide\n' + other,
    })).toEqual(['bash', 'skill']);
  });

  it('does not use a subshell or unconfirmed directory change for a relative skill link', () => {
    const read = (prefix) => partsForCodexItem({
      type: 'commandExecution', id: 'shell', cwd: '/repo', command: prefix + 'cat skills/demo/SKILL.md',
      commandActions: [], status: 'completed', exitCode: 0, aggregatedOutput: '---\nname: demo\n---\nGuide',
    }, context)[1];
    expect(read('cd sub | true\n').state.metadata.dir).toBe('/repo/skills/demo');
    expect(read('cd sub && ').state.metadata.dir).toBe('/repo/sub/skills/demo');
    expect(read('cd missing; ').state.metadata.dir).toBeUndefined();
  });

  it('keeps structured MCP calls visible and preserves MCP error results', () => {
    const [part] = partsForCodexItem({ type: 'mcpToolCall', id: 'call', server: 'docs', tool: 'skill', arguments: {}, status: 'completed', result: { content: [{ text: 'Tool failed' }], isError: true } }, context);
    expect(part).toMatchObject({ tool: 'docs_skill', state: { status: 'error', metadata: { openchamberToolSource: 'mcp' } } });
    expect(showsWithFileChangesOnly(part)).toBe(true);
  });
});
