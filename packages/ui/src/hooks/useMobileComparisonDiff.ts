import * as React from 'react';
import { parseDiffFromFile } from '@pierre/diffs';
import type { MobileDiffData } from '@/apps/MobileDiffDetail';
import { toast } from '@/components/ui';
import { branchPathRevisions, useRangeKeyedCache } from '@/components/views/branchDiffScope';
import { isDocumentVersions } from '@/components/views/files/documentVersions';
import type { ContextExpansionRequest } from '@/components/views/PierreDiffViewer';
import { fileDiffFromPatch, isBinaryPatch } from '@/lib/diff/patchFileDiff';
import { useI18n } from '@/lib/i18n';
import { isOfficePreviewFile } from '@/lib/toolHelpers';
import type { useGitComparison } from './useGitComparison';

type ComparisonDiff =
  | { status: 'loading' }
  | { status: 'ready'; diff: MobileDiffData }
  | { status: 'error'; message: string };

const LOADING_COMPARISON_DIFF: ComparisonDiff = { status: 'loading' };
const FULL_CONTEXT_DIFF_LINES = 1_000_000;

export function useMobileComparisonDiff(comparison: ReturnType<typeof useGitComparison>, {
  activeComparisonPath, visible, pullRequest, branchRevision, commentFullContextPath,
}: {
  activeComparisonPath: string | null;
  visible: boolean;
  pullRequest: boolean;
  branchRevision: string | null;
  commentFullContextPath?: string | null;
}) {
  const { t } = useI18n();
  const { fetchDiff: loadComparisonDiff, fetchFullFile: loadComparisonFullFile, fetchVersions: loadComparisonVersions } = comparison;
  const [comparisonRetry, setComparisonRetry] = React.useState(0);
  const fetchComparisonDiff = React.useCallback(async (path: string): Promise<ComparisonDiff> => {
    try {
      if (isOfficePreviewFile(path)) {
        const versions = await loadComparisonVersions(path);
        return { status: 'ready', diff: isDocumentVersions(versions.original, versions.modified) ? versions : { original: '', modified: '', isBinary: true } };
      }
      const { diff: patch, reviewHeadSha } = await loadComparisonDiff(path);
      const diff: MobileDiffData = { original: '', modified: '', isBinary: isBinaryPatch(patch), reviewHeadSha: reviewHeadSha ?? (pullRequest ? null : undefined) };
      if (!diff.isBinary) diff.fileDiff = fileDiffFromPatch(path, patch);
      return { status: 'ready', diff };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff') };
    }
  }, [loadComparisonDiff, loadComparisonVersions, pullRequest, t]);
  const branchDiffRevisions = React.useMemo(
    () => branchRevision !== null ? branchPathRevisions(comparison.files, branchRevision) : undefined,
    [comparison.files, branchRevision],
  );
  const comparisonDiffs = useRangeKeyedCache<ComparisonDiff>(
    comparison.files ? (pullRequest ? JSON.stringify([comparison.key, comparison.revision]) : comparison.key) : null,
    visible && activeComparisonPath ? activeComparisonPath : '',
    visible ? fetchComparisonDiff : null,
    LOADING_COMPARISON_DIFF,
    JSON.stringify([pullRequest ? comparison.revision : 0, comparisonRetry]),
    branchDiffRevisions,
  );
  const activeComparisonDiff = activeComparisonPath ? comparisonDiffs.get(activeComparisonPath) ?? LOADING_COMPARISON_DIFF : null;
  const [contextExpansion, setContextExpansion] = React.useState<{ source: ComparisonDiff; request: ContextExpansionRequest } | null>(null);
  const [fullComparisonDiff, setFullComparisonDiff] = React.useState<{ source: ComparisonDiff; diff: MobileDiffData } | null>(null);
  const pendingContextExpansion = contextExpansion && contextExpansion.source === activeComparisonDiff ? contextExpansion.request : null;
  const activeFullComparisonDiff = fullComparisonDiff && fullComparisonDiff.source === activeComparisonDiff ? fullComparisonDiff.diff : null;
  const wantsCommentFullContext = Boolean(commentFullContextPath && commentFullContextPath === activeComparisonPath);
  React.useEffect(() => {
    const source = activeComparisonDiff;
    if ((!pendingContextExpansion && !wantsCommentFullContext) || !activeComparisonPath || source?.status !== 'ready' || activeFullComparisonDiff) return;
    let cancelled = false;
    const path = activeComparisonPath;
    const loadFullDiff = async (): Promise<MobileDiffData> => {
      if (pullRequest) {
        const { original, modified, reviewHeadSha } = await loadComparisonFullFile(path);
        return { original, modified, reviewHeadSha: reviewHeadSha ?? null, fileDiff: parseDiffFromFile({ name: path, contents: original }, { name: path, contents: modified }) };
      }
      const { diff: patch } = await loadComparisonDiff(path, FULL_CONTEXT_DIFF_LINES);
      return { original: '', modified: '', fileDiff: fileDiffFromPatch(path, patch, { complete: true }) };
    };
    void (async () => {
      try {
        const diff = await loadFullDiff();
        if (!cancelled) setFullComparisonDiff({ source, diff });
      } catch (error) {
        if (cancelled) return;
        toast.error(error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff'));
        setContextExpansion(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeComparisonDiff, activeComparisonPath, activeFullComparisonDiff, loadComparisonDiff, loadComparisonFullFile, pullRequest, pendingContextExpansion, t, wantsCommentFullContext]);

  return {
    diff: activeFullComparisonDiff ?? (activeComparisonDiff?.status === 'ready' ? activeComparisonDiff.diff : null),
    error: comparison.error ?? (activeComparisonDiff?.status === 'error' ? activeComparisonDiff.message : null),
    onRetry: () => {
      if (comparison.error) void comparison.refresh();
      setComparisonRetry((value) => value + 1);
    },
    onExpandContextRequest: activeComparisonDiff?.status === 'ready'
      ? (request: ContextExpansionRequest) => setContextExpansion({ source: activeComparisonDiff, request })
      : undefined,
    pendingContextExpansion,
    contextLoading: pendingContextExpansion !== null && !activeFullComparisonDiff,
  };
}
