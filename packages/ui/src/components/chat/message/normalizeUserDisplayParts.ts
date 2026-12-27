import { decodeDataUrlText } from '@/lib/messages/attachmentPreview';

import { z } from 'zod';
import type { FilePart, Part, TextPart } from '@/lib/opencode/model';
import { isSameRepositoryItemLink } from '@/components/sourceBoard/boardLinkTarget';
import { isEmptyTextPart } from './partUtils';
import { readContextPart, type ContextPartPayload } from '@/lib/messages/contextParts';
import { parseIssueReference } from '@/lib/source-control/issueReference';
import { formatChangeRequestLabel } from '@/lib/source-control/providers/terminology';
import { readSourceControlProvider, type SourceControlDescriptorOf } from '@/lib/source-control/providers/registry';
import { sourceControlProviderIdSchema } from '@/lib/source-control/providers/descriptor';
import { repositoryIssueLinkMime, trackerItemLinkMime } from '@/lib/messages/attachmentPreview';
import { attachmentBasename } from '@/lib/attachmentIdentity';
import { attachmentByteSize, fileUrlPath, pathNoteByteSize, savedFileNotePath, isPathNoteDataUrl, withRestoredPathNoteMarker, hasSavedFileNoteOpening, savedCopyNoteName, savedFileNoteName } from '@/sync/attachment-files';
import { findWebLinks } from '../composer/referenceLinks';

const LEGACY_ISSUE_PROVIDER = 'github';
const ISSUE_CONTEXT_HEADER = 'Source control issue context (JSON)\n';
const LEGACY_ISSUE_CONTEXT_HEADER = 'GitHub issue context (JSON)\n';
const CHANGE_REQUEST_CONTEXT_HEADER = 'Source control change request context (JSON)\n';
const ECHOED_REFERENCE_HEADERS = [ISSUE_CONTEXT_HEADER, LEGACY_ISSUE_CONTEXT_HEADER, CHANGE_REQUEST_CONTEXT_HEADER] as const;

const referenceSchema = z.object({
    provider: sourceControlProviderIdSchema,
    number: z.number().int().positive(),
    title: z.string(),
    url: z.url({ protocol: /^https?$/ }),
});

const issueProjectSchema = z.object({
    provider: sourceControlProviderIdSchema,
    instance: z.string().min(1),
    id: z.string().min(1),
});
const issueStateSchema = z.enum(['open', 'closed']);

const echoedIssueSchema = z.object({
    project: issueProjectSchema,
    issue: referenceSchema.extend({
        project: issueProjectSchema,
        instance: z.string().min(1),
        state: issueStateSchema,
    }),
    comments: z.array(z.unknown()),
});

const legacyEchoedIssueSchema = z.object({
    repo: z.object({ owner: z.string(), repo: z.string() }).nullable(),
    issue: referenceSchema.omit({ provider: true }).extend({ state: issueStateSchema }),
    comments: z.array(z.unknown()),
});

const echoedChangeRequestSchema = z.object({
    identity: z.object({ provider: sourceControlProviderIdSchema, instance: z.string().min(1) }),
    changeRequest: referenceSchema,
    issueComments: z.array(z.unknown()),
    reviewComments: z.array(z.unknown()),
    files: z.array(z.unknown()),
    fetchedAt: z.number().finite(),
});

const echoedReferenceHeader = (text: string) => ECHOED_REFERENCE_HEADERS
    .find(header => text.startsWith(header));

