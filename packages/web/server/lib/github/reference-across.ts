import { requireGitHubRepoNetwork } from './mappers.js';
import { mapReferencesAcross, readReferencesAcrossRequest, searchGitHubReferencesAcross } from './reference-search.js';
import { resolveGitHubReferenceRepository } from './repository-references.js';
import type { AcrossContext, GitHubEnvelope } from './contracts.js';
import type { ProviderSession } from '../source-control/provider-contract.js';
import type { AccountGroup, FolderStatus, GitHubResourceOptions, SearchFolder } from './resource-context.js';
import { errorCodeStartsWith, errorField, errorStatus, responseError } from './resource-context.js';

export function createGitHubReferencesAcross({
  load, accountOf, resolveRepo, resolveNetwork, invalidateAccount,
}: Pick<GitHubResourceOptions, 'load' | 'accountOf' | 'resolveRepo' | 'resolveNetwork' | 'invalidateAccount'>) {
  return async ({ body, validateReadContext, resolveSession }: {
    body: Parameters<typeof readReferencesAcrossRequest>[0];
    validateReadContext: (context: AcrossContext) => Promise<AcrossContext | null>;
    resolveSession: (context: AcrossContext) => Promise<ProviderSession>;
  }) => {
    const { rateLimit, summaries } = await load();
    const input = readReferencesAcrossRequest(body);
    if (!input) throw responseError(400, { error: 'Invalid references request; at most 100 unique contexts are allowed' });
    const text = input.query?.trim() ?? '';
    if (input.scope === 'repository' && /(?:^|[\s(])-?(?:repo|org|user):/i.test(text)) {
      throw responseError(400, { error: 'Repository search is limited to the selected projects; remove repo:, org:, or user: qualifiers' });
    }
    if (input.contexts.some(({ instance }) => rateLimit.isGitHubRateLimited(instance))) throw responseError(503, { error: 'GitHub rate limited' });
    const isRateLimit = (error: GitHubEnvelope['data']) => summaries.isGraphqlRateLimitError(error) || rateLimit.isGitHubRateLimitError(error);
    const folderFailure = async (error: GitHubEnvelope['data'], host: string | undefined): Promise<FolderStatus> => {
      if (isRateLimit(error)) {
        rateLimit.noteGitHubRateLimit(error, host || 'github.com');
        throw error;
      }
      if (errorStatus(error) === 401 && !errorField(error, 'sourceControlAccountUnavailable')) {
        if (errorField(errorField(error, 'sourceControlIdentity'), 'accountId')) {
          await invalidateAccount(errorField(error, 'sourceControlIdentity'), Boolean(errorField(error, 'sourceControlPersistedAccount')));
        }
        return 'disconnected';
      }
      if (errorField(error, 'sourceControlAccountUnavailable')) return 'disconnected';
      const code = errorField(error, 'code');
      if (errorCodeStartsWith(code, 'SOURCE_CONTROL_BINDING_') || errorCodeStartsWith(code, 'SOURCE_CONTROL_LOCK_')
        || code === 'INVALID_SOURCE_CONTROL_READ_CONTEXT' || code === 'INVALID_SOURCE_CONTROL_BINDING') {
        return 'invalid-context';
      }
      console.error('Failed to search GitHub references across repositories:', { status: errorField(error, 'status'), code: errorField(error, 'code'), name: errorField(error, 'name') });
      return 'error';
    };
    try {
      const folders = await mapReferencesAcross(input.contexts, async (context): Promise<SearchFolder> => {
        const { directory } = context;
        try {
          const trusted = await validateReadContext(context);
          if (!trusted) return { directory, status: 'invalid-context' };
          const { octokit } = accountOf(await resolveSession(trusted));
          const { repo } = await resolveRepo(directory, trusted.primaryRemote);
          if (!repo) return { directory, status: 'no-repo' };
          const primary = { owner: repo.owner, repo: repo.repo, source: 'origin' as const };
          const repos = input.scope === 'repository'
            ? [{ ...await resolveGitHubReferenceRepository(octokit, primary), alias: primary }]
            : requireGitHubRepoNetwork(await resolveNetwork(octokit, directory, trusted.primaryRemote, { strictErrors: true }), repo) ?? [primary];
          return { directory, status: 'included', repo, repos, octokit, trusted };
        } catch (error) {
          return { directory, status: await folderFailure(error, context.instance) };
        }
      });
      const accounts = new Map<string, AccountGroup>();
      for (const folder of folders) {
        if (folder.status !== 'included') continue;
        const { accountId, instance } = folder.trusted;
        const groupKey = JSON.stringify([instance ?? '', accountId]);
        if (!accounts.has(groupKey)) accounts.set(groupKey, { accountId, host: instance, octokit: folder.octokit, folders: [], authority: [], repositories: new Map() });
        const group = accounts.get(groupKey);
        if (!group) throw new Error('Missing reference account group');
        group.folders.push(folder);
        group.authority.push(folder.trusted);
        for (const repo of folder.repos) {
          const key = `${repo.owner.toLowerCase()}/${repo.repo.toLowerCase()}`;
          if (!group.repositories.has(key)) group.repositories.set(key, { ...repo, directory: folder.directory });
        }
      }
      const page = await searchGitHubReferencesAcross({
        groups: [...accounts.values()].map((group) => ({ ...group, repos: [...group.repositories.values()] })),
        kind: input.kind,
        state: input.state ?? 'open',
        people: input.people ?? 'any',
        labels: input.labels ?? [],
        scope: input.scope ?? 'network',
        text,
        cursor: input.cursor || null,
        onGroupError: async (group, error) => {
          const status = await folderFailure(error, group.host ?? group.authority[0]?.instance);
          for (const folder of group.folders) folder.status = status;
        },
      });
      const repositories = new Map(folders.map((folder) => [folder.directory, folder.status === 'included'
        ? { directory: folder.directory, status: 'included', repo: folder.repo }
        : { directory: folder.directory, status: folder.status }]));
      const result = { ...page, repositories: input.directories.map((directory) => repositories.get(directory)) };
      return input.scope ? { ...result, scope: input.scope } : result;
    } catch (error) {
      if (errorField(error, 'code') === 'INVALID_REFERENCES_CURSOR') throw responseError(400, { error: errorField(error, 'message') });
      if (isRateLimit(error)) throw responseError(503, { error: 'GitHub rate limited' });
      console.error('Failed to search GitHub references across repositories:', { status: errorField(error, 'status'), code: errorField(error, 'code'), name: errorField(error, 'name') });
      throw responseError(500, { error: 'Failed to search GitHub issues and pull requests' });
    }
  };
}
