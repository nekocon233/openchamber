import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createNativeRegistry } from '../registry.js';
import { codexPromptInput } from '../prompt-parts.js';

import { projectCodexTurns } from './projector.js';
import { materializeSessionSnapshots } from '@openchamber/ui/sync/materialization';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

const THREAD_ID = '01a0d2a6-b55b-7162-a837-c62053537e00';
const SESSION_ID = `ncx_${THREAD_ID}`;
const CLIENT_MESSAGE_ID = 'ncx_u_5b0e1c52-2f1f-4c3a-9d8e-0a7b6c5d4e3f';

const project = (turns, options = {}) => projectCodexTurns({
  sessionId: SESSION_ID,
  threadId: THREAD_ID,
  cwd: '/work/project',
  turns,
  threadModel: 'gpt-5.5',
  ...options,
});

describe('Codex history projection', () => {
  const records = project(fixture('gpt55-tools.turns.json').data);

  it.each(['current', 'path-note', 'legacy'])('keeps %s text attachments out of the user message text', (format) => {
    const text = 'File contents stay in the preview.\n';
    const base64 = Buffer.from(text).toString('base64');
    const url = `data:text/plain;base64,${base64}`;
    const inputUrl = format === 'path-note' ? `data:text/plain;x-openchamber=path-note;base64,${base64}` : url;
    const [attachment] = format === 'legacy'
      ? [{ type: 'text', text: `Attached file notes.txt:\n\n${text}` }]
      : codexPromptInput([{ type: 'file', filename: 'notes.txt', mime: 'text/plain', url: inputUrl }]);
    const typed = 'Attached file notes.txt:\n\nThis heading is part of my prompt.';
    const savedImage = 'data:image/png;base64,AAAA';
    const [user, cliUser] = project([{ id: 'attachment-turn', items: [
      { type: 'userMessage', id: 'attachment', clientId: CLIENT_MESSAGE_ID, content: [
        { type: 'text', text: 'Review the attachments.' }, { type: 'image', url: savedImage }, attachment,
        ...codexPromptInput([{ type: 'text', text: typed }]),
      ] },
      { type: 'userMessage', id: 'typed', content: [{ type: 'text', text: 'Attached file notes.txt:\n\nA prompt typed in the CLI.' }] },
    ] }]);
    expect(user.parts).toMatchObject([
      { type: 'text', text: 'Review the attachments.' },
      { type: 'text', text: typed },
      { id: `${CLIENT_MESSAGE_ID}_f0`, type: 'file', filename: 'image', mime: 'image/png', url: savedImage },
      { id: `${CLIENT_MESSAGE_ID}_f1`, type: 'file', filename: 'notes.txt', mime: 'text/plain', url },
    ]);
    expect(cliUser.parts).toMatchObject([{ type: 'text', text: 'Attached file notes.txt:\n\nA prompt typed in the CLI.' }]);
  });

  it('restores inline image filenames from paired saved-copy notes without stealing standalone path notes', () => {
    const pngUrl = 'data:image/png;base64,AAAA';
    const jpgUrl = 'data:image/jpeg;base64,BBBB';
    const notePart = (filename, path, detail) => {
      const text = `File saved on disk: [${filename}](${/[\s()]/.test(path) ? `<${path}>` : path})\n${detail}\n`;
      return {
        type: 'file',
        filename: path,
        mime: 'text/plain',
        url: `data:text/plain;x-openchamber=path-note;base64,${Buffer.from(text).toString('base64')}`,
      };
    };
    const [paired, standalone] = project([{ id: 'saved-copy-turn', items: [
      {
        type: 'userMessage',
        id: 'paired',
        clientId: CLIENT_MESSAGE_ID,
        content: codexPromptInput([
          { type: 'text', text: 'Compare [image-1.png] and [my shot (2).jpg]' },
          { type: 'file', filename: 'image-1.png', mime: 'image/png', url: pngUrl },
          notePart('image-1.png', '/tmp/opencode/openchamber/a/image-1.png', 'The same file is attached to this message.'),
          { type: 'file', filename: 'my shot (2).jpg', mime: 'image/jpeg', url: jpgUrl },
          notePart('my shot (2).jpg', '/tmp/opencode/openchamber/b/my shot (2).jpg', 'The same file is attached to this message.'),
        ]),
      },
      {
        type: 'userMessage',
        id: 'standalone',
        clientId: CLIENT_MESSAGE_ID,
        content: codexPromptInput([
          { type: 'text', text: 'Look at image and audio' },
          { type: 'file', filename: 'photo.png', mime: 'image/png', url: pngUrl },
          notePart('clip.mp3', '/tmp/opencode/openchamber/c/clip.mp3', 'The model cannot read this attachment directly. Open the file with your tools if you need it.'),
        ]),
      },
    ] }]);

    expect(paired.parts).toMatchObject([
      { type: 'text', text: 'Compare [image-1.png] and [my shot (2).jpg]' },
      { type: 'file', filename: 'image-1.png', mime: 'image/png', url: pngUrl },
      { type: 'file', filename: '/tmp/opencode/openchamber/a/image-1.png', mime: 'text/plain' },
      { type: 'file', filename: 'my shot (2).jpg', mime: 'image/jpeg', url: jpgUrl },
      { type: 'file', filename: '/tmp/opencode/openchamber/b/my shot (2).jpg', mime: 'text/plain' },
    ]);
    expect(standalone.parts).toMatchObject([
      { type: 'text', text: 'Look at image and audio' },
      { type: 'file', filename: 'image', mime: 'image/png', url: pngUrl },
      { type: 'file', filename: '/tmp/opencode/openchamber/c/clip.mp3', mime: 'text/plain' },
    ]);
  });

  it('keeps the user message id OpenChamber sent and answers it with one assistant message', () => {
    expect(records.map((record) => record.info.role)).toEqual(['user', 'assistant']);
    const [user, assistant] = records;
    expect(user.info).toMatchObject({
      id: CLIENT_MESSAGE_ID,
      sessionID: SESSION_ID,
      model: { providerID: 'codex-native', modelID: 'gpt-5.5' },
    });
    expect(user.parts[0].text).toContain('Do these steps in order');
    expect(assistant.info).toMatchObject({
      role: 'assistant',
      parentID: CLIENT_MESSAGE_ID,
      providerID: 'codex-native',
      modelID: 'gpt-5.5',
      finish: 'stop',
    });
    expect(assistant.info.time.completed).toBeGreaterThan(assistant.info.time.created);
    expect(user.info.time.created).toBeLessThan(assistant.info.time.created);
  });

  it('interleaves the agent text with its commands and file edits in item order', () => {
    const [, assistant] = records;
    expect(assistant.parts.map((part) => (part.type === 'tool' ? part.tool : part.type))).toEqual([
      'text', 'bash', 'text', 'apply_patch', 'text', 'apply_patch', 'text',
    ]);
  });

  it('shows the command the model asked for, with its output and exit code', () => {
    const bash = records[1].parts.find((part) => part.type === 'tool' && part.tool === 'bash');
    expect(bash.state).toMatchObject({
      status: 'completed',
      input: { command: 'cat notes.txt', workdir: '/work/project' },
      output: 'line one\nline two\n',
      metadata: { exit: 0 },
    });
  });

  it('turns file changes into unified diffs the patch renderer reads', () => {
    const patches = records[1].parts.filter((part) => part.type === 'tool' && part.tool === 'apply_patch');
    expect(patches[0].state.metadata.files).toEqual([{
      filePath: '/work/project/greeting.txt',
      type: 'add',
      diff: '--- /dev/null\n+++ /work/project/greeting.txt\n@@ -0,0 +1,1 @@\n+hi\n',
      additions: 1,
      deletions: 0,
    }]);
    expect(patches[1].state.metadata.files[0]).toMatchObject({
      type: 'update',
      diff: '--- /work/project/greeting.txt\n+++ /work/project/greeting.txt\n@@ -1 +1 @@\n-hi\n+hi there\n',
      additions: 1,
      deletions: 1,
    });
  });

  it('marks failed and interrupted turns as errors, and leaves running turns open', () => {
    const turn = (id, status, extra = {}) => ({
      id,
      status,
      startedAt: 1790240535,
      completedAt: status === 'inProgress' ? null : 1790240540,
      items: [
        { type: 'userMessage', id: `u-${id}`, content: [{ type: 'text', text: id }] },
        { type: 'agentMessage', id: `a-${id}`, text: 'partial' },
      ],
      ...extra,
    });
    const projected = project([
      turn('failed', 'failed', { error: { message: 'boom' } }),
      turn('interrupted', 'interrupted'),
      turn('running', 'inProgress'),
    ]);
    const assistants = projected.filter((record) => record.info.role === 'assistant');
    expect(assistants[0].info.error).toEqual({ name: 'UnknownError', data: { message: 'boom' } });
    expect(assistants[1].info.error.name).toBe('MessageAbortedError');
    expect(assistants[2].info.time.completed).toBeUndefined();
    expect(assistants[2].parts[0].time.end).toBeUndefined();
    expect(projected[0].info.id).toBe(`ncx_u_${THREAD_ID.replaceAll('-', '')}_u-failed`);
  });

  it('starts a new assistant segment after a message steered into a running turn', () => {
    const projected = project([{
      id: 'turn-1',
      status: 'completed',
      startedAt: 1790240535,
      completedAt: 1790240545,
      items: [
        { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'first' }] },
        { type: 'agentMessage', id: 'a1', text: 'working' },
        { type: 'userMessage', id: 'u2', content: [{ type: 'text', text: 'steer' }] },
        { type: 'agentMessage', id: 'a2', text: 'done' },
      ],
    }]);
    expect(projected.map((record) => record.info.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(projected[3].info.parentID).toBe(projected[2].info.id);
    expect(projected[1].info.id).not.toBe(projected[3].info.id);
    const created = projected.map((record) => record.info.time.created);
    expect(created).toEqual([...created].sort((left, right) => left - right));
  });
});

