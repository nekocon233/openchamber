import React from 'react';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import type { PanelProject } from '@/hooks/usePanelProjects';
import { useWorkspaceListReturn } from '@/hooks/useWorkspaceListReturn';
import { WorkspaceProjectGroupHeading } from './WorkspacePanelChrome';

export type WorkspaceProjectDetail = {
  isOpen: boolean;
  host: HTMLDivElement | null;
  rememberOpener: () => void;
  close: () => void;
};

export function WorkspaceProjectGroups({
  projects, currentId, reveal, visible, searching, toolbar, listLabel, scrollOwner, includesProject, detailProjectId, onCloseDetail,
  projectHeadings = true, keepListProjectsMounted = false, notice, children,
}: {
  projects: readonly PanelProject[];
  currentId: string | null;
  reveal?: { projectId: string; request: object };
  visible: boolean;
  searching: boolean;
  toolbar: React.ReactNode;
  listLabel: string;
  scrollOwner: string | null;
  includesProject?: (project: PanelProject) => boolean;
  detailProjectId: string | null;
  onCloseDetail: (projectId: string) => void;
  projectHeadings?: boolean;
  keepListProjectsMounted?: boolean;
  notice?: React.ReactNode;
  children: (project: PanelProject, visible: boolean, detail: WorkspaceProjectDetail, listVisible: boolean) => React.ReactNode;
}) {
  const [choices, setChoices] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [searchChoices, setSearchChoices] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [seenRequest, setSeenRequest] = React.useState<object | null>(null);
  const [detailHost, setDetailHost] = React.useState<HTMLDivElement | null>(null);
  const detailProject = projects.find(project => project.id === detailProjectId);
  const listVisible = visible && !detailProject;
  const readList = listVisible && keepListProjectsMounted;
  const { scrollRef, listRef, rememberOpener, restoreFocus } = useWorkspaceListReturn(scrollOwner, listVisible);

  if (!searching && searchChoices.size > 0) setSearchChoices(new Map());
  if (reveal && reveal.request !== seenRequest) {
    setSeenRequest(reveal.request);
    setChoices(previous => new Map(previous).set(reveal.projectId, true));
    if (searching) setSearchChoices(previous => new Map(previous).set(reveal.projectId, true));
  }

  return (
    <>
      <div ref={listRef} hidden={!listVisible} className={listVisible ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        {toolbar}
        <ScrollableOverlay ref={scrollRef} outerClassName="min-h-0 flex-1" disableHorizontal useScrollShadow>
          {notice}
          <div role="list" aria-label={listLabel} className="flex flex-col gap-1 p-1.5">
            {projects.map(project => {
              const listed = includesProject?.(project) ?? true;
              const expanded = !projectHeadings || (searching ? searchChoices.get(project.id) ?? true : choices.get(project.id) ?? project.id === currentId);
              const isOpen = detailProject?.id === project.id;
              const requested = reveal?.projectId === project.id;
              const active = visible && (isOpen || requested || (listVisible && listed && expanded));
              const detail: WorkspaceProjectDetail = {
                isOpen,
                host: detailHost,
                rememberOpener,
                close: () => {
                  if (!isOpen) return;
                  if (!searching && !expanded) setChoices(previous => new Map(previous).set(project.id, true));
                  restoreFocus();
                  onCloseDetail(project.id);
                },
              };
              return (
                <section role={projectHeadings ? 'listitem' : 'presentation'} hidden={!listed}
                  className={listed ? (projectHeadings ? 'mt-2 first:mt-0' : 'contents') : 'hidden'}
                  key={project.path} data-workspace-project-group={projectHeadings ? project.id : undefined}>
                  {projectHeadings && listed ? <WorkspaceProjectGroupHeading label={project.label} expanded={expanded}
                    onToggle={() => (searching ? setSearchChoices : setChoices)(previous => new Map(previous).set(project.id, !expanded))} /> : null}
                  {readList || isOpen || requested || choices.has(project.id) || searchChoices.has(project.id) || (listed && expanded) ? (
                    <React.Activity mode={active || readList ? 'visible' : 'hidden'}>
                      {children(project, active, detail, listVisible)}
                    </React.Activity>
                  ) : null}
                </section>
              );
            })}
          </div>
        </ScrollableOverlay>
      </div>
      <div ref={setDetailHost} data-workspace-panel-detail={detailProject?.id}
        hidden={!visible || !detailProject} className={visible && detailProject ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} />
    </>
  );
}
