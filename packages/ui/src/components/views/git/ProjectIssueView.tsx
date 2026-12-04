import * as React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import type { CachedValue } from '@/components/references/referenceCache';
import { ReferencePreview } from '@/components/references/ReferencePreview';
import type { ReferencePickerItem } from '@/components/references/referencePickerItems';
import { useRepositoryHost, useRepositoryReadContext, useRepositoryReferenceDetail, useRepositoryReferenceList } from '@/components/references/referenceSources';
import { IDLE_PULL_STATUS, useReferenceBrowser } from '@/components/references/useReferenceBrowser';
import { SourceBoardActions, SourceBoardStateMenuItems } from '@/components/sourceBoard/SourceBoardActions';
import { SourceBoardAcrossNote } from '@/components/sourceBoard/SourceBoardAcrossNote';
import { SourceBoardLinkFeedback } from '@/components/sourceBoard/SourceBoardLinkFeedback';
import { SourceBoardLabels } from '@/components/sourceBoard/SourceBoardMetaEditors';
import { SourceBoardReply } from '@/components/sourceBoard/SourceBoardReply';
import { isSameRepositoryItemLink } from '@/components/sourceBoard/boardLinkTarget';
import { updateRepositoryItemText } from '@/components/sourceBoard/updateItemText';
import { deleteRepositoryComment, updateRepositoryComment } from '@/components/sourceBoard/updateItemComment';
import { useBoardRevalidation } from '@/components/sourceBoard/useBoardRevalidation';
import { toast } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useProjectReferenceScope } from '@/hooks/useProjectReferenceScope';
import { ISSUE_LOOKUP_FILTER, useProjectReferenceBack, useProjectReferenceSelection } from '@/hooks/useProjectReferenceSelection';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useWorkspaceViewOwner } from '@/hooks/useWorkspaceViewOwner';
import { useWorkspaceViewState, WorkspaceViewScope } from '@/hooks/useWorkspaceViewState';
import type { GitHubReferenceDetail, RepositoryReference, SourceControlReadContext } from '@/lib/api/types';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { parseIssueReference } from '@/lib/source-control/issueReference';
import { useGitStore, useIsGitRepo } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import { useWorkspaceDraftStore, workspaceReplyDraftKey } from '@/stores/useWorkspaceDraftStore';
import { workspaceRepositoryIdentity, workspaceViewKey, type WorkspaceViewStates } from '@/stores/useWorkspaceViewStateStore';
import { TrackerItemView } from '../TrackerItemView';
import { GitRepositoryUnreadableState } from './GitRepositoryUnreadableState';
import { NestedRepoPicker } from './NestedRepoPicker';
import { NestedRepoResolutionStates } from './NestedRepoResolutionStates';
import { ProjectReferenceBackButton, ProjectReferenceList } from './ProjectReferenceList';

type IssueReference = Extract<RepositoryReference, { kind: 'issue' }>;
type IssueLink = NonNullable<WorkspaceViewStates['issue']['link']>;

type IssueViewProps = { directory: string; visible: boolean };

export const ProjectIssueView: React.FC<IssueViewProps & { workspaceDirectory?: string }> = ({ directory, workspaceDirectory = directory, visible }) => {
  const mobile = useMobileAppActions();
  const owner = useWorkspaceViewOwner(directory);
  const [link, setLink] = useWorkspaceViewState('issue', mobile ? null : owner.workspace, 'workspaceLink');
  return (
    <>
      <RepositoryIssueView directory={directory} visible={visible && !link} />
      {visible && link ? (
        <div className="flex h-full min-h-0 flex-col">
          <ProjectReferenceBackButton onBack={() => setLink(previous => previous === link ? null : previous)} />
          <div className="min-h-0 flex-1">
            <TrackerItemView key={JSON.stringify([link.sourceDirectory, link.url])} url={link.url}
              tabId="issues" directory={link.sourceDirectory} panelDirectory={workspaceDirectory} foreign={link.sourceDirectory !== workspaceDirectory} visible />
          </div>
        </div>
      ) : null}
    </>
  );
};