describe('Codex item lifecycle projection', () => {
  it('covers an item end that lands after the second-precision turn end', () => {
    const [user, assistant] = project([{
      id: 'turn-1', status: 'completed', startedAt: 1, completedAt: 2,
      items: [
        { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'run' }] },
        { type: 'commandExecution', id: 'exec-1', command: 'ls', status: 'completed' },
      ],
    }], { itemTimes: new Map([['exec-1', { start: 1100, end: 2100 }]]) });

    expect(user.info.time.created).toBe(1000);
    expect(assistant.info.time.created).toBe(1001);
    expect(assistant.info.time.completed).toBe(2100);
    expect(assistant.parts.find((part) => part.type === 'tool').state.time).toEqual({ start: 1100, end: 2100 });
  });

  it('shows what a command changed once it ended, from the record its hooks saved', () => {
    const record = { files: [{ filePath: '/work/project/notes.txt', hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ['-beta', '+gamma'] }] }], moreFiles: 0, changedFiles: ['/work/project/notes.txt'] };
    const command = (status, end) => project([{
      id: 'turn-1', status: end === null ? 'inProgress' : 'completed', startedAt: 1, completedAt: end === null ? null : 3,
      items: [
        { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'run' }] },
        { type: 'commandExecution', id: 'exec-1', command: 'python3 rewrite.py', status, exitCode: end === null ? null : 0 },
      ],
    }], { itemTimes: new Map([['exec-1', { start: 1100, end }]]), commandChangesFor: (callId) => (callId === 'exec-1' ? record : null) })
      .find((entry) => entry.info.role === 'assistant').parts.find((part) => part.type === 'tool');

    const ended = command('completed', 2100);
    expect(ended.state.metadata).toMatchObject({ exit: 0, recordedFileChanges: { withoutDiff: [], unnamed: 0 } });
    expect(ended.state.metadata.files).toEqual([expect.objectContaining({ filePath: '/work/project/notes.txt', type: 'update', additions: 1, deletions: 1 })]);
    expect(command('inProgress', null).state.metadata).toEqual({ output: '' });
  });

  it('keeps a running turn open when item times are known', () => {
    const records = project([{
      id: 'turn-1', status: 'inProgress', startedAt: 1, completedAt: null,
      items: [
        { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'run' }] },
        { type: 'commandExecution', id: 'exec-1', command: 'ls', status: 'completed' },
      ],
    }], { itemTimes: new Map([['exec-1', { start: 1100, end: 1400 }]]) });

    const assistant = records.find((record) => record.info.role === 'assistant');
    expect(assistant.info.time.completed).toBeUndefined();
    expect(assistant.parts.find((part) => part.type === 'tool').state.time).toEqual({ start: 1100, end: 1400 });
  });
});

