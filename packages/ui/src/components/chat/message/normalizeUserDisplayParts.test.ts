import { describe, expect, test } from 'bun:test';
import type { Part, TextPart } from '@/lib/opencode/model';
import { CONTEXT_METADATA_KEY, type ContextPartPayload } from '@/lib/messages/contextParts';
import { unknownProviderDescriptor } from '@/lib/source-control/providers/descriptor';
import { gitlabLikeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';
import { linkedItemOfDisplayPart, normalizeUserDisplayParts } from './normalizeUserDisplayParts';
import { savedFileNoteText } from '@/sync/attachment-files';

// SAFETY: a synthetic context part as the composer builds it; normalization
// reads only its identity, type, text and metadata.
const contextPart = (payload: ContextPartPayload): Part => ({
  id: 'prt_1',
  sessionID: 'ses_1',
  messageID: 'msg_1',
  type: 'text',
  text: 'context',
  synthetic: true,
  metadata: { [CONTEXT_METADATA_KEY]: payload },
} as Part);

const filenameOf = (parts: Part[]): string | undefined => {
  const [part] = parts;
  return part?.type === 'file' ? part.filename : undefined;
};

const generic = (id: string | null | undefined) => unknownProviderDescriptor(id ?? '');
const echoedText = (id: string, text: string): TextPart => ({
  id, sessionID: 'ses_fixture', messageID: 'msg_fixture', type: 'text', text,
});

describe('normalizeUserDisplayParts', () => {
  test('sent video tiles use the original byte count for inline media and saved path notes', () => {
    const file = { id: 'prt_1', sessionID: 'ses_1', messageID: 'msg_1', type: 'file' as const, filename: 'clip.mp4' };
    const note = savedFileNoteText(file.filename, '/tmp/clip.mp4', 'Saved.', { sizeBytes: 35_119_281 });
    const path = { ...file, mime: 'text/plain', url: `data:text/plain;base64,${btoa(note)}` };
    const inline = { ...file, mime: 'video/mp4', url: `data:video/mp4;base64,${btoa('video')}` };
    const disk = { ...file, mime: 'text/plain', url: 'file:///tmp/clip.mp4' };
    expect(normalizeUserDisplayParts([path], generic)).toEqual([{ ...path, size: 35_119_281 }]);
    expect(normalizeUserDisplayParts([inline], generic)).toEqual([{ ...inline, size: 5 }]);
    expect(normalizeUserDisplayParts([disk, path], generic)).toEqual([{ ...disk, size: 35_119_281 }]);
  });

  test('disk videos with the same filename get their own byte counts', () => {
    const disk = { id: 'a', sessionID: 's', messageID: 'm', type: 'file' as const, filename: 'clip.mp4', mime: 'text/plain', url: 'file:///a/clip.mp4' };
    const other = { ...disk, id: 'b', url: 'file:///b/clip.mp4' };
    const note = (id: string, sizeBytes: number) => ({
      ...disk, id: `${id}-copy`, url: `data:text/plain;base64,${btoa(savedFileNoteText(disk.filename, `/${id}/clip.mp4`, 'Saved.', { sizeBytes }))}`,
    });
    expect(normalizeUserDisplayParts([disk, other, note('b', 200000), note('a', 100000)], generic)).toEqual([
      { ...disk, size: 100000 }, { ...other, size: 200000 },
    ]);
  });

  test('labels a change-request chip by the provider the lookup holds', () => {
    const gitlab = gitlabLikeDescriptor();
    const parts = [contextPart({ kind: 'change-request', provider: gitlab.id, number: 12, title: 'Fix login', url: 'https://gitlab.com/g/r/-/merge_requests/12' })];
    // The generic wording stands until the provider list arrives; the chip is
    // drawn again with the lookup that holds it.
    expect(filenameOf(normalizeUserDisplayParts(parts, generic))).toBe('PR #12: Fix login');
    expect(filenameOf(normalizeUserDisplayParts(parts, (id) => (id === gitlab.id ? gitlab : unknownProviderDescriptor(id ?? ''))))).toBe('!12: Fix login');
  });

  test('renders a separate PR snapshot echoed without metadata as a compact reference for its matching link', () => {
    const url = 'https://github.com/acme/app/pull/12';
    const prompt = echoedText('prompt', `Review ${url}/files#diff-fixture`);
    const text = 'Source control change request context (JSON)\n' + JSON.stringify({
      identity: { provider: 'github', instance: 'github.com' },
      changeRequest: { provider: 'github', number: 12, title: 'Fix login', url, body: 'PR details' },
      issueComments: [], reviewComments: [], files: [], fetchedAt: 1,
    }, null, 2);
    const snapshot = echoedText('context', text);

    const [body, reference] = normalizeUserDisplayParts([prompt, snapshot], generic);
    expect(body).toBe(prompt);
    expect(reference).toMatchObject({
      id: 'context', type: 'file', mime: 'application/vnd.github.pull-request-link', filename: 'PR #12: Fix login', url,
    });
    expect(snapshot.text).toBe(text);
    expect(normalizeUserDisplayParts([snapshot], generic)).toEqual([snapshot]);
    const pastedExample = echoedText('literal', `${url}\n\n${text}`);
    expect(normalizeUserDisplayParts([pastedExample], generic)).toEqual([pastedExample]);
    const anotherPr = echoedText('different', 'https://github.com/acme/other/pull/12');
    expect(normalizeUserDisplayParts([anotherPr, snapshot], generic)).toEqual([anotherPr, snapshot]);
  });

  test('recovers an echoed issue reference while preserving literal or unrelated text', () => {
    const url = 'https://github.com/acme/app/issues/391';
    const prompt = echoedText('prompt', `Check ${url}#issuecomment-123`);
    const project = { provider: 'github', instance: 'github.com', id: 'acme/app' };
    const issue = { ...project, project, number: 391, title: 'Fix login', url, state: 'open', body: 'Issue details' };
    const header = 'Source control issue context (JSON)\n';
    const snapshot = echoedText('context', header + JSON.stringify({ project, issue, comments: [{ body: 'A comment' }] }));

    const parts = normalizeUserDisplayParts([prompt, snapshot], generic);
    expect(parts[0]).toBe(prompt);
    expect(parts[1]).toMatchObject({ id: 'context', type: 'file', filename: 'Issue #391: Fix login', url });
    expect(linkedItemOfDisplayPart(parts[1])).toEqual({ kind: 'repository-issue', provider: 'github', number: 391, title: 'Fix login', url });
    expect(snapshot.text).toContain('A comment');

    const literal = echoedText('literal', `${url}\n\n${snapshot.text}`);
    expect(normalizeUserDisplayParts([literal], generic)).toEqual([literal]);
    const anotherIssue = echoedText('different', 'https://github.com/acme/other/issues/391');
    expect(normalizeUserDisplayParts([anotherIssue, snapshot], generic)).toEqual([anotherIssue, snapshot]);
    const inconsistent = echoedText('inconsistent', header + JSON.stringify({ project, issue: { ...issue, project: { ...project, id: 'acme/other' } }, comments: [] }));
    expect(normalizeUserDisplayParts([prompt, inconsistent], generic)).toEqual([prompt, inconsistent]);
  });

  test('recovers the issue format sent before provider-neutral attachments', () => {
    const url = 'https://github.com/acme/app/issues/6';
    const prompt = echoedText('prompt', url);
    const context = echoedText('context', 'GitHub issue context (JSON)\n' + JSON.stringify({
      repo: { owner: 'acme', repo: 'app', url: 'https://github.com/acme/app' },
      issue: { number: 6, title: 'Old issue', url, state: 'closed' },
      comments: [],
    }));
    const [, reference] = normalizeUserDisplayParts([prompt, context], generic);
    expect(reference).toMatchObject({ type: 'file', filename: 'Issue #6: Old issue', url });
  });

  test('a note to a saved copy is hidden when the message carries that file, and kept when it stands alone', () => {
    const file = (id: string, mime: string, filename: string, url: string): Part => ({ id, sessionID: 'ses_1', messageID: 'msg_1', type: 'file', mime, filename, url });
    const note = (detail: string) => `data:text/plain;base64,${btoa(savedFileNoteText('beeps.wav', '/tmp/opencode/openchamber/a/beeps.wav', detail))}`;
    const audio = file('prt_audio', 'audio/wav', 'beeps.wav', `data:audio/wav;base64,${btoa('RIFF')}`);
    const copy = file('prt_copy', 'text/plain', 'beeps.wav', note('The same file is attached to this message.'));
    const pathOnly = file('prt_path', 'text/plain', 'beeps.wav', note('The model cannot read this attachment directly.'));
    const otherText = file('prt_text', 'text/plain', 'beeps.wav', `data:text/plain;base64,${btoa('plain text')}`);

    expect(normalizeUserDisplayParts([audio, copy], generic)).toEqual([audio]);
    expect(normalizeUserDisplayParts([pathOnly], generic)).toEqual([pathOnly]);
    expect(normalizeUserDisplayParts([audio, otherText], generic)).toEqual([audio, otherText]);
    expect(normalizeUserDisplayParts([otherText, copy], generic)).toEqual([otherText]);
  });

  test('a note is hidden next to a file mentioned by path, which the composer sends as text/plain until OpenCode reads it', () => {
    const mentioned: Part = { id: 'prt_mention', sessionID: 'ses_1', messageID: 'msg_1', type: 'file', mime: 'text/plain', filename: '/tmp/clips/beeps.wav', url: 'file:///tmp/clips/beeps.wav' };
    const copy: Part = { id: 'prt_copy', sessionID: 'ses_1', messageID: 'msg_1', type: 'file', mime: 'text/plain', filename: '/tmp/clips/beeps.wav', url: `data:text/plain;x-openchamber=path-note;base64,${btoa(savedFileNoteText('beeps.wav', '/tmp/clips/beeps.wav', 'The same file is attached to this message.'))}` };

    expect(normalizeUserDisplayParts([mentioned, copy], generic)).toEqual([mentioned]);
  });

  test('an unnamed native image takes its filename from a following saved-copy note and hides the note', () => {
    const file = (id: string, mime: string, filename: string, url: string): Part => ({ id, sessionID: 'ses_1', messageID: 'msg_1', type: 'file', mime, filename, url });
    const note = (name: string, path: string, detail: string) => `data:text/plain;base64,${btoa(savedFileNoteText(name, path, detail))}`;
    const codexImage = file('prt_img0', 'image/*', 'image', 'data:image/png;base64,AAAA');
    const codexCopy = file('prt_copy0', 'text/plain', '/tmp/opencode/openchamber/abc/image-1.png', note('image-1.png', '/tmp/opencode/openchamber/abc/image-1.png', 'The same file is attached to this message.'));
    const claudeImage = file('prt_img1', 'image/jpeg', 'image-1', 'data:image/jpeg;base64,BBBB');
    const claudeCopy = file('prt_copy1', 'text/plain', '/tmp/opencode/openchamber/def/shot (2).jpg', note('shot (2).jpg', '/tmp/opencode/openchamber/def/shot (2).jpg', 'The same file is attached to this message.'));
    const standalonePath = file('prt_path', 'text/plain', '/tmp/opencode/openchamber/ghi/clip.mp3', note('clip.mp3', '/tmp/opencode/openchamber/ghi/clip.mp3', 'The model cannot read this attachment directly.'));
    const plainText = file('prt_text', 'text/plain', 'notes.txt', `data:text/plain;base64,${btoa('regular file contents')}`);

    expect(normalizeUserDisplayParts([codexImage, codexCopy, claudeImage, claudeCopy], generic)).toEqual([
      { ...codexImage, filename: 'image-1.png' },
      { ...claudeImage, filename: 'shot (2).jpg' },
    ]);
    expect(normalizeUserDisplayParts([codexImage, standalonePath], generic)).toEqual([codexImage, standalonePath]);
    expect(normalizeUserDisplayParts([codexImage, plainText], generic)).toEqual([codexImage, plainText]);
  });
});