function readEchoedReference(text: string, links: readonly string[]): ContextPartPayload | null {
    if (links.length === 0) return null;
    const header = echoedReferenceHeader(text);
    if (!header) return null;
    const namesLink = (url: string) => links.some(link => link === url || isSameRepositoryItemLink(link, url));
    try {
        const raw: unknown = JSON.parse(text.slice(header.length));
        if (header === ISSUE_CONTEXT_HEADER) {
            const snapshot = echoedIssueSchema.safeParse(raw).data;
            if (!snapshot) return null;
            const { project, issue: { project: source, provider, instance, number, title, url } } = snapshot;
            if (project.id !== source.id || project.provider !== provider || source.provider !== provider
                || project.instance !== instance || source.instance !== instance || !namesLink(url)) return null;
            return { kind: 'repository-issue', provider, number, title, url };
        }
        if (header === LEGACY_ISSUE_CONTEXT_HEADER) {
            const snapshot = legacyEchoedIssueSchema.safeParse(raw).data;
            if (!snapshot) return null;
            const { number, title, url } = snapshot.issue;
            const reference = parseIssueReference(url);
            return reference?.identity?.provider === 'github' && reference.number === number && namesLink(url)
                ? { kind: 'repository-issue', provider: 'github', number, title, url } : null;
        }
        const snapshot = echoedChangeRequestSchema.safeParse(raw).data;
        if (!snapshot || snapshot.identity.provider !== snapshot.changeRequest.provider) return null;
        const request = snapshot.changeRequest;
        return namesLink(request.url) ? { kind: 'change-request', ...request } : null;
    } catch {
        return null;
    }
}

type CodeComment = Extract<ContextPartPayload, { kind: 'code-comment' }>;

