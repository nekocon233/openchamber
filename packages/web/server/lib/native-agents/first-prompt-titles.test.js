import { describe, expect, it } from 'vitest';

import { createFirstPromptTitles } from './first-prompt-titles.js';

const CLAUDE_UUID = '054f3b41-db1b-4216-9957-d04383a7dbbd';
const CLAUDE = 'ncl_' + CLAUDE_UUID;
const CODEX = 'ncx_01a0d2a6-b55b-7162-a837-c62053537e00';
const DIRECTORY = '/work/project';
const parts = [{ type: 'text', text: '/plan Fix the login timeout\nwith retries' }];
const claudeEntry = { backend: 'claude', nativeId: CLAUDE_UUID, origin: 'openchamber', directory: DIRECTORY, createdAt: 1 };
const codexEntry = { backend: 'codex', nativeId: '01a0d2a6-b55b-7162-a837-c62053537e00', origin: 'openchamber', directory: DIRECTORY, createdAt: 1 };

const fixture = ({ entry = claudeEntry, infos = [], sleep = async () => {} } = {}) => {
  const published = [];
  const reads = [];
  const requests = [];
  const titles = createFirstPromptTitles({
    registry: { getSession: async () => entry },
    loadSdk: async () => ({
      getSessionInfo: async (sessionUuid, options) => {
        reads.push([sessionUuid, options.dir]);
        return infos.shift();
      },
    }),
    publishSession: async (sessionId, directory) => {
      published.push([sessionId, directory]);
      return null;
    },
    codexTitles: { generateFromRequest: async (input) => { requests.push(input); return true; } },
    sleep,
  });
  return { titles, published, reads, requests };
};

describe('titles after the first prompt', () => {
  it('publishes a new Claude session as soon as the CLI has written its AI title', async () => {
    const { titles, published, reads } = fixture({
      infos: [undefined, { summary: 'Fix the login timeout', firstPrompt: 'Fix the login timeout' }, { summary: 'Login timeout fix', customTitle: 'Login timeout fix' }],
    });
    await titles.afterPrompt(CLAUDE, DIRECTORY, parts);
    expect(reads).toEqual([[CLAUDE_UUID, DIRECTORY], [CLAUDE_UUID, DIRECTORY], [CLAUDE_UUID, DIRECTORY]]);
    expect(published).toEqual([[CLAUDE, DIRECTORY]]);
  });

  it('stops looking for a Claude title after two minutes without publishing', async () => {
    const { titles, published, reads } = fixture();
    await titles.afterPrompt(CLAUDE, DIRECTORY, parts);
    expect(reads).toHaveLength(60);
    expect(published).toEqual([]);
  });

  it('leaves a session alone after its first turn, when the user named it, or when it is unknown', async () => {
    for (const entry of [{ ...claudeEntry, confirmedAt: 2 }, { ...claudeEntry, title: 'Mine' }, { ...codexEntry, confirmedAt: 2 }, null]) {
      const { titles, published, reads, requests } = fixture({ entry, infos: [{ customTitle: 'Login timeout fix' }] });
      await titles.afterPrompt(CLAUDE, DIRECTORY, parts);
      await titles.afterPrompt(CODEX, DIRECTORY, parts);
      expect([reads, published, requests]).toEqual([[], [], []]);
    }
  });

  it('asks Codex for a title from the first request without the /plan prefix', async () => {
    const { titles, requests } = fixture({ entry: codexEntry });
    await titles.afterPrompt(CODEX, DIRECTORY, parts);
    expect(requests).toEqual([{ sessionId: CODEX, directory: DIRECTORY, request: 'Fix the login timeout\nwith retries', initialSession: codexEntry }]);
  });

  it('stops waiting for a Claude title when the runtime shuts down', async () => {
    let started;
    let wake;
    const asleep = new Promise((resolve) => { started = resolve; });
    const { titles, published, reads } = fixture({
      infos: [{ customTitle: 'Login timeout fix' }],
      sleep: () => {
        started();
        return new Promise((resolve) => { wake = resolve; });
      },
    });
    const done = titles.afterPrompt(CLAUDE, DIRECTORY, parts);
    await asleep;
    titles.stop();
    wake();
    await done;
    expect([reads, published]).toEqual([[], []]);
  });
});
