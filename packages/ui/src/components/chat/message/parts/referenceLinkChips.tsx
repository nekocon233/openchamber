import React from 'react';

import { isSameRepositoryItemLink } from '@/components/sourceBoard/openTrackerItem';
import type { LinkedIssue } from '@/lib/linkedIssues';
import type { Part } from '@/lib/opencode/model';
import { readContextPart, type ContextPartPayload } from '@/lib/messages/contextParts';
import { ReceivedPagePill } from '../../sharePages/received/ReceivedPagePill';
import { referenceLinkChip, type ReferenceLinkChip } from '@/lib/messages/referenceLinkChip';
import { useRepositoryUrlMatcher, type RepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { useTrackerUrlMatcher, type TrackerUrlMatcher } from '@/lib/trackers/matchTrackerUrl';
import { findWebLinks } from '../../composer/referenceLinks';
import { linkedItemOfDisplayPart, type InlineLinkedItem } from '../normalizeUserDisplayParts';
import type { InlineTextNode } from './attachmentCitationChips';
import { ReferenceLinkChipButton } from './ReferenceLinkChipButton';
import { literalSourceRanges } from './userTextPartContent';

type InlineReferenceLink = { chip: ReferenceLinkChip; url: string; part?: Part }
    | { page: Extract<ContextPartPayload, { kind: 'shared-page' }>; part: Part };

export type ReferenceLinkChips = ReadonlyMap<string, InlineReferenceLink>;

const NO_CHIPS: ReferenceLinkChips = new Map();
const NO_LINKED_ISSUES: readonly LinkedIssue[] = [];

const withoutCode = (text: string): string => text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, ' ')
    .replace(/^(?: {4}|\t).*$/gm, ' ')
    .replace(/(`+)[\s\S]*?\1/g, ' ');

const namesItem = (link: string, item: InlineLinkedItem, urls: RepositoryUrlMatcher, trackerUrls: TrackerUrlMatcher): boolean => {
    const tracked = trackerUrls(link);
    if (tracked) {
        return item.kind === 'tracker-item'
            && item.provider === tracked.provider
            && item.identifier.toUpperCase() === tracked.identifier.toUpperCase();
    }
    return item.kind !== 'tracker-item' && isSameRepositoryItemLink(link, item.url, urls);
};

const inlineItemOfLinkedIssue = (entry: LinkedIssue, urls: RepositoryUrlMatcher): InlineLinkedItem | null => {
    if (entry.kind === 'tracker') {
        return { kind: 'tracker-item', provider: entry.provider, identifier: entry.identifier, title: entry.title, url: entry.url };
    }
    if (entry.kind === 'issue') {
        const match = urls.match(entry.url);
        const item: Extract<InlineLinkedItem, { kind: 'repository-issue' }> = {
            kind: 'repository-issue',
            number: entry.number,
            title: entry.title,
            url: entry.url,
        };
        if (match) item.provider = match.provider;
        return item;
    }
    if (entry.kind === 'pull') {
        const match = urls.match(entry.url);
        if (!match) return null;
        const item: Extract<InlineLinkedItem, { kind: 'change-request' }> = {
            kind: 'change-request',
            provider: match.provider,
            number: entry.number,
            title: entry.title,
            url: entry.url,
        };
        if (entry.sourceLinks?.length) item.sourceLinks = entry.sourceLinks;
        return item;
    }
    if (entry.kind === 'external') {
        const match = urls.match(entry.url);
        if (!match || match.kind !== 'discussion') return null;
        return {
            kind: 'repository-discussion',
            provider: match.provider,
            number: match.number,
            title: entry.title,
            url: entry.url,
        };
    }
    return null;
};

const findLinkedCandidate = (
    link: string,
    partItems: readonly { item: InlineLinkedItem; part?: Part }[],
    fallbackItems: readonly { item: InlineLinkedItem; part?: Part }[],
    urls: RepositoryUrlMatcher,
    trackerUrls: TrackerUrlMatcher,
) => (
    partItems.find(({ item }) => item.kind === 'change-request' && item.sourceLinks?.includes(link))
    ?? fallbackItems.find(({ item }) => item.kind === 'change-request' && item.sourceLinks?.includes(link))
    ?? partItems.find(({ item }) => namesItem(link, item, urls, trackerUrls))
    ?? fallbackItems.find(({ item }) => namesItem(link, item, urls, trackerUrls))
);

export function referenceLinkChipsOf(
    texts: readonly string[],
    parts: readonly Part[],
    urls: RepositoryUrlMatcher,
    trackerUrls: TrackerUrlMatcher,
    linkedIssues: readonly LinkedIssue[] = NO_LINKED_ISSUES,
): ReferenceLinkChips {
    const partItems = parts.flatMap((part) => {
        const item = linkedItemOfDisplayPart(part);
        return item ? [{ item, part }] : [];
    });
    const fallbackItems = linkedIssues.flatMap((entry) => {
        const item = inlineItemOfLinkedIssue(entry, urls);
        return item ? [{ item }] : [];
    });
    let chips: Map<string, InlineReferenceLink> | null = null;
    for (const part of parts) {
        const page = readContextPart(part);
        if (page?.kind !== 'shared-page' || !page.marker) continue;
        const marker = page.marker;
        if (!texts.some((text) => text.includes(marker))) continue;
        chips ??= new Map();
        chips.set(pageHref(marker), { page, part });
    }
    if (partItems.length === 0 && fallbackItems.length === 0) return chips ?? NO_CHIPS;
    for (const text of texts) {
        for (const { link } of findWebLinks(withoutCode(text))) {
            if (chips?.has(link)) continue;
            const linked = findLinkedCandidate(link, partItems, fallbackItems, urls, trackerUrls);
            if (!linked) continue;
            chips ??= new Map();
            const entry: InlineReferenceLink = { chip: referenceLinkChip(linked.item, urls.descriptorOf), url: linked.item.url };
            if (linked.part) entry.part = linked.part;
            chips.set(link, entry);
        }
    }
    return chips ?? NO_CHIPS;
}

export function useReferenceLinkChips(
    texts: readonly string[],
    parts: readonly Part[],
    linkedIssues: readonly LinkedIssue[] = NO_LINKED_ISSUES,
): ReferenceLinkChips {
    const urls = useRepositoryUrlMatcher();
    const trackerUrls = useTrackerUrlMatcher();
    return React.useMemo(
        () => referenceLinkChipsOf(texts, parts, urls, trackerUrls, linkedIssues),
        [linkedIssues, parts, texts, trackerUrls, urls],
    );
}

export const ReferenceLinkChipsContext = React.createContext<ReferenceLinkChips>(NO_CHIPS);

const pageHref = (marker: string) => `#openchamber-page:${marker.slice(6, -1)}`;
const PAGE_MARKER = /\[Page [0-9a-f]{8}\]/g;

export const hasLiteralPage = (text: string, references: ReferenceLinkChips): boolean =>
    references.size > 0 && text.includes('[Page ') && literalSourceRanges(text).some(([start, end]) =>
        Array.from(text.slice(start, end).matchAll(PAGE_MARKER)).some(([marker]) => references.has(pageHref(marker))));

export function inlineReferenceRanges(text: string) {
    const ranges = findWebLinks(text);
    if (!text.includes('[Page ')) return ranges;
    for (const match of text.matchAll(PAGE_MARKER)) {
        ranges.push({ start: match.index, end: match.index + match[0].length, link: pageHref(match[0]) });
    }
    return ranges.sort((a, b) => a.start - b.start);
}

export function pageMarkdown(text: string, chips: ReferenceLinkChips): string {
    if (!chips.size || !text.includes('[Page ')) return text;
    return text.replace(PAGE_MARKER, (marker) => {
        const href = pageHref(marker);
        return chips.has(href) ? `${marker}(${href})` : marker;
    });
}

export function withReferenceLinkChips(text: string, chips: ReferenceLinkChips, keyPrefix: string): InlineTextNode[] {
    if (chips.size === 0) return [text];
    const nodes: InlineTextNode[] = [];
    let cursor = 0;
    for (const range of inlineReferenceRanges(text)) {
        const linked = chips.get(range.link);
        if (!linked) continue;
        if (range.start > cursor) nodes.push(text.slice(cursor, range.start));
        const key = `${keyPrefix}-${range.start}`;
        nodes.push('page' in linked
            ? <ReceivedPagePill key={key} payload={linked.page} />
            : <ReferenceLinkChipButton key={key} chip={linked.chip} url={linked.url} />);
        cursor = range.end;
    }
    if (cursor === 0) return [text];
    if (cursor < text.length) nodes.push(text.slice(cursor));
    return nodes;
}
