import type { RepositoryReference, RepositoryReferenceKind } from '@/lib/api/types';
import type { RepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { DEFAULT_REPOSITORY_FILTER } from '@/components/references/referencePickerItems';
import { useRepositoryAcrossReferenceList, useRepositoryReadContext, useRepositoryReferenceList } from '@/components/references/referenceSources';
import { useLinkRepository } from './boardRepository';
import { isSameRepositoryItemLink } from './openTrackerItem';

const NO_REPOSITORIES: readonly string[] = [];

export function useBoardPinnedRepositoryLink({ repositoryTab, projectRoot, pinnedLink, directory, allRepositories, urls }: {
    repositoryTab: boolean;
    projectRoot: string | null;
    pinnedLink: { url: string; kind: RepositoryReferenceKind } | null;
    directory: string | null;
    allRepositories: readonly string[] | null;
    urls: RepositoryUrlMatcher;
}) {
    const pinnedLinkFolder = useLinkRepository(projectRoot ?? '', pinnedLink?.url ?? '', {
        enabled: Boolean(projectRoot && pinnedLink && repositoryTab),
    });
    const pinnedDirectory = pinnedLink && pinnedLinkFolder.status === 'ready' ? pinnedLinkFolder.directory : directory;
    const pinnedSingle = useRepositoryReferenceList({
        enabled: repositoryTab && pinnedLink !== null && allRepositories === null && pinnedLinkFolder.status === 'ready',
        directory: pinnedDirectory,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
    });
    const pinnedAcross = useRepositoryAcrossReferenceList({
        enabled: repositoryTab && pinnedLink !== null && allRepositories !== null,
        directories: allRepositories ?? NO_REPOSITORIES,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
    });
    const pinnedLookup = allRepositories ? pinnedAcross : pinnedSingle;
    const outsideDirectory = allRepositories?.[0] ?? pinnedDirectory;
    const pinnedFolderValue = useRepositoryReadContext(pinnedLink ? outsideDirectory : null);
    const pinnedFolderContext = pinnedFolderValue && pinnedFolderValue !== 'missing' ? pinnedFolderValue : null;
    const pinnedHost = pinnedLink ? urls.match(pinnedLink.url) : null;
    const namesPinnedLink = (item: RepositoryReference) => pinnedLink !== null && isSameRepositoryItemLink(item.url, pinnedLink.url, urls);
    const pinnedAcrossItem = allRepositories ? pinnedAcross.items.find(namesPinnedLink) ?? null : null;
    const pinnedAskedItem = allRepositories ? pinnedAcrossItem : pinnedSingle.items.find(namesPinnedLink) ?? null;
    const asksOutside = repositoryTab && pinnedLink !== null && (allRepositories !== null || pinnedLinkFolder.status === 'ready')
        && !pinnedAskedItem
        && (pinnedLookup.status === 'ready' || pinnedLookup.status === 'unavailable' || (pinnedLookup.status === 'error' && !pinnedLinkFolder.owned))
        && pinnedFolderContext !== null && pinnedHost?.provider === pinnedFolderContext.provider && pinnedHost.instance === pinnedFolderContext.instance;
    const pinnedOutside = useRepositoryReferenceList({
        enabled: asksOutside,
        directory: outsideDirectory,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
        linked: true,
    });
    const pinnedOutsideItem = asksOutside ? pinnedOutside.items.find(namesPinnedLink) ?? null : null;
    return {
        folder: pinnedLinkFolder,
        lookup: pinnedLookup,
        reference: repositoryTab ? pinnedAskedItem ?? pinnedOutsideItem : null,
        directory: pinnedOutsideItem ? outsideDirectory : allRepositories ? pinnedAcrossItem?.directory : pinnedDirectory,
        followed: pinnedOutsideItem ? pinnedOutside.followed : pinnedLookup.followed,
        status: asksOutside ? pinnedOutside.status : pinnedLookup.status,
    };
}
