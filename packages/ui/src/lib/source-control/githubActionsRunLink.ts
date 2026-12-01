export type GitHubActionsRunLink = {
  url: string;
  instance: string;
  repositoryUrl: string;
};

export function parseGitHubActionsRunLink(value: string): { runId: string; link: GitHubActionsRunLink } | null {
  const url = value.trim();
  if (!/^https?:\/\/github\.com(?:\/|:)/i.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'github.com' || parsed.port || parsed.username || parsed.password) return null;

  const match = /^\/([\w.-]+)\/([\w.-]+)\/actions\/runs\/([1-9]\d*)\/?$/i.exec(parsed.pathname);
  if (!match || !Number.isSafeInteger(Number(match[3]))) return null;
  return {
    runId: match[3],
    link: {
      url,
      instance: parsed.hostname,
      repositoryUrl: `https://${parsed.hostname}/${match[1].toLowerCase()}/${match[2].toLowerCase()}`,
    },
  };
}
