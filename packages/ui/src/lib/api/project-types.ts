import type { DesktopSettings } from '@/lib/settings/registry';

export interface ProjectEntry {
  membershipVersion?: number;
  id: string;
  path: string;
  label?: string;
  labelSource?: 'auto' | 'manual';
  icon?: string | null;
  iconImage?: {
    mime: string;
    updatedAt: number;
    source: 'custom' | 'auto';
  } | null;
  iconBackground?: string | null;
  color?: string | null;
  defaultAgent?: string;
  defaultModel?: string;
  defaultAgentCombinationId?: string;
  defaultVariant?: string;
  addedAt?: number;
  lastOpenedAt?: number;
  sidebarCollapsed?: boolean;
}

export type SettingsUpdatePayload = Partial<DesktopSettings> & {
  removedProjectIds?: string[];
  projectAdditions?: Record<string, number>;
  projectRemovals?: Record<string, number>;
};
