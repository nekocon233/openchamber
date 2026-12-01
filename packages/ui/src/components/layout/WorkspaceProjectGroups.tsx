import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useDeviceInfo } from '@/lib/device';
import type { PanelProject } from '@/hooks/usePanelProjects';

export function WorkspaceProjectGroups({ projects, currentId, reveal, visible, children }: {
  projects: readonly PanelProject[];
  currentId: string | null;
  reveal?: { projectId: string; request: object };
  visible: boolean;
  children: (project: PanelProject, visible: boolean) => React.ReactNode;
}) {
  const { isMobile } = useDeviceInfo();
  const [choices, setChoices] = React.useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [seenRequest, setSeenRequest] = React.useState<object | null>(null);
  if (reveal && reveal.request !== seenRequest) {
    setSeenRequest(reveal.request);
    setChoices(previous => new Map(previous).set(reveal.projectId, true));
  }

  return (
    <ScrollableOverlay outerClassName="h-full min-h-0 flex-1" disableHorizontal useScrollShadow>
      {projects.map(project => {
        const expanded = choices.get(project.id) ?? project.id === currentId;
        return (
          <section className="px-2 py-1" key={project.path} data-workspace-project-group={project.id}>
            <h3>
              <Button type="button" variant="ghost" size={isMobile ? 'default' : 'sm'}
                className="w-full min-w-0 justify-start gap-1.5 px-2.5 text-start"
                aria-expanded={expanded}
                onClick={() => setChoices(previous => new Map(previous).set(project.id, !expanded))}>
                <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-4 shrink-0 opacity-70" />
                <span dir="auto" title={project.label} className="truncate typography-ui-label font-medium oc-group-label oc-ui-start-align">
                  {project.label}
                </span>
              </Button>
            </h3>
            {expanded || choices.has(project.id) ? (
              <React.Activity mode={visible && expanded ? 'visible' : 'hidden'}>
                {children(project, visible && expanded)}
              </React.Activity>
            ) : null}
          </section>
        );
      })}
    </ScrollableOverlay>
  );
}
