import React from 'react';
import { useI18n } from '@/lib/i18n';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { normalizePath } from '@/lib/pathNormalization';
import type { ProjectRef } from '@/lib/projectContextApi';
import { formatDirectoryName } from '@/lib/utils';
import { useProjectsStore } from '@/stores/useProjectsStore';

export type PanelProject = ProjectRef & { label: string };

export function usePanelProjects(current: ProjectRef | null): PanelProject[] {
  const { t } = useI18n();
  const projects = useProjectsStore(state => state.projects);
  return React.useMemo(() => {
    const byPath = new Map<string, PanelProject>();
    for (const project of projects) {
      const path = normalizePath(project.path);
      if (!path || byPath.has(path)) continue;
      byPath.set(path, { id: project.id, path, label: project.label?.trim() || formatDirectoryName(path) });
    }
    const path = normalizePath(current?.path);
    if (!current || !path) return [...byPath.values()];
    const active = byPath.get(path) ?? {
      ...current,
      path,
      label: current.id === CHAT_DRAFT_PROJECT_ID ? t('sessions.sidebar.activity.chatsTitle') : formatDirectoryName(path),
    };
    byPath.delete(path);
    return [active, ...byPath.values()];
  }, [current, projects, t]);
}
