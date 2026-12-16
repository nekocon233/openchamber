import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createProjectContextRuntime } from '../project-context/runtime.js';
import { migrateProjectKnowledge } from '../project-context/migration.js';
import { KNOWLEDGE_CHANGE_ID } from '../project-context/contracts.js';
import { createProjectIdFromPath } from '../projects/project-id.js';
import { createAgentMemoryRuntime } from '../agent-memory/runtime.js';
import { createNodeProjectIdentityRuntime } from './index.js';
import type { IdentityProject, ProjectIdentityRuntime } from './runtime.js';

interface ProjectStorage {
  projectIdentityRuntime: ProjectIdentityRuntime;
  projectConfigRuntime: ReturnType<typeof createProjectConfigRuntime>;
  projectContextRuntime: ReturnType<typeof createProjectContextRuntime>;
  agentMemoryRuntime: ReturnType<typeof createAgentMemoryRuntime>;
  storageIdOf: (projectId: string) => string;
  projectIdsSharingStorage: (projectId: string) => string[];
  startProjectIdentities: (readProjects: () => Promise<IdentityProject[]>) => Promise<void>;
}

export const composeProjectStorage = ({ dataDir, projectsDirPath, onContextChanged, knowledgeOwnerPaths, adoptEnvironment }: {
  dataDir: string;
  projectsDirPath: string;
  onContextChanged: (projectId: string) => void;
  knowledgeOwnerPaths: () => Promise<string[]>;
  adoptEnvironment: (source: string, target: string) => Promise<void>;
}): ProjectStorage => {
  const projectIdentityRuntime = createNodeProjectIdentityRuntime({
    registryFilePath: path.join(dataDir, 'project-identities.json'),
    projectsDirPath,
    adopters: [
      ({ projectId, source, target }) => projectConfigRuntime.adoptPersonalSetup({ projectID: projectId, sourceStorageID: source, targetStorageID: target }),
      async () => {},
      ({ source, target }) => agentMemoryRuntime.adoptProjectMemory(source, target),
      ({ source, target }) => adoptEnvironment(source, target),
    ],
  });
  const storageIdOf = (projectId: string) => projectIdentityRuntime.storageIdOf(projectId);
  const projectIdsSharingStorage = (projectId: string) => {
    const sharing = projectIdentityRuntime.projectIdsWithIdentity(storageIdOf(projectId));
    return sharing.includes(projectId) ? sharing : [projectId, ...sharing];
  };

  const projectConfigRuntime = createProjectConfigRuntime({ fsPromises, path, projectsDirPath, storageIdOf });
  const knowledgeDirPath = path.join(dataDir, 'knowledge');
  const announceKnowledgeChange = () => {
    onContextChanged(KNOWLEDGE_CHANGE_ID);
    void knowledgeOwnerPaths().then((paths) => {
      for (const directory of paths) onContextChanged(createProjectIdFromPath(directory));
    }, () => {});
  };
  const projectContextRuntime = createProjectContextRuntime({ fsPromises, path, knowledgeDirPath, onChanged: announceKnowledgeChange });
  const agentMemoryRuntime = createAgentMemoryRuntime({ fsPromises, path, projectsDirPath, userConfigRoot: dataDir, storageIdOf });

  const migrateKnowledge = () => migrateProjectKnowledge({
    fsPromises, path, projectsDirPath, knowledgeDirPath,
    projectIdsOf: (storageId) => projectIdentityRuntime.projectIdsWithIdentity(storageId),
    resolveNotesTodosFile: (projectId) => projectConfigRuntime.resolveNotesTodosFile(projectId),
    resolveSharedPlansDir: (projectId) => projectConfigRuntime.resolveSharedPlansDir(projectId),
    warn: (message) => console.warn(`[knowledge] ${message}`),
  }).catch((error) => {
    console.warn('[knowledge] Migrating project knowledge failed:', error instanceof Error ? error.message : error);
  });

  const startProjectIdentities = async (readProjects: () => Promise<IdentityProject[]>) => {
    try {
      await projectIdentityRuntime.load();
      await migrateKnowledge();
      await projectIdentityRuntime.reconcile(await readProjects());
    } catch (error) {
      console.warn('[project-identity] Startup reconciliation failed:', error instanceof Error ? error.message : error);
    }
  };

  return {
    projectIdentityRuntime, projectConfigRuntime, projectContextRuntime, agentMemoryRuntime,
    storageIdOf, projectIdsSharingStorage, startProjectIdentities,
  };
};