const repeatsCodeComment = (url: string, comments: readonly CodeComment[]): boolean => {
    if (comments.length === 0) return false;
    const range = url.match(/[?&]start=(\d+)&end=(\d+)/);
    if (!range) return false;
    const encodedPath = url.replace(/^file:\/\//, '').split('?')[0];
    let path = encodedPath;
    try {
        path = decodeURIComponent(encodedPath);
    } catch {
        // Keep the encoded path; malformed URLs must not break rendering.
    }
    path = path.replace(/\\/g, '/');
    return comments.some((comment) => {
        const commentPath = comment.fileLabel.replace(/\\/g, '/');
        return comment.startLine === Number(range[1])
            && comment.endLine === Number(range[2])
            && (path === commentPath || path.endsWith(`/${commentPath}`));
    });
};

const UNNAMED_NATIVE_IMAGE = /^image(?:-\d+)?$/;

const isNote = (part: Part): boolean => {
    return part.type === 'file' && Boolean(part.filename) && (part.mime?.startsWith('text/plain') ?? false)
        && isPathNoteDataUrl(withRestoredPathNoteMarker(part.url));
};

const isUnnamedNativeImage = (part: FilePart): boolean => (
    (part.mime?.startsWith('image/') ?? false)
    && Boolean(part.filename && UNNAMED_NATIVE_IMAGE.test(part.filename))
);

const savedCopyResolution = (parts: Part[]) => {
    const drop = new Set<Part>();
    const sizes = new Map<string, number>();
    const rename = new Map<Part, string>();
    if (!parts.some(isNote)) return { drop, rename, sizes };
    const carried = new Set(parts.flatMap((part) => (
        part.type === 'file' && part.filename && !isNote(part) ? [attachmentBasename(part.filename)] : []
    )));
    let pendingUnnamed: FilePart | null = null;
    for (const part of parts) {
        if (part.type !== 'file') {
            pendingUnnamed = null;
            continue;
        }
        if (isUnnamedNativeImage(part)) {
            pendingUnnamed = part;
            continue;
        }
        if (isNote(part)) {
            const name = attachmentBasename(part.filename ?? '');
            if (carried.has(name)) {
                const text = decodeDataUrlText(part.url);
                if (text !== null && savedFileNoteName(text) === name) {
                    drop.add(part);
                    const size = pathNoteByteSize(text);
                    const path = savedFileNotePath(text);
                    if (size !== undefined && path) sizes.set(path, size);
                }
            } else if (pendingUnnamed !== null && hasSavedFileNoteOpening(part.url)) {
                const text = decodeDataUrlText(part.url);
                if (text !== null && savedCopyNoteName(text) === name) {
                    rename.set(pendingUnnamed, name);
                    drop.add(part);
                }
            }
            pendingUnnamed = null;
            continue;
        }
        pendingUnnamed = null;
    }
    return { drop, rename, sizes };
};

export type InlineLinkedItem = Extract<ContextPartPayload, { kind: 'repository-issue' | 'repository-discussion' | 'change-request' }>
    | { kind: 'tracker-item'; provider: string; identifier: string; title: string; url: string };

const linkedItems = new WeakMap<Part, InlineLinkedItem>();

export const linkedItemOfDisplayPart = (part: Part): InlineLinkedItem | null => linkedItems.get(part) ?? null;

const linkAttachmentPart = (part: TextPart, descriptorOf: SourceControlDescriptorOf, promptLinks: readonly string[]): FilePart | null => {
    const payload = readContextPart(part) ?? readEchoedReference(part.text, promptLinks);
    if (!payload) return null;
    const display = displayPartOf(part, payload, descriptorOf);
    if (display && (payload.kind === 'repository-issue' || payload.kind === 'repository-discussion' || payload.kind === 'change-request')) {
        linkedItems.set(display, payload);
    } else if (display && (payload.kind === 'tracker-item' || payload.kind === 'linear-issue')) {
        linkedItems.set(display, { ...payload, kind: 'tracker-item', provider: payload.provider ?? 'linear' });
    }
    return display;
};

const displayPartOf = (part: TextPart, payload: ContextPartPayload, descriptorOf: SourceControlDescriptorOf): FilePart | null => {
    const identity = { id: part.id, sessionID: part.sessionID, messageID: part.messageID };

    switch (payload.kind) {
        case 'repository-issue':
            return {
                ...identity,
                type: 'file',
                mime: repositoryIssueLinkMime(payload.provider ?? LEGACY_ISSUE_PROVIDER),
                filename: `Issue #${payload.number}: ${payload.title}`,
                url: payload.url,
            };
        case 'repository-discussion':
            return {
                ...identity,
                type: 'file',
                mime: repositoryIssueLinkMime(payload.provider),
                filename: `Discussion #${payload.number}: ${payload.title}`,
                url: payload.url,
            };
        case 'change-request':
            return {
                ...identity,
                type: 'file',
                mime: 'application/vnd.github.pull-request-link',
                filename: `${formatChangeRequestLabel(descriptorOf(payload.provider), payload.number)}: ${payload.title}`,
                url: payload.url,
            };
        case 'linear-issue':
        case 'tracker-item':
            return {
                ...identity,
                type: 'file',
                mime: trackerItemLinkMime(payload.provider ?? 'linear'),
                filename: `${payload.identifier}: ${payload.title}`,
                url: payload.url,
            };
        case 'guest-issue':
            return {
                ...identity,
                type: 'file',
                mime: 'application/vnd.openchamber.guest-issue-link',
                filename: payload.title === payload.id ? payload.id : `${payload.id}: ${payload.title}`,
                url: payload.url,
            };
        case 'guest-pr':
            return {
                ...identity,
                type: 'file',
                mime: 'application/vnd.openchamber.guest-pr-link',
                filename: `PR ${payload.id}: ${payload.title}`,
                url: payload.url,
            };
        default:
            return null;
    }
};

export const normalizeUserDisplayParts = (parts: Part[], descriptorOf: SourceControlDescriptorOf = readSourceControlProvider): Part[] => {
    const comments = parts.map(readContextPart).filter((payload) => payload?.kind === 'code-comment');
    const { drop: copyNotes, rename: imageNames, sizes } = savedCopyResolution(parts);
    const prompt = parts.find((part) => part.type === 'text');
    const promptLinks = prompt && !echoedReferenceHeader(prompt.text) && !readContextPart(prompt)
        && parts.some(part => part !== prompt && part.type === 'text' && echoedReferenceHeader(part.text))
        ? findWebLinks(prompt.text).map(({ link }) => link) : [];
    return parts
        .filter((part) => {
            if (copyNotes.has(part)) return false;
            if (part.type === 'text' && part.metadata?.openchamberOrigin === 'codex-plan-approval') return false;
            if (isEmptyTextPart(part) && readContextPart(part) === null) return false;
            return !(part.type === 'file' && repeatsCodeComment(part.url, comments));
        })
        .map((part) => {
            if (part.type === 'text') return linkAttachmentPart(part, descriptorOf, promptLinks) ?? part;
            if (part.type !== 'file') return part;
            const filename = imageNames.get(part);
            if (filename !== undefined) return { ...part, filename };
            const size = part.url.startsWith('file:') && part.filename
                ? sizes.get(fileUrlPath(part.url) ?? '')
                : part.mime?.startsWith('video/') || isNote(part) ? attachmentByteSize(part.url) : undefined;
            return size === undefined ? part : { ...part, size };
        });
};