const RepositoryIssueView: React.FC<IssueViewProps> = ({ directory, visible }) => {
  const { t } = useI18n();
  const { runtime, sourceControl } = useRuntimeAPIs();
  const showAllProjects = useUIStore(state => state.showAllWorkspaceProjects === true);
  const across = showAllProjects && !runtime.isVSCode && Boolean(sourceControl.referencesAcross);
  const { rootIsGitRepo, gitDirectory, nestedRepos, unreadable } = useNestedGitDirectory(directory, { enabled: visible });
  const isGitRepo = useIsGitRepo(gitDirectory ?? null);
  const ensureNestedRepos = useGitStore(state => state.ensureNestedRepos);
  const selectNestedRepo = useGitStore(state => state.selectNestedRepo);
  const sourceDirectory = gitDirectory ?? directory;
  const host = useRepositoryHost(across ? null : sourceDirectory || null);
  const binding = useRepositoryReadContext(across ? null : sourceDirectory || null);
  const context = binding && binding !== 'missing' && binding.provider === 'github' ? binding : null;
  const owner = useWorkspaceViewOwner(directory);
  const scope = useProjectReferenceScope(sourceDirectory, across, visible);
  const stateOwner = across ? workspaceViewKey(owner.runtime, directory || 'workspace-issues', 'all-projects')
    : context ? workspaceViewKey(owner.runtime, directory, workspaceRepositoryIdentity(context)) : null;

  return (
    <React.Activity mode={visible ? 'visible' : 'hidden'}>
      {!across && unreadable ? <GitRepositoryUnreadableState directory={unreadable.directory} message={unreadable.message} />
        : !across && rootIsGitRepo === false && isGitRepo !== true ? (
          <NestedRepoResolutionStates
            root={directory}
            rootIsGitRepo={rootIsGitRepo}
            resolvedIsGitRepo={isGitRepo}
            nestedRepos={nestedRepos}
            onRetryDiscovery={() => void ensureNestedRepos(directory, { force: true })}
          />
        ) : host && host.provider !== 'github' ? (
          <div className="grid h-full place-items-center p-6 text-center typography-meta text-muted-foreground">
            {t('references.picker.empty.unsupported')}
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col" data-project-issues-directory={directory}>
            {!across && rootIsGitRepo === false && Array.isArray(nestedRepos) && nestedRepos.length > 0 ? (
              <div className="shrink-0 border-b border-border/60 px-4 py-2">
                <NestedRepoPicker repositories={nestedRepos} selectedRepository={gitDirectory ?? null}
                  onSelectRepository={repository => selectNestedRepo(directory, repository)} repositoryRoot={directory} />
              </div>
            ) : null}
            <ProjectIssueList key={JSON.stringify([owner.runtime, sourceDirectory, stateOwner])}
              directory={sourceDirectory || null} active={visible} context={context}
              stateOwner={stateOwner} preferences={owner.project} workspaceDirectory={directory} scope={scope} />
          </div>
        )}
    </React.Activity>
  );
};

