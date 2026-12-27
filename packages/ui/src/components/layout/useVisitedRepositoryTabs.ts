import React from 'react';

export function useVisitedRepositoryTabs<Tab extends { key: string }>(
  tabs: readonly Tab[], runtimeKey: string, pullKey: string | null, issueKey: string | null, ciKey: string | null,
) {
  const isActive = (key: string) => key === pullKey || key === issueKey || key === ciKey;
  const [visited, setVisited] = React.useState(() => ({ runtimeKey, keys: new Set<string>() }));
  React.useEffect(() => {
    setVisited(previous => {
      const keys = new Set(tabs.filter(({ key }) => key === pullKey || key === issueKey || key === ciKey
        || (previous.runtimeKey === runtimeKey && previous.keys.has(key))).map(tab => tab.key));
      if (previous.runtimeKey === runtimeKey && previous.keys.size === keys.size && [...keys].every(key => previous.keys.has(key))) return previous;
      return { runtimeKey, keys };
    });
  }, [ciKey, issueKey, pullKey, runtimeKey, tabs]);
  return tabs.filter(({ key }) => isActive(key) || (visited.runtimeKey === runtimeKey && visited.keys.has(key)));
}
