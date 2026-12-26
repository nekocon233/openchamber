import { LeaveWorkStatusContext } from '@/components/chat/work-status/leaveWorkStatus';
import React from 'react';

import { WorkStatusPanel } from '@/components/chat/work-status/WorkStatusPanel';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { useI18n } from '@/lib/i18n';
import { useSessionUIStore } from '@/sync/session-ui-store';

/**
 * The mobile host for work status. The same sections render in a bottom sheet,
 * which owns scrolling and animation independently of the desktop dropdown.
 */
export const MobileWorkStatusSheet: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { t } = useI18n();
  const [sectionControlsHost, setSectionControlsHost] = React.useState<HTMLDivElement | null>(null);
  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const effectiveDirectory = useEffectiveDirectory() ?? null;
  const draft = useSessionUIStore((state) => state.newSessionDraft);
  const isManagedChat = draft?.open ? draft.target === 'chat' : isChatDirectoryPath(effectiveDirectory);

  return (
    <MobileOverlayPanel
      open={open}
      title={t('mobile.header.metadata.workStatus')}
      onClose={onClose}
      contentMaxHeightClassName="max-h-none"
      headerActions={<div ref={setSectionControlsHost} className="flex items-center" />}
    >
      <ErrorBoundary>
        <LeaveWorkStatusContext.Provider value={onClose}>
          <WorkStatusPanel
            sessionId={currentSessionId ?? null}
            directory={isManagedChat ? null : effectiveDirectory}
            repositoryEnabled={!isManagedChat}
            visible={open}
            presentation="sheet"
            sectionControlsHost={sectionControlsHost}
            prewarmPrStatus
          />
        </LeaveWorkStatusContext.Provider>
      </ErrorBoundary>
    </MobileOverlayPanel>
  );
};
