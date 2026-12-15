import * as React from 'react';

import type { CachedValue } from '@/components/references/referenceCache';
import { ReferencePreview } from '@/components/references/ReferencePreview';
import { invalidateRepositoryPullStatuses, useRepositoryPullStatuses } from '@/components/references/referenceSources';
import { SourceBoardActions } from '@/components/sourceBoard/SourceBoardActions';
import { SourceBoardChecksDialog } from '@/components/sourceBoard/SourceBoardChecksDialog';
import { SourceBoardLabels, SourceBoardReviewerPicker } from '@/components/sourceBoard/SourceBoardMetaEditors';
import { SourceBoardReply } from '@/components/sourceBoard/SourceBoardReply';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { usePullAttachments } from '@/components/sourceBoard/pullAttachments';
import { useThreadActions } from '@/components/sourceBoard/threadActions';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitHubPullReference, GitHubReferenceDetail, SourceControlReadContext } from '@/lib/api/types';
import { WorkspaceViewScope, useWorkspaceScroll, useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { workspaceRepositoryIdentity, workspaceViewKey } from '@/stores/useWorkspaceViewStateStore';
import { getRuntimeEndpointGeneration, getRuntimeKey } from '@/lib/runtime-switch';
import { useDiffFileFilter } from '../useDiffFileFilter';
import { ProjectPullFileStats } from './ProjectPullFileStats';
import { invalidateProjectPullFileStats } from './useProjectPullFileStats';

const NO_FILES: Array<{ path: string }> = [];

/** PR actions always use the context that supplied the displayed reference. */
export const PullRequestDetail: React.FC<{
  reference: GitHubPullReference;
  context: SourceControlReadContext;
  githubDetail: CachedValue<GitHubReferenceDetail>;
  now: number;
  onChanged: () => Promise<void>;
  onSubmitted: () => void;
  refreshDetail: () => Promise<void>;
  pullLinks: React.ReactNode;
  scrollEntirePreview?: boolean;
  comparisonHead?: string | null;
}> = ({ reference, context, githubDetail, now, onChanged, onSubmitted, refreshDetail, pullLinks, scrollEntirePreview = false, comparisonHead }) => {
  const { sourceControl } = useRuntimeAPIs();
  const runtime = getRuntimeKey();
  const owner = workspaceViewKey(runtime, context.directory, 'pull-detail', workspaceRepositoryIdentity(context), reference.sourceRepo.owner, reference.sourceRepo.repo, reference.number);
  const runtimeGeneration = getRuntimeEndpointGeneration();
  const { excludedTypes } = useDiffFileFilter(runtime, context.directory, NO_FILES);
  const references = React.useMemo(() => context.provider === 'github' ? [reference] : [], [context.provider, reference]);
  const pullStatusOf = useRepositoryPullStatuses(context.directory, references);
  const activeOwner = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    activeOwner.current = owner;
    return () => { activeOwner.current = null; };
  }, [owner]);
  const submitted = () => {
    if (owner && activeOwner.current === owner && getRuntimeEndpointGeneration() === runtimeGeneration) onSubmitted();
  };
  const [checksOpen, setChecksOpen] = useWorkspaceViewState('pullRequest', owner, 'checksOpen');
  const attachments = usePullAttachments(reference);
  const refresh = React.useCallback(async () => {
    await Promise.all([onChanged(), refreshDetail()]);
  }, [onChanged, refreshDetail]);
  const refreshFromHost = async () => {
    await sourceControl.refreshProviderReads(context);
    if (getRuntimeKey() === runtime && getRuntimeEndpointGeneration() === runtimeGeneration) {
      invalidateRepositoryPullStatuses(context, runtime);
      if (owner && activeOwner.current === owner) invalidateProjectPullFileStats(context, reference);
    }
    await refresh();
  };
  const threadActions = useThreadActions(reference, context, refresh);
  const canSubmitReview = comparisonHead === undefined || reference.headSha === comparisonHead;
  const item = { source: 'repository' as const, reference };
  const scrollRef = React.useRef<HTMLElement | null>(null);
  useWorkspaceScroll(scrollRef, scrollEntirePreview && owner ? JSON.stringify([owner, 'mobile-preview-scroll']) : null, true);
  const preview = (
      <ReferencePreview
        item={item}
        directory={context.directory}
        pullStatus={pullStatusOf(reference)}
        trackerDetail={{ status: 'idle' }}
        repositoryDetail={githubDetail}
        purpose="attach"
        pinned={!scrollEntirePreview}
        includeDiff={false}
        onIncludeDiffChange={() => undefined}
        now={now}
        onRefresh={refreshFromHost}
        footer={<SourceBoardActions item={item} project={null} context={canSubmitReview ? context : null} onStartWorktree={() => undefined}
          onChanged={refresh} onMergeSubmitted={submitted} showSquashShortcut
          stack={githubDetail.status === 'ready' ? githubDetail.value.pull?.stack : undefined} />}
        onOpenChecks={() => setChecksOpen(true)}
        commentAttachments={{ onAttach: attachments.attachComment, onAttachAll: attachments.attachComments }}
        threadActions={threadActions}
        labelsControl={<SourceBoardLabels reference={reference} context={context} onChanged={refresh} />}
        reviewersControl={<SourceBoardReviewerPicker pull={reference} detail={githubDetail} context={context} onChanged={refresh} />}
        reply={canSubmitReview ? (
          <SourceBoardReply key={reference.number} reference={reference} context={context} onRefresh={refresh} onReviewDispatched={submitted} onReviewCompleted={refreshDetail} />
        ) : undefined}
        pullFileStats={<ProjectPullFileStats context={context} pull={reference} excludedTypes={excludedTypes} detail />}
        pullLinks={pullLinks}
      />
  );
  return (
    <WorkspaceViewScope.Provider value={owner}>
      {scrollEntirePreview ? (
        <ScrollableOverlay ref={scrollRef} outerClassName="h-full" className="px-4 py-2" useScrollShadow disableHorizontal>
          {preview}
        </ScrollableOverlay>
      ) : preview}
      <SourceBoardChecksDialog pull={reference} context={context} open={checksOpen} onOpenChange={setChecksOpen} onAttachFailed={attachments.attachFailedChecks} />
    </WorkspaceViewScope.Provider>
  );
};