describe('Codex plan projection', () => {
  const planTurn = (text) => project([{
    id: 'turn-1',
    status: 'completed',
    startedAt: 1,
    completedAt: 2,
    items: [{ type: 'plan', id: 'plan-1', text }],
  }]);

  it('shows the plan the way Claude Code shows its exit, not as body text', () => {
    const [assistant] = planTurn('# Ship it\n\n- step one').filter((record) => record.info.role === 'assistant');
    expect(assistant.parts.map((part) => part.type)).toEqual(['tool']);
    expect(assistant.parts[0]).toMatchObject({
      tool: 'plan_exit',
      state: { status: 'completed', title: 'Plan', input: { plan: '# Ship it\n\n- step one' } },
    });
  });
});

describe('Codex plan approval projection', () => {
  const approvalId = 'ncx_u_plan_5b0e1c52-2f1f-4c3a-9d8e-0a7b6c5d4e3f';
  const turn = (clientId, status = 'completed') => ({
    id: 'approval-turn', status, startedAt: 10, completedAt: status === 'completed' ? 11 : null,
    items: [
      { type: 'userMessage', id: 'approval-item', clientId, content: [{ type: 'text', text: 'Implement the plan.' }] },
      { type: 'agentMessage', id: 'execution-item', text: 'Implementing.' },
    ],
  });

  it('marks automatic prompts in live and historical turns without a send registry', () => {
    for (const status of ['inProgress', 'completed']) {
      const [user, assistant] = project([turn(approvalId, status)]);
      expect(user.info.id).toBe(approvalId);
      expect(user.parts).toEqual([expect.objectContaining({
        type: 'text', text: 'Implement the plan.', metadata: { openchamberOrigin: 'codex-plan-approval' },
      })]);
      expect(assistant.info.parentID).toBe(approvalId);
      expect(assistant.parts[0].text).toBe('Implementing.');
    }
  });

  it('does not infer approval provenance from matching text or malformed client ids', () => {
    for (const clientId of [CLIENT_MESSAGE_ID, 'ncx_u_plan_not-a-uuid', null]) {
      const [user] = project([turn(clientId)]);
      expect(user.parts[0].text).toBe('Implement the plan.');
      expect(user.parts[0].metadata).toBeUndefined();
    }
  });

  it('keeps approval provenance after registry reload and send-record eviction', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'openchamber-approval-projection-'));
    try {
      const filePath = path.join(root, 'registry.json');
      const registry = createNativeRegistry({ filePath });
      const send = { providerID: 'codex-native', modelID: 'gpt-5.5', agent: 'build', sentAt: 1 };
      await registry.recordSend(SESSION_ID, { ...send, messageId: approvalId });
      for (let index = 0; index < 201; index += 1) {
        await registry.recordSend(SESSION_ID, { ...send, messageId: `later-${index}`, sentAt: index + 2 });
      }
      const reloaded = createNativeRegistry({ filePath });
      const sends = await reloaded.sendRecords(SESSION_ID);
      expect(sends.size).toBe(200);
      expect(sends.has(approvalId)).toBe(false);
      const [user, assistant] = project([turn(approvalId)], { sendRecordFor: id => sends.get(id) ?? null });
      expect(user.info.id).toBe(approvalId);
      expect(user.parts[0].metadata).toEqual({ openchamberOrigin: 'codex-plan-approval' });
      expect(assistant.info.parentID).toBe(approvalId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rebuilds the marker when retained native history is projected for a fork', () => {
    const forkThreadId = '01a0d2a6-b55b-7162-a837-c62053537e11';
    const [user, assistant] = project([turn(approvalId)], { sessionId: `ncx_${forkThreadId}`, threadId: forkThreadId });
    expect(user.info.id).toBe(approvalId);
    expect(user.parts[0].metadata).toEqual({ openchamberOrigin: 'codex-plan-approval' });
    expect(user.parts[0].sessionID).toBe(`ncx_${forkThreadId}`);
    expect(assistant.info.parentID).toBe(approvalId);
  });
});

