import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { DEFAULT_REPOSITORY_FILTER } from '@/components/references/referencePickerItems';
import { useRepositoryReadContext, useRepositoryReferenceDetail, useRepositoryReferenceList, useRepositorySourceStatus } from '@/components/references/referenceSources';
import { isSameRepositoryItemLink } from '@/components/sourceBoard/boardLinkTarget';
import { SourceBoardPullLinks } from '@/components/sourceBoard/SourceBoardActions';
import type { PullLinkProps } from '@/components/sourceBoard/useOpenSourceBoardPull';
import { useLinkRepository, type LinkRepository } from '@/components/sourceBoard/boardRepository';
import { SourceBoardLinkFeedback, type BoardLinkFeedbackState } from '@/components/sourceBoard/SourceBoardLinkFeedback';
import { useBoardRevalidation } from '@/components/sourceBoard/useBoardRevalidation';
import { Button } from '@/components/ui/button';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useOpenLinkedPullReview } from '@/hooks/useOpenLinkedPullReview';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitHubPullReference, SourceControlReadContext } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { sourceControlReadContextParts } from '@/lib/source-control/identity';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { parseChangeRequestReference } from '@/lib/source-control/changeRequestReference';
import { openExternalUrl } from '@/lib/url';
import { useProjectsStore } from '@/stores/useProjectsStore';
import type { PullRequestOpenRequest } from '@/stores/usePullRequestSelectionStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { PullRequestDetail } from './PullRequestDetail';

/** The originating repository supplies authority even when another workspace hosts the pane. */
export const LinkedPullRequestView: React.FC<{
  request: PullRequestOpenRequest;
  workspaceDirectory: string;
  visible: boolean;
  onBack: () => void;
}> = ({ request, workspaceDirectory, visible, onBack }) => {
  const { sourceControl } = useRuntimeAPIs();
  const discovery = useLinkRepository(request.sourceDirectory, request.url, { enabled: !request.scope, searchProjects: true });
  const { directory } = discovery;
  const ready = discovery.status === 'ready';
  const binding = useRepositoryBinding(directory, sourceControl, ready);
  // Keep authority subscribed outside Activity, as the ordinary PR pane does.
  const context = useRepositoryReadContext(ready ? directory : null);
  const scopeKey = JSON.stringify([request.runtimeKey, directory,
    context && context !== 'missing' ? sourceControlReadContextParts(context) : context]);
  return (
    <React.Activity mode={visible ? 'visible' : 'hidden'}>
      <LinkedPullRequestBody key={scopeKey} request={request} workspaceDirectory={workspaceDirectory} discovery={discovery} context={context} retryBinding={binding.retry}
        onBack={onBack} />
    </React.Activity>
  );
};

const LinkedPullRequestBody: React.FC<{
  request: PullRequestOpenRequest;
  workspaceDirectory: string;
  discovery: LinkRepository;
  context: SourceControlReadContext | 'missing' | null;
  retryBinding: ReturnType<typeof useRepositoryBinding>['retry'];
  onBack: () => void;
}> = ({ request, workspaceDirectory, discovery, context, retryBinding, onBack }) => {
  const { t } = useI18n();
  const [now] = React.useState(() => Date.now());
  const { directory } = discovery;
  const sourceStatus = useRepositorySourceStatus(discovery.status === 'ready' ? directory : null);
  const target = parseChangeRequestReference(request.url);
  const sameHost = context !== null && context !== 'missing' && context.provider === 'github' && target?.identity?.instance === context.instance;
  const lookupUrl = !request.scope && target?.project
    ? `https://github.com/${target.project.owner.toLowerCase()}/${target.project.name.toLowerCase()}/pull/${target.number}` : request.url;
  const lookup = useRepositoryReferenceList({
    enabled: discovery.status === 'ready' && sameHost,
    directory,
    kind: 'pull',
    scope: request.scope,
    filter: DEFAULT_REPOSITORY_FILTER,
    query: lookupUrl,
  });
  const reference = lookup.items.find((item): item is GitHubPullReference =>
    item.kind === 'pull' && isSameRepositoryItemLink(item.url, request.url)) ?? null;
  const { detail, refresh } = useRepositoryReferenceDetail(directory, reference, true);
  useBoardRevalidation(true);

  const state: BoardLinkFeedbackState = discovery.status === 'failed' ? 'error'
    : discovery.status === 'pending' || context === null ? 'loading'
    : sourceStatus === 'disconnected' ? 'disconnected'
      : !sameHost ? 'noRepository'
        : lookup.status === 'loading' || lookup.refreshing ? 'loading'
          : lookup.error ? 'error'
            : lookup.unavailable === 'disconnected' ? 'disconnected'
              : lookup.unavailable === 'no-repo' || (!discovery.owned && !request.scope) ? 'noRepository' : 'notFound';
  const openedExternally = React.useRef<PullRequestOpenRequest | null>(null);
  React.useEffect(() => {
    if (reference || state === 'loading' || request.failureBehavior === 'manual' || openedExternally.current === request) return;
    openedExternally.current = request;
    void openExternalUrl(request.url);
    onBack();
  }, [onBack, reference, request, state]);

  const projectFor = (value: string | null | undefined) => resolveProjectForSessionDirectory(
    useProjectsStore.getState().projects,
    useSessionUIStore.getState().availableWorktreesByProject,
    value ?? null,
  );
  const project = projectFor(directory);
  const returnTo = { workspaceDirectory, tab: 'linked' as const,
    request: { ...request, workspaceDirectory, openReview: undefined } };
  const links: PullLinkProps | null = reference && context && context !== 'missing' && context.provider === 'github' ? {
    pull: reference,
    context,
    repository: directory,
    project: project ?? { id: '', path: directory },
    projectOwnsDirectory: value => Boolean(project && projectFor(value)?.id === project.id),
    currentDirectory: workspaceDirectory,
    returnTo,
  } : null;
  useOpenLinkedPullReview(request, links, onBack);

  return (
    <div className="flex h-full min-h-0 flex-col" data-linked-pull-request-url={request.url} data-source-directory={directory}>
      <div className="shrink-0 border-b border-border/60 px-4 py-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <Icon name="arrow-left" className="size-4" />
          {t('header.actions.backAria')}
        </Button>
      </div>
      {links ? (
        <PullRequestDetail
          reference={links.pull}
          context={links.context}
          githubDetail={detail}
          now={now}
          onChanged={lookup.retry}
          onSubmitted={onBack}
          refreshDetail={refresh}
          pullLinks={<SourceBoardPullLinks {...links} currentDirectory={resolveEffectiveDirectory()} />}
        />
      ) : (
        <SourceBoardLinkFeedback url={request.url} state={state} error={discovery.status === 'failed' ? t('gitView.empty.discoverFailed') : lookup.error} onRetry={() => {
          if (discovery.status === 'failed') discovery.retry();
          else if (!sameHost) void retryBinding();
          else void lookup.retry();
        }} />
      )}
    </div>
  );
};
