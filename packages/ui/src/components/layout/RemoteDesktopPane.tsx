import { createPortal } from 'react-dom';
import React from 'react';
import { useGuestFullscreen } from '@/hooks/useGuestFullscreen';
import { ContextPanelHeaderSlotProvider, ContextPanelHeaderToolbar } from './contextPanelHeaderSlot';
import { GuestHeaderControls } from './GuestHeaderControls';
import { useWorkspaceHosts } from './workspaceHosts';
import type { GuestStatusControlBinding } from '@/lib/guests/status-controls';
import { DESKTOP_GUEST_ID, DESKTOP_PANEL_MODE } from '@/lib/workspace/editorTabs';

const PluginPane = React.lazy(() => import('./PluginPane').then((module) => ({ default: module.PluginPane })));

export const RemoteDesktopPane: React.FC<{
  headerSlot: HTMLElement | null;
  active: boolean;
  showDockedFullscreen?: boolean;
  onDismiss: () => void;
}> = ({ headerSlot, active, showDockedFullscreen = true, onDismiss }) => {
  const fullscreenHeader = useWorkspaceHosts((state) => state.fullscreenHeader);
  const { isFullscreen, toggleFullscreen } = useGuestFullscreen(DESKTOP_GUEST_ID, 'panel', active);
  const [controls, setControls] = React.useState<GuestStatusControlBinding | null>(null);
  const fullscreenToggle = isFullscreen || showDockedFullscreen ? toggleFullscreen : undefined;

  const toolbarContent = (
    <GuestHeaderControls
      controls={controls}
      fullscreen={isFullscreen}
      onToggleFullscreen={fullscreenToggle}
      onClose={onDismiss}
      className={isFullscreen ? undefined : 'py-1 pe-1'}
    />
  );

  return (
    <>
      {isFullscreen ? (
        fullscreenHeader ? createPortal(toolbarContent, fullscreenHeader) : null
      ) : headerSlot && (controls || fullscreenToggle) ? (
        <ContextPanelHeaderSlotProvider value={headerSlot}>
          <ContextPanelHeaderToolbar preserveTitle>
            {toolbarContent}
          </ContextPanelHeaderToolbar>
        </ContextPanelHeaderSlotProvider>
      ) : null}
      <PluginPane mode={DESKTOP_PANEL_MODE} onStatusControls={setControls} onDismiss={onDismiss} />
    </>
  );
};