const ProjectIssueList: React.FC<{
  directory: string | null;
  active: boolean;
  context: SourceControlReadContext | null;
  stateOwner: string | null;
  preferences: string | null;
  workspaceDirectory: string;
  scope: ReturnType<typeof useProjectReferenceScope>;
}> = ({ directory, active, context, stateOwner, preferences, workspaceDirectory, scope }) => {
  const { t } = useI18n();
  const { sourceControl } = useRuntimeAPIs();
  const { isMobile } = useDeviceInfo();
  const runtimeKey = useGitStore(state => state.runtimeKey);
  const browser = useReferenceBrowser({
    source: 'repository', directory, ...scope, isMobile, mode: 'project-issues', active, onScreen: active,
    projectState: { owner: stateOwner, preferences },
  });
  const [link, setLink] = useWorkspaceViewState('issue', browser.across ? stateOwner : null, 'link');
  useBoardRevalidation(active);
  const { openItem, previewItem } = browser;
  const issue = previewItem?.source === 'repository' && previewItem.reference.kind === 'issue' ? previewItem.reference : null;
  const { restoreUrl, restored, orphan } = useProjectReferenceSelection(browser, { directory, context, stateOwner, runtime: runtimeKey, active });

  const [refreshing, setRefreshing] = React.useState(false);
  const refreshPending = React.useRef(false);
  const refreshContexts = browser.across ? browser.acrossContexts.map(({ context }) => context) : context ? [context] : [];
  const refreshList = async () => {
    if (refreshContexts.length === 0 || refreshPending.current) return;
    const isCurrent = captureRuntimeInstance();
    refreshPending.current = true;
    setRefreshing(true);
    try {
      const accounts = new Map(refreshContexts.map(source => [JSON.stringify([source.instance, source.accountId]), source]));
      const results = await Promise.allSettled([...accounts.values()].map(source => sourceControl.refreshProviderReads(source)));
      if (!isCurrent()) return;
      const failed = results.find(result => result.status === 'rejected');
      if (!browser.across && failed) throw failed.reason;
      await browser.list.retry();
      if (failed) throw failed.reason;
    } catch (error) {
      if (isCurrent()) toast.error(t('references.picker.error.refresh', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      refreshPending.current = false;
      setRefreshing(false);
    }
  };
  const showingDetail = Boolean(link || restoreUrl || issue);
  const backToList = useProjectReferenceBack(browser, active && !showingDetail);
  const goBack = () => {
    if (link) setLink(null);
    backToList();
  };
  const openIssue = (item: ReferencePickerItem) => {
    if (!browser.across) {
      openItem(item);
      return;
    }
    if (item.source !== 'repository' || item.reference.kind !== 'issue' || !item.directory) return;
    const source = browser.acrossContexts.find(source => source.directory === item.directory)?.context;
    if (!source || source.provider !== 'github') return;
    setLink({ sourceDirectory: item.directory, url: item.reference.url, repositoryIdentity: workspaceRepositoryIdentity(source) });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showingDetail ? <ProjectReferenceBackButton onBack={goBack} /> : null}
      {link && active ? (
        <LinkedProjectIssueDetail key={JSON.stringify(link)} link={link} workspaceDirectory={workspaceDirectory}
          runtime={runtimeKey} now={browser.now} refreshList={browser.list.retry} onStateChanged={goBack} />
      ) : restoreUrl ? <>
        <SourceBoardLinkFeedback url={restoreUrl} state={restored.error ? 'error'
          : restored.unavailable === 'disconnected' || !context ? 'disconnected'
          : restored.unavailable === 'no-repo' ? 'noRepository'
          : restored.status === 'ready' && !restored.refreshing ? 'notFound' : 'loading'}
          error={restored.error} onRetry={() => void restored.retry()} />
        {orphan && restored.status === 'ready' ? (
          <div className="shrink-0 px-4 pb-4">
            <Textarea value={orphan.value} readOnly rows={4} aria-label={t('sourceBoard.reply.label')} />
          </div>
        ) : null}
      </> : issue && context && active ? (
        <ProjectIssueDetail key={issue.url} reference={issue} context={context} stateOwner={stateOwner}
          detail={browser.repositoryDetail} now={browser.now} refreshDetail={browser.refreshRepositoryDetail}
          refreshList={browser.list.retry} onStateChanged={goBack} />
      ) : null}
      <ProjectReferenceList browser={browser} stateOwner={stateOwner} showingList={active && !showingDetail}
        label={t('references.picker.tab.issues')} refreshLabel={t('sourceBoard.list.refresh')}
        refreshEnabled={refreshContexts.length > 0} refreshing={refreshing} onRefresh={() => void refreshList()}
        onOpenItem={openIssue}
        notice={browser.across ? <SourceBoardAcrossNote leftOut={browser.leftOut} root={workspaceDirectory} askedProvider={browser.acrossProvider} /> : null} />
    </div>
  );
};

function LinkedProjectIssueDetail({ link, workspaceDirectory, runtime, now, refreshList, onStateChanged }: {
  link: IssueLink;
  workspaceDirectory: string;
  runtime: string;
  now: number;
  refreshList: () => Promise<void>;
  onStateChanged: () => void;
}) {
  const { t } = useI18n();
  const binding = useRepositoryReadContext(link.sourceDirectory);
  const context = binding && binding !== 'missing' && binding.provider === 'github'
    && workspaceRepositoryIdentity(binding) === link.repositoryIdentity ? binding : null;
  const lookup = useRepositoryReferenceList({
    enabled: context !== null, directory: context ? link.sourceDirectory : null, kind: 'issue',
    filter: ISSUE_LOOKUP_FILTER, query: link.url, scope: 'repository',
  });
  const found = lookup.items.find(item => item.kind === 'issue' && isSameRepositoryItemLink(item.url, link.url));
  const issue = found?.kind === 'issue' ? found : null;
  const { detail, refresh } = useRepositoryReferenceDetail(context ? link.sourceDirectory : null, issue, issue !== null);
  const target = parseIssueReference(link.url);
  const draftKey = target?.project && context ? workspaceReplyDraftKey(runtime, context, {
    kind: 'issue', number: target.number, sourceRepo: { owner: target.project.owner, repo: target.project.name },
  }) : null;
  const draft = useWorkspaceDraftStore(state => draftKey ? state.drafts[draftKey] : undefined);

  if (context && issue) {
    return <ProjectIssueDetail reference={issue} context={context} key={issue.url}
      stateOwner={workspaceViewKey(runtime, workspaceDirectory, link.repositoryIdentity)}
      detail={detail} now={now} refreshDetail={refresh} refreshList={refreshList} onStateChanged={onStateChanged} />;
  }
  const state = binding === null ? 'loading'
    : !context ? binding === 'missing' ? 'disconnected' : 'noRepository'
    : lookup.error ? 'error'
    : lookup.unavailable === 'disconnected' ? 'disconnected'
    : lookup.unavailable === 'no-repo' ? 'noRepository'
    : lookup.status === 'ready' && !lookup.refreshing ? 'notFound' : 'loading';
  return <>
    <SourceBoardLinkFeedback url={link.url} state={state} error={lookup.error} onRetry={context ? () => void lookup.retry() : undefined} />
    {draft && state === 'notFound' ? <div className="shrink-0 px-4 pb-4">
      <Textarea value={draft.value} readOnly rows={4} aria-label={t('sourceBoard.reply.label')} />
    </div> : null}
  </>;
}

const ProjectIssueDetail: React.FC<{
  reference: IssueReference;
  context: SourceControlReadContext;
  stateOwner: string | null;
  detail: CachedValue<GitHubReferenceDetail>;
  now: number;
  refreshDetail: () => Promise<void>;
  refreshList: () => Promise<void>;
  onStateChanged: () => void;
}> = ({ reference, context, stateOwner, detail, now, refreshDetail, refreshList, onStateChanged }) => {
  const { sourceControl } = useRuntimeAPIs();
  const body = detail.status === 'ready' ? detail.value.body : undefined;
  const item = { source: 'repository' as const, reference: body === undefined ? reference : { ...reference, body, bodyTruncated: false } };
  const scope = stateOwner ? JSON.stringify([stateOwner, 'issue', reference.url]) : null;
  const detailHost = React.useRef<HTMLDivElement>(null);
  const refresh = async () => { await Promise.all([refreshDetail(), refreshList()]); };
  const refreshFromHost = async () => {
    const isCurrent = captureRuntimeInstance();
    const { sourceRepo, number } = reference;
    await sourceControl.refreshProviderReads(context, { item: { owner: sourceRepo.owner, repo: sourceRepo.repo, number } });
    if (isCurrent()) await refresh();
  };

  return (
    <WorkspaceViewScope.Provider value={scope}>
      <div ref={detailHost} className="flex min-h-0 flex-1 flex-col">
        <ReferencePreview item={item} directory={context.directory}
          pullStatus={IDLE_PULL_STATUS} trackerDetail={{ status: 'idle' }} repositoryDetail={detail}
          purpose="attach" pinned includeDiff={false} onIncludeDiffChange={() => undefined} now={now}
          onRefresh={refreshFromHost}
          footer={<SourceBoardActions item={item} project={null} context={context}
            onStartWorktree={() => undefined} onChanged={refresh} worktreeAvailable={false} />}
          onSaveText={async input => {
            await updateRepositoryItemText(sourceControl, context, reference, input);
            await refresh();
          }}
          stateMenu={<SourceBoardStateMenuItems item={item} context={context} onChanged={() => void refresh()}
            onStateChanged={() => { if (detailHost.current) onStateChanged(); }} />}
          commentActions={{
            update: async (comment, body) => {
              if (!comment.id) return;
              await updateRepositoryComment(sourceControl, context, reference, { id: comment.id }, body);
              await refresh();
            },
            remove: async comment => {
              if (!comment.id) return;
              await deleteRepositoryComment(sourceControl, context, reference, { id: comment.id });
              await refresh();
            },
          }}
          labelsControl={<SourceBoardLabels reference={reference} context={context} onChanged={refresh} />}
          reply={<SourceBoardReply reference={reference} context={context} onRefresh={refresh} />}
        />
      </div>
    </WorkspaceViewScope.Provider>
  );
};
