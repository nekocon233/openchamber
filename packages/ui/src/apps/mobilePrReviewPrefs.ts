import React from 'react';
import { z } from 'zod';
import { diffTreeFileOrder } from '@/components/views/diffFileTree';
import type { DiffFileTypeOption } from '@/lib/diff/fileTypeFilter';
import type { ComparisonFileListItem } from './MobileChangesFiles';

export type MobilePrReviewListMode = 'tree' | 'flat';

export interface MobileDiffFileFilterState {
  options: DiffFileTypeOption[];
  excludedTypes: readonly string[];
  hiddenCount: number;
  setTypes: (types: readonly string[]) => void;
  restoreAll: () => void;
}

interface MobilePrFilteredFiles<T> {
  shownFiles: T[];
  reviewedCount: number;
}

export function orderMobilePrFiles<T extends ComparisonFileListItem>(
  visibleFiles: T[] | null,
  active: boolean,
  listMode: MobilePrReviewListMode,
): T[] | null {
  if (!visibleFiles) return null;
  return active && listMode === 'tree' ? diffTreeFileOrder(visibleFiles) : visibleFiles;
}

export function filterMobilePrFiles<T extends ComparisonFileListItem>(
  orderedFiles: T[] | null,
  unreviewedOnly: boolean,
  reviewedPaths: ReadonlySet<string>,
): MobilePrFilteredFiles<T> {
  if (!orderedFiles) return { shownFiles: [], reviewedCount: 0 };
  const shownFiles = unreviewedOnly
    ? orderedFiles.filter((file) => !reviewedPaths.has(file.path))
    : orderedFiles;
  const reviewedCount = orderedFiles.reduce((count, file) => count + (reviewedPaths.has(file.path) ? 1 : 0), 0);
  return { shownFiles, reviewedCount };
}

interface MobileComparisonFallbackCheck {
  mode: 'working' | 'branch' | 'commit' | 'pr' | 'turn';
  prComparison: { diffUnavailable: boolean };
  hasSelectedPr: boolean;
  branchComparison: { base: string | null };
  hasSelectedCommit: boolean;
  comparison: { error: string | null };
  fileCount: number | null;
  allHiddenByFilter: boolean;
  shownCount: number;
}

export const hasMobileComparisonFallback = (props: MobileComparisonFallbackCheck): boolean => (
  (props.mode === 'pr' && (props.prComparison.diffUnavailable || !props.hasSelectedPr))
  || (props.mode === 'branch' && !props.branchComparison.base)
  || (props.mode === 'commit' && !props.hasSelectedCommit)
  || Boolean(props.comparison.error)
  || props.fileCount === null
  || props.fileCount === 0
  || props.allHiddenByFilter
  || props.shownCount === 0
);

interface MobilePrReviewPrefs {
  wrapLines: boolean;
  listMode: MobilePrReviewListMode;
}

export const MOBILE_PR_REVIEW_PREFS_STORAGE_KEY = 'openchamber.mobile.prReviewPrefs.v1';

const DEFAULT_PREFS: MobilePrReviewPrefs = {
  wrapLines: true,
  listMode: 'tree',
};

const mobilePrReviewPrefsSchema = z.object({
  wrapLines: z.boolean().catch(DEFAULT_PREFS.wrapLines),
  listMode: z.enum(['tree', 'flat']).catch(DEFAULT_PREFS.listMode),
});

function readMobilePrReviewPrefs(): MobilePrReviewPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(MOBILE_PR_REVIEW_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = mobilePrReviewPrefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeMobilePrReviewPrefs(prefs: MobilePrReviewPrefs): void {
  try {
    globalThis.localStorage?.setItem(MOBILE_PR_REVIEW_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    return;
  }
}

export function useMobilePrReviewPrefs() {
  const [prefs, setPrefs] = React.useState<MobilePrReviewPrefs>(() => readMobilePrReviewPrefs());

  const update = React.useCallback((updater: (current: MobilePrReviewPrefs) => MobilePrReviewPrefs) => {
    setPrefs((current) => {
      const next = updater(current);
      writeMobilePrReviewPrefs(next);
      return next;
    });
  }, []);

  const setWrapLines = React.useCallback((wrapLines: boolean) => {
    update((current) => (current.wrapLines === wrapLines ? current : { ...current, wrapLines }));
  }, [update]);

  const setListMode = React.useCallback((listMode: MobilePrReviewListMode) => {
    update((current) => (current.listMode === listMode ? current : { ...current, listMode }));
  }, [update]);

  return {
    wrapLines: prefs.wrapLines,
    listMode: prefs.listMode,
    setWrapLines,
    setListMode,
  };
}
