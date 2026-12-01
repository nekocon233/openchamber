import { getDefaultContextZone, getZoneView, resolveZoneActiveTab, zoneOfMode } from '@/lib/workspace/zones';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';

export function dismissSubmittedPullRequest(directory: string, tabId = 'pr') {
    const workspace = normalizeContextPanelDirectoryKey(directory);
    const ui = useUIStore.getState();
    const panel = ui.contextPanelByDirectory[workspace];
    const tab = panel?.tabs.find(candidate => candidate.id === tabId && candidate.mode === 'pr');
    if (!panel || !tab || (tab.targetPath && !tab.returnToChat)) return;

    const defaultZone = getDefaultContextZone(ui.workspaceLayout);
    const zone = zoneOfMode(ui.contextSurfaceZones, tab.mode, defaultZone);
    if (getZoneView(panel, zone).isOpen && resolveZoneActiveTab(panel, ui.contextSurfaceZones, zone, defaultZone)?.id === tab.id) {
        ui.closeContextZone(workspace, zone);
    }
    if (tab.targetPath) ui.closeContextPanelTab(workspace, tab.id);
}
