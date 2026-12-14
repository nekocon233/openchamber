import React from 'react';
import {
    SettingsSection,
    SettingsCheckboxRow,
    SETTINGS_OPTION_STACK_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { updateDesktopSettings } from '@/lib/persistence';
import { useUIStore } from '@/stores/useUIStore';

export const TranscriptDisplaySettings: React.FC = () => {
    const { t } = useI18n();
    const conciseTranscript = useUIStore((state) => state.conciseTranscript);
    const setConciseTranscript = useUIStore((state) => state.setConciseTranscript);
    const transcriptFileChangesOnly = useUIStore((state) => state.transcriptFileChangesOnly);
    const setTranscriptFileChangesOnly = useUIStore((state) => state.setTranscriptFileChangesOnly);
    const transcriptHideFileOperations = useUIStore((state) => state.transcriptHideFileOperations);
    const setTranscriptHideFileOperations = useUIStore((state) => state.setTranscriptHideFileOperations);

    const handleConciseTranscriptChange = React.useCallback((enabled: boolean) => {
        setConciseTranscript(enabled);
        void updateDesktopSettings({ conciseTranscript: enabled });
    }, [setConciseTranscript]);

    const handleTranscriptFileChangesOnlyChange = React.useCallback((enabled: boolean) => {
        setTranscriptFileChangesOnly(enabled);
        void updateDesktopSettings({ transcriptFileChangesOnly: enabled });
    }, [setTranscriptFileChangesOnly]);

    const handleTranscriptHideFileOperationsChange = React.useCallback((enabled: boolean) => {
        setTranscriptHideFileOperations(enabled);
        void updateDesktopSettings({ transcriptHideFileOperations: enabled });
    }, [setTranscriptHideFileOperations]);

    return (
        <SettingsSection contentClassName={SETTINGS_OPTION_STACK_CLASS}>
            <SettingsCheckboxRow
                checked={conciseTranscript}
                onChange={handleConciseTranscriptChange}
                label={t('settings.openchamber.visual.field.conciseTranscript')}
                ariaLabel={t('settings.openchamber.visual.field.conciseTranscriptAria')}
                info={t('settings.openchamber.visual.field.conciseTranscriptInfo')}
                settingsItem="chat.concise-transcript"
            />
            <SettingsCheckboxRow
                checked={transcriptFileChangesOnly}
                onChange={handleTranscriptFileChangesOnlyChange}
                disabled={!conciseTranscript}
                label={t('settings.openchamber.visual.field.transcriptFileChangesOnly')}
                ariaLabel={t('settings.openchamber.visual.field.transcriptFileChangesOnlyAria')}
                info={t('settings.openchamber.visual.field.transcriptFileChangesOnlyInfo')}
                settingsItem="chat.transcript-file-changes-only"
            />
            <SettingsCheckboxRow
                checked={transcriptHideFileOperations}
                onChange={handleTranscriptHideFileOperationsChange}
                disabled={!conciseTranscript || !transcriptFileChangesOnly}
                className="ps-6"
                label={t('settings.openchamber.visual.field.transcriptHideFileOperations')}
                ariaLabel={t('settings.openchamber.visual.field.transcriptHideFileOperationsAria')}
                info={t('settings.openchamber.visual.field.transcriptHideFileOperationsInfo')}
                settingsItem="chat.transcript-hide-file-operations"
            />
        </SettingsSection>
    );
};
