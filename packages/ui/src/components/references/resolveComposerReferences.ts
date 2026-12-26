
import type { ComposerReference, ComposerReferenceAuthor } from '@/components/chat/composer/composerReferences';
import type {
    ChangeRequestContext,
    SourceControlAPI,
    SourceControlReadContext,
    TrackerItem,
} from '@/lib/api/types';
import type { RepositoryUrlResolver } from '@/lib/source-control/repositoryUrlMatcher';
import { watchTrackerDisconnects } from '@/stores/useTrackerAuthStore';

import { referencePickerItemKey, type ReferencePickerSelection } from './referencePickerItems';

export type ReferenceResolveDeps = {
    sourceControl: Pick<SourceControlAPI, 'issueGet' | 'issueComments' | 'changeRequestContext' | 'referenceDetail'>;
    context: SourceControlReadContext | null;
    contextOf?: (directory: string) => SourceControlReadContext | null;
    readTrackerDetail: (provider: string, itemId: string, instance?: string) => Promise<TrackerItem>;
    trackerName: (provider: string) => string;
};

export type ResolvedReferences = {
    references: ComposerReference[];
    failures: Array<{ key: string; label: string; error: string }>;
};

const buildChangeRequestContextText = (payload: ChangeRequestContext) => {
    const context = payload.diff
        ? {
            ...payload,
            files: payload.files.map(({ patch: _patch, ...file }) => file),
        }
        : payload;
    return `Source control change request context (JSON)\n${JSON.stringify(context, null, 2)}`;
};

const selectionLabel = (selection: ReferencePickerSelection): string => (
    selection.source === 'tracker' ? selection.item.identifier : `#${selection.reference.number}`
);

type RepositoryProject = { owner: string; name: string };

async function readTrackerItem(deps: ReferenceResolveDeps, provider: string, itemId: string, instance?: string): Promise<ComposerReference> {
    const item = await deps.readTrackerDetail(provider, itemId, instance);
    const login = item.assignee?.name;
    const site = item.instance;
    const reference: Extract<ComposerReference, { kind: 'tracker-item' }> = {
        kind: 'tracker-item',
        provider,
        identifier: item.identifier,
        title: item.title,
        url: item.url,
        contextText: '',
        author: login ? { login, avatarUrl: item.assignee?.avatarUrl || undefined } : undefined,
    };
    if (site) reference.instance = site;
    return reference;
}

async function readIssue(
    deps: ReferenceResolveDeps,
    context: SourceControlReadContext,
    project: RepositoryProject,
    number: number,
    author: ComposerReferenceAuthor | undefined,
): Promise<ComposerReference> {
    const issue = await deps.sourceControl.issueGet(context, number, project);
    if (!issue) throw new Error('Issue not found');
    return {
        kind: 'repository-issue',
        provider: issue.provider,
        number: issue.number,
        title: issue.title,
        url: issue.url,
        contextText: '',
        author: author ?? (issue.author ? { login: issue.author.username, avatarUrl: issue.author.avatarUrl } : undefined),
    };
}

async function readChangeRequest(
    deps: ReferenceResolveDeps,
    context: SourceControlReadContext,
    project: RepositoryProject,
    number: number,
    includeDiff: boolean,
    author: ComposerReferenceAuthor | undefined,
): Promise<ComposerReference> {
    const changeRequestContext = await deps.sourceControl.changeRequestContext(context, number, {
        includeDiff,
        includeCIDetails: false,
        project,
    });
    const changeRequest = changeRequestContext.changeRequest;
    if (!changeRequest) throw new Error('Pull request not found');
    return {
        kind: 'change-request',
        provider: changeRequest.provider,
        number: changeRequest.number,
        title: changeRequest.title,
        url: changeRequest.url,
        head: changeRequest.head,
        base: changeRequest.base,
        includeDiff,
        contextText: includeDiff ? buildChangeRequestContextText(changeRequestContext) : '',
        author: author ?? (changeRequest.author ? { login: changeRequest.author.username, avatarUrl: changeRequest.author.avatarUrl } : undefined),
    };
}

