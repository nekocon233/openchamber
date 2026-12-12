import os from 'node:os';
import path from 'node:path';
import { isString } from '../shared/guards.js';
import { buildToolPart } from './records.js';
import type { NativeToolPart } from './records.js';

interface SkillReadContext {
  id: string;
  sessionID: string;
  messageID: string;
  start: number;
  end: number;
}

export interface BuildSkillReadPartInput extends SkillReadContext {
  filePath: string;
  cwd?: string | undefined;
}

const skillPart = (context: SkillReadContext, name: string, dir: string | undefined): NativeToolPart => buildToolPart({
  id: context.id,
  callID: context.id,
  sessionID: context.sessionID,
  messageID: context.messageID,
  tool: 'skill',
  input: { id: name, name },
  title: name,
  start: context.start,
  metadata: dir ? { dir, source: 'read' } : { source: 'read' },
  result: { status: 'completed', output: '', end: context.end },
});

export const skillManifest = (filePath: string, cwd: string): { name: string; dir: string } | null => {
  if (!/(?:^|[\\/])SKILL\.md$/i.test(filePath)) return null;
  const file = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
  const name = /([^\\/]+)[\\/]SKILL\.md$/i.exec(file)?.[1];
  return name ? { name, dir: file.replace(/[\\/]SKILL\.md$/i, '') } : null;
};

export const buildSkillReadPart = (input: BuildSkillReadPartInput): NativeToolPart | null => {
  const manifest = skillManifest(input.filePath, input.cwd || '.');
  return manifest ? skillPart(input, manifest.name, manifest.dir) : null;
};

const readers = new Set(['cat', 'head', 'tail', 'sed', 'bat']);

export const shellSkillReads = (command: string, output: string, cwd: string): Map<string, string | undefined> => {
  const folders = new Map<string, string | undefined>();
  const names = new Set<string>();
  const listsManifests = /[*?][^/\s]*\/SKILL\.md/i.test(command);
  for (const header of output.matchAll(/^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/gm)) {
    if (listsManifests) {
      const body = output.slice(header.index + header[0].length).trimStart();
      if (!body || /^[^\n]*\/SKILL\.md[ \t]*\r?(?:\n|$)/i.test(body) || /^---[ \t]*\r?\nname:/.test(body)) continue;
    }
    const name = /^name:[ \t]*['"]?([^'"\s]+)['"]?[ \t]*\r?$/m.exec(header[1] ?? '')?.[1];
    if (name) names.add(name);
  }
  if (!names.size) return folders;
  let directory: string | undefined = cwd;
  let destination: string | undefined;
  let program: string | undefined;
  for (const [token] of command.matchAll(/'[^']*'|"[^"]*"|[^\s'";&|<>]+|&&|\|\||[;&|<>\n]/g)) {
    if (/^[;&|\n]/.test(token)) {
      if (program === 'cd' && token !== '|' && token !== '&') {
        directory = token === '&&' ? destination : undefined;
      }
      destination = undefined;
      program = undefined;
      continue;
    }
    if (program === undefined || token === '>' || token === '<') {
      program = path.basename(token);
      continue;
    }
    if (program !== 'cd' && !readers.has(program)) continue;
    const file = token.replace(/^(['"])(.*)\1$/, '$2');
    if (file.startsWith('-') || (program !== 'cd' && !/(?:^|\/)SKILL\.md$/i.test(file))) continue;
    const expanded = token.startsWith("'") ? file : file.replace(/^(?:~|\$HOME)\//, () => `${os.homedir()}/`);
    if (/[$`*?]/.test(expanded)) continue;
    const resolved = path.isAbsolute(expanded) ? expanded : directory ? path.resolve(directory, expanded) : undefined;
    if (program === 'cd') {
      destination = resolved;
      continue;
    }
    const folder = resolved ? path.dirname(resolved) : undefined;
    const name = path.basename(folder ?? path.dirname(expanded));
    if (!names.has(name)) continue;
    folders.set(name, folders.has(name) && folders.get(name) !== folder ? undefined : folder);
  }
  return folders;
};

export const skillReadsForTool = (part: NativeToolPart, cwd: string): NativeToolPart[] => {
  const { state } = part;
  if (state.status !== 'completed' || state.metadata.nativeInputTruncated || state.metadata.openchamberToolSource === 'mcp') return [];
  const { filePath, command } = state.input;
  const input = part.tool === 'read' ? filePath : part.tool === 'bash' ? command : undefined;
  if (!isString(input) || !/SKILL\.md/i.test(input)) return [];
  const context = {
    id: `${part.id}_skill`,
    sessionID: part.sessionID,
    messageID: part.messageID,
    start: state.time.start,
    end: state.time.end ?? state.time.start,
  };
  const skills: NativeToolPart[] = [];
  if (part.tool === 'read') {
    const skill = buildSkillReadPart({ ...context, filePath: input, cwd });
    if (skill) skills.push(skill);
  } else {
    for (const [name, dir] of shellSkillReads(input, state.output, cwd)) {
      const id = skills.length ? `${context.id}${skills.length}` : context.id;
      skills.push(skillPart({ ...context, id }, name, dir));
    }
  }
  if (state.metadata.nativeBackend) {
    for (const skill of skills) skill.state.metadata.nativeBackend = state.metadata.nativeBackend;
  }
  return skills;
};
