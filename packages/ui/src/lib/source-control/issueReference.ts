import type { SourceControlIdentity } from './types';

type IssueReference = {
  number: number;
  identity?: SourceControlIdentity;
  project?: { owner: string; name: string };
};

export const parseIssueReference = (value: string): IssueReference | null => {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const referenceMatch = trimmed.match(/^#?(\d+)$/u);
  if (referenceMatch) {
    const number = Number(referenceMatch[1]);
    return Number.isFinite(number) && number > 0 ? { number } : null;
  }

  try {
    const url = new URL(trimmed);
    const segments = url.pathname.split('/').filter(Boolean);
    if (url.hostname.toLowerCase() === 'github.com') {
      const [owner, name, kind, id] = segments;
      const number = Number(id);
      return owner && name && kind?.toLowerCase() === 'issues' && id && /^\d+$/.test(id) && Number.isSafeInteger(number) && number > 0
        ? { number, identity: { provider: 'github', instance: 'github.com' }, project: { owner, name } }
        : null;
    }
    const separatorIndex = segments.findIndex((segment, index) => (
      segment === '-' && segments[index + 1] === 'issues'
    ));
    const issuesIndex = separatorIndex >= 0
      ? separatorIndex + 1
      : segments.findIndex((segment) => segment === 'issues');
    if (issuesIndex < 2 || issuesIndex + 1 >= segments.length) return null;

    const number = Number(segments[issuesIndex + 1]);
    if (!Number.isFinite(number) || number <= 0) return null;

    const projectNameIndex = separatorIndex >= 0 ? separatorIndex - 1 : issuesIndex - 1;
    const owner = segments.slice(0, projectNameIndex).join('/');
    const name = segments[projectNameIndex];
    if (!owner || !name) return null;

    return {
      number,
      identity: { provider: 'gitlab', instance: url.origin },
      project: { owner, name },
    };
  } catch {
    return null;
  }
};