async function resolveOne(selection: ReferencePickerSelection, deps: ReferenceResolveDeps): Promise<ComposerReference> {
    if (selection.source === 'tracker') return readTrackerItem(deps, selection.provider, selection.item.id, selection.item.instance);

    const { sourceControl } = deps;
    const context = selection.directory && deps.contextOf ? deps.contextOf(selection.directory) : deps.context;
    if (!context) throw new Error('The repository is not available here');
    const { reference } = selection;
    const project = { owner: reference.sourceRepo.owner, name: reference.sourceRepo.repo };
    const author = reference.author ? { login: reference.author.login, avatarUrl: reference.author.avatarUrl } : undefined;

    if (reference.kind === 'discussion') {
        const result = await sourceControl.referenceDetail(context, {
            owner: reference.sourceRepo.owner, repo: reference.sourceRepo.repo, number: reference.number, kind: 'discussion',
        });
        if (!result.connected) throw new Error(`${context.provider} is not connected`);
        if (!result.detail) throw new Error('Discussion not found');
        return {
            kind: 'repository-discussion',
            provider: reference.provider ?? context.provider,
            number: reference.number,
            title: reference.title,
            url: reference.url,
            contextText: '',
            author,
        };
    }

    if (reference.kind === 'issue') return readIssue(deps, context, project, reference.number, author);
    return readChangeRequest(deps, context, project, reference.number, selection.includeDiff, author);
}

export type ReferenceLinkTarget =
    | { source: 'repository'; provider: string; instance: string; owner: string; repo: string; kind: 'issue' | 'pull'; number: number }
    | ({ source: 'repository-url' } & RepositoryUrlResolver)
    | { source: 'tracker'; provider: string; identifier: string; instance?: string };

export async function resolveReferenceLink(target: ReferenceLinkTarget, deps: ReferenceResolveDeps): Promise<ComposerReference | null> {
    if (target.source === 'tracker') return readTrackerItem(deps, target.provider, target.identifier, target.instance);
    const { context } = deps;
    if (!context || context.provider !== target.provider || context.instance !== target.instance) {
        throw new Error('The repository is not available here');
    }
    if (target.source === 'repository-url') {
        const item = await target.resolve();
        if (!item || item.kind !== 'pull') return null;
        return resolveReferenceLink({ source: 'repository', ...item, kind: item.kind }, deps);
    }
    const project = { owner: target.owner, name: target.repo };
    const read = (through: SourceControlReadContext) => (target.kind === 'issue'
        ? readIssue(deps, through, project, target.number, undefined)
        : readChangeRequest(deps, through, project, target.number, false, undefined));
    try {
        return await read(context);
    } catch {
        return read({ ...context, linked: true });
    }
}

export async function resolveComposerReferences(
    selections: readonly ReferencePickerSelection[],
    deps: ReferenceResolveDeps,
): Promise<ResolvedReferences> {
    const { obsolete, stop } = watchTrackerDisconnects(selections.flatMap((selection) => (
        selection.source === 'tracker'
            ? [{ key: referencePickerItemKey(selection), provider: selection.provider, instance: selection.item.instance }]
            : []
    )));
    const outcomes = await Promise.all(selections.map(async (selection) => {
        try {
            return { selection, reference: await resolveOne(selection, deps), error: null };
        } catch (error) {
            return { selection, reference: null, error: error instanceof Error ? error.message : String(error) };
        }
    }));
    stop();
    const result: ResolvedReferences = { references: [], failures: [] };
    for (const outcome of outcomes) {
        const { selection } = outcome;
        if (selection.source === 'tracker' && obsolete.has(referencePickerItemKey(selection))) {
            result.failures.push({
                key: referencePickerItemKey(selection),
                label: selectionLabel(selection),
                error: `${deps.trackerName(selection.provider)} is not connected`,
            });
        } else if (outcome.reference) {
            result.references.push(outcome.reference);
        } else {
            result.failures.push({
                key: referencePickerItemKey(selection),
                label: selectionLabel(selection),
                error: outcome.error ?? '',
            });
        }
    }
    return result;
}