describe('Codex compaction projection', () => {
  const turnWithCompactions = {
    id: 'turn-with-compactions', status: 'inProgress', startedAt: 10,
    items: [
      { type: 'userMessage', id: 'prompt', clientId: CLIENT_MESSAGE_ID, content: [{ type: 'text', text: 'Continue' }] },
      { type: 'agentMessage', id: 'before', text: 'Before compaction' },
      { type: 'contextCompaction', id: 'compact-one' },
      { type: 'agentMessage', id: 'middle', text: 'After first compaction' },
      { type: 'contextCompaction', id: 'compact-two' },
      { type: 'agentMessage', id: 'after', text: 'After second compaction' },
    ],
  };

  const transcript = (state) => state.messages.map((message) =>
    state.part[message.id].map((part) => part.type === 'compaction' ? 'COMPACT' : part.text).join(''),
  );

  it('keeps every reply on its own side of repeated compactions after history materialization', () => {
    const records = project([turnWithCompactions]);
    expect(new Set(records.map((record) => record.info.id)).size).toBe(records.length);
    const state = materializeSessionSnapshots({ message: {}, part: {} }, SESSION_ID, records);
    expect(transcript(state)).toEqual([
      'Continue', 'Before compaction', 'COMPACT', 'After first compaction', 'COMPACT', 'After second compaction',
    ]);
  });

  it('preserves already-rendered replies when a compaction and its continuation arrive', () => {
    const initial = project([{ ...turnWithCompactions, items: turnWithCompactions.items.slice(0, 2) }]);
    const state = materializeSessionSnapshots({ message: {}, part: {} }, SESSION_ID, initial);
    const records = project([turnWithCompactions]);
    const next = materializeSessionSnapshots(state, SESSION_ID, records);
    expect(next.messages[1]).toBe(state.messages[1]);
    expect(transcript(next)).toEqual([
      'Continue', 'Before compaction', 'COMPACT', 'After first compaction', 'COMPACT', 'After second compaction',
    ]);
    expect(records.slice(0, 2).map((record) => record.info.id)).toEqual(initial.map((record) => record.info.id));
  });

  it('shows a compaction turn as the compaction marker, with no empty reply', () => {
    const records = project([
      { id: 'turn-1', status: 'completed', startedAt: 10, completedAt: 11, items: [
        { type: 'userMessage', id: 'item-1', clientId: CLIENT_MESSAGE_ID, content: [{ type: 'text', text: 'Hi' }] },
        { type: 'agentMessage', id: 'item-2', text: 'Hello' },
      ] },
      { id: 'turn-2', status: 'completed', startedAt: 20, completedAt: 21, items: [{ type: 'contextCompaction', id: 'item-3' }] },
    ]);
    const compaction = records.at(-1);
    expect(records.map((record) => record.info.role)).toEqual(['user', 'assistant', 'compaction']);
    expect(compaction.info).toMatchObject({ status: 'completed', reason: 'manual' });
    expect(compaction.info.id).toBe(`ncx_k_${THREAD_ID.replaceAll('-', '')}_item-3`);
    // A turn of its own is the /compact the user asked for.
    expect(compaction.parts).toEqual([expect.objectContaining({ type: 'compaction', messageID: compaction.info.id, auto: false })]);
  });

  it('marks a compaction inside a prompted turn as Codex freeing the context', () => {
    const records = project([
      { id: 'turn-1', status: 'completed', startedAt: 10, completedAt: 11, items: [
        { type: 'userMessage', id: 'item-1', clientId: CLIENT_MESSAGE_ID, content: [{ type: 'text', text: 'Refactor it' }] },
        { type: 'contextCompaction', id: 'item-2' },
        { type: 'agentMessage', id: 'item-3', text: 'Done' },
      ] },
    ]);
    const compaction = records.find((record) => record.parts.some((part) => part.type === 'compaction'));
    expect(compaction.parts).toEqual([expect.objectContaining({ type: 'compaction', auto: true })]);
  });

  it('marks Codex imageView items with nativeImageView metadata while preserving the read tool name', () => {
    const records = project([
      { id: 'turn-img', status: 'completed', startedAt: 10, completedAt: 11, items: [
        { type: 'userMessage', id: 'item-1', clientId: CLIENT_MESSAGE_ID, content: [{ type: 'text', text: 'Check screenshot' }] },
        { type: 'imageView', id: 'item-img', path: '/tmp/shots/mobile.png' },
        { type: 'agentMessage', id: 'item-2', text: 'Looks good.' },
      ] },
    ]);
    const imagePart = records[1].parts.find((part) => part.type === 'tool');
    expect(imagePart).toMatchObject({
      tool: 'read',
      state: {
        status: 'completed',
        input: { filePath: '/tmp/shots/mobile.png' },
        metadata: { nativeImageView: true },
      },
    });
  });
});

describe('Codex feature instructions', () => {
  it("leaves a feature's instructions out of the user message", () => {
    const [user] = project([{ id: 'turn', items: [{
      type: 'userMessage',
      id: 'item-1',
      clientId: CLIENT_MESSAGE_ID,
      content: [
        { type: 'text', text: 'what is this file?' },
        { type: 'text', text: '<openchamber-instructions>\nAnswer the side question only.\n</openchamber-instructions>' },
      ],
    }] }]);
    expect(user.parts).toMatchObject([{ type: 'text', text: 'what is this file?' }]);
  });
});
