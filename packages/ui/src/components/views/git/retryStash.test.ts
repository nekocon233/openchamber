import { describe, expect, test } from 'bun:test';

import { createRetryStash } from './retryStash';

type Stash = { hash: string; message: string };

const gitWithStashes = (initial: Stash[], onPush: (message: string, stashes: Stash[]) => boolean) => {
  const stashes = [...initial];
  return {
    stashes,
    applyGitStash: async () => { throw new Error('unexpected apply'); },
    dropGitStash: async () => { throw new Error('unexpected drop'); },
    listGitStashes: async () => ({ stashes: stashes.map((entry, index) => ({ ...entry, ref: `stash@{${index}}`, relativeTime: 'now' })) }),
    stashGitChanges: async (_directory: string, options?: { message?: string }) => {
      const created = onPush(options?.message ?? '', stashes);
      return { success: true, created, message: '', output: '' };
    },
  };
};

describe('stash and retry', () => {
  test('identifies the stash it pushed even when another stash lands on top of it', async () => {
    const git = gitWithStashes([{ hash: 'old', message: 'On main: earlier work' }], (message, stashes) => {
      stashes.unshift({ hash: 'ours', message: `On main: ${message}` });
      stashes.unshift({ hash: 'theirs', message: 'On main: stashed by another window' });
      return true;
    });

    const stash = await createRetryStash(git, '/repo', 'merge', 'feature', async (step) => step).push(true);

    expect(stash).toEqual({ pending: true, hash: 'ours' });
  });

  test('names no stash to restore when nothing was stashed', async () => {
    const git = gitWithStashes([{ hash: 'old', message: 'On main: earlier work' }], () => false);

    const stash = await createRetryStash(git, '/repo', 'rebase', 'feature', async (step) => step).push(true);

    expect(stash).toEqual({ pending: false, hash: undefined });
  });

  test('a push whose reply was lost still reports that it may have stashed', async () => {
    const git = gitWithStashes([], (message, stashes) => {
      stashes.unshift({ hash: 'ours', message: `On main: ${message}` });
      throw new Error('connection reset');
    });
    const retry = createRetryStash(git, '/repo', 'merge', 'feature', async (step) => step);

    await expect(retry.push(true)).rejects.toThrow('connection reset');
    expect(await retry.mayHaveStashed()).toBe(true);
  });
});
