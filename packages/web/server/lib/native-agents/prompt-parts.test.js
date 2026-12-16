import { describe, expect, it } from 'vitest';

import {
  antigravityDisplayPromptParts,
  antigravityPromptText,
  claudePromptBlocks,
  codexPromptInput,
  decodeDataUrl,
  inlinePromptFileText,
} from './prompt-parts.js';

describe('native prompt data URL parsing', () => {
  it('accepts RFC 2397 MIME parameters on base64 and percent-encoded attachments', () => {
    const note = 'File saved on disk: [image-1.png](/tmp/opencode/openchamber/abc/image-1.png)\n';
    const noteBase64 = Buffer.from(note).toString('base64');
    const pathNotePart = {
      type: 'file',
      filename: '/tmp/opencode/openchamber/abc/image-1.png',
      mime: 'text/plain',
      url: `data:text/plain;x-openchamber=path-note;base64,${noteBase64}`,
    };
    const charsetPart = {
      type: 'file',
      filename: 'greeting.txt',
      mime: 'text/plain',
      url: 'DATA:TEXT/PLAIN;charset="utf-8";filename="a;b\\"c.txt";x-openchamber=path-note,Hello%20world',
    };

    const agyText = antigravityPromptText([pathNotePart, charsetPart]);
    expect(antigravityDisplayPromptParts(agyText)).toEqual([
      { type: 'file', filename: pathNotePart.filename, mime: 'text/plain', url: `data:text/plain;base64,${noteBase64}` },
      { type: 'file', filename: 'greeting.txt', mime: 'text/plain', url: `data:text/plain;base64,${Buffer.from('Hello world').toString('base64')}` },
    ]);
    expect(inlinePromptFileText(pathNotePart)).toBe(note);
    expect(inlinePromptFileText(charsetPart)).toBe('Hello world');

    const imagePart = {
      type: 'file',
      filename: 'shot.png',
      mime: 'image/png',
      url: 'data:IMAGE/PNG;x-openchamber=copy;BASE64,AAAA',
    };
    expect(claudePromptBlocks([imagePart])).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ]);
    expect(codexPromptInput([imagePart])).toEqual([
      { type: 'image', url: 'data:image/png;base64,AAAA' },
    ]);
  });

  it.each([
    'data:,hello',
    'data:not-a-mime;base64,AAAA',
    'data:text/plain;base64;x-openchamber=path-note,AAAA',
    'data:text/plain;not-a-param,hello',
    'data:text/plain;charset=,hello',
    'data:text/plain;;base64,AAAA',
    'data:text/plain;filename="a,b.txt";base64,SGVsbG8=',
    'data:image/png;filename="shot,1.png";base64,AAAA',
    'data:text/plain;foo="bar,hello',
    'data:text/plain;foo=bar"baz",hello',
    'data:text/plain;charset=utf-8,%E0%A4%A',
    'data:text/plain;base64',
  ])('rejects malformed data URL %s as an invalid request', (url) => {
    expect(decodeDataUrl(url)).toBeNull();
    const part = { type: 'file', filename: 'bad.txt', mime: 'text/plain', url };
    expect(() => antigravityPromptText([part])).toThrowError(/Antigravity cannot take bad\.txt/);
    expect(() => claudePromptBlocks([part])).toThrowError(/Claude Code cannot take bad\.txt/);
    expect(() => codexPromptInput([part])).toThrowError(/Codex cannot take bad\.txt/);
    expect(inlinePromptFileText(part)).toBeNull();
  });
});
