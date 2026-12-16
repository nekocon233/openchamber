import React from 'react';

import { SortableTabsStrip, type SortableTabsStripItem } from '@/components/ui/sortable-tabs-strip';
import { SettingsCheckboxRow, SettingsStackedField, SETTINGS_OPTION_STACK_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { updateDesktopSettings } from '@/lib/persistence';
import { useUIStore, type ChatTranscriptStyle } from '@/stores/useUIStore';

export const ChatTranscriptStyleField: React.FC = () => {
  const { t } = useI18n();
  const chatTranscriptStyle = useUIStore((state) => state.chatTranscriptStyle);
  const setChatTranscriptStyle = useUIStore((state) => state.setChatTranscriptStyle);
  const keepEarlierReplies = useUIStore((state) => state.keepEarlierReplies);
  const setKeepEarlierReplies = useUIStore((state) => state.setKeepEarlierReplies);
  const keepStepNotes = useUIStore((state) => state.keepStepNotes);
  const setKeepStepNotes = useUIStore((state) => state.setKeepStepNotes);
  const expandAllSteps = useUIStore((state) => state.expandAllSteps);
  const setExpandAllSteps = useUIStore((state) => state.setExpandAllSteps);
  const transcriptFileChangesOnly = useUIStore((state) => state.transcriptFileChangesOnly);
  const setTranscriptFileChangesOnly = useUIStore((state) => state.setTranscriptFileChangesOnly);
  const transcriptHideFileOperations = useUIStore((state) => state.transcriptHideFileOperations);
  const setTranscriptHideFileOperations = useUIStore((state) => state.setTranscriptHideFileOperations);
  const transcriptFoldFileEdits = useUIStore((state) => state.transcriptFoldFileEdits);
  const setTranscriptFoldFileEdits = useUIStore((state) => state.setTranscriptFoldFileEdits);
  const transcriptStyleTabs = React.useMemo<Array<SortableTabsStripItem & { id: ChatTranscriptStyle }>>(() => ([
    { id: 'openchamber', label: t('settings.openchamber.visual.option.chatTranscriptStyle.openchamber.label') },
    { id: 'claude-code', label: t('settings.openchamber.visual.option.chatTranscriptStyle.claudeCode.label') },
  ]), [t]);

  return (
    <div className="space-y-3">
      <SettingsStackedField
        label={t('settings.openchamber.visual.field.chatTranscriptStyle')}
        info={t('settings.openchamber.visual.field.chatTranscriptStyleInfo')}
        settingsItem="chat.transcript-style"
      >
        <SortableTabsStrip
          items={transcriptStyleTabs}
          activeId={chatTranscriptStyle}
          onSelect={(id) => {
            const next = transcriptStyleTabs.find((item) => item.id === id);
            if (!next) return;
            setChatTranscriptStyle(next.id);
            void updateDesktopSettings({ chatTranscriptStyle: next.id });
          }}
          layoutMode="fit"
          variant="active-pill"
          pillSize="form"
          className="h-8 w-full"
        />
      </SettingsStackedField>
      {chatTranscriptStyle === 'openchamber' ? (
        <div className={SETTINGS_OPTION_STACK_CLASS}>
          <SettingsCheckboxRow
            checked={keepEarlierReplies}
            onChange={(enabled) => {
              setKeepEarlierReplies(enabled);
              void updateDesktopSettings({ keepEarlierReplies: enabled });
            }}
            label={t('settings.openchamber.visual.field.keepEarlierReplies')}
            ariaLabel={t('settings.openchamber.visual.field.keepEarlierReplies')}
            info={t('settings.openchamber.visual.field.keepEarlierRepliesInfo')}
            settingsItem="chat.keep-earlier-replies"
          />
          <SettingsCheckboxRow
            checked={keepStepNotes}
            onChange={(enabled) => {
              setKeepStepNotes(enabled);
              void updateDesktopSettings({ keepStepNotes: enabled });
            }}
            label={t('settings.openchamber.visual.field.keepStepNotes')}
            ariaLabel={t('settings.openchamber.visual.field.keepStepNotes')}
            info={t('settings.openchamber.visual.field.keepStepNotesInfo')}
            settingsItem="chat.keep-step-notes"
          />
          <SettingsCheckboxRow
            checked={expandAllSteps}
            onChange={(enabled) => {
              setExpandAllSteps(enabled);
              void updateDesktopSettings({ expandAllSteps: enabled });
            }}
            label={t('settings.openchamber.visual.field.expandAllSteps')}
            ariaLabel={t('settings.openchamber.visual.field.expandAllSteps')}
            info={t('settings.openchamber.visual.field.expandAllStepsInfo')}
            settingsItem="chat.expand-all-steps"
          />
        </div>
      ) : (
        <div className={SETTINGS_OPTION_STACK_CLASS}>
          <SettingsCheckboxRow
            checked={transcriptFileChangesOnly}
            onChange={(enabled) => {
              setTranscriptFileChangesOnly(enabled);
              void updateDesktopSettings({ transcriptFileChangesOnly: enabled });
            }}
            label={t('settings.openchamber.visual.field.transcriptFileChangesOnly')}
            ariaLabel={t('settings.openchamber.visual.field.transcriptFileChangesOnlyAria')}
            info={t('settings.openchamber.visual.field.transcriptFileChangesOnlyInfo')}
            settingsItem="chat.transcript-file-changes-only"
          />
          <SettingsCheckboxRow
            checked={transcriptHideFileOperations}
            onChange={(enabled) => {
              setTranscriptHideFileOperations(enabled);
              void updateDesktopSettings({ transcriptHideFileOperations: enabled });
            }}
            disabled={!transcriptFileChangesOnly}
            label={t('settings.openchamber.visual.field.transcriptHideFileOperations')}
            ariaLabel={t('settings.openchamber.visual.field.transcriptHideFileOperationsAria')}
            info={t('settings.openchamber.visual.field.transcriptHideFileOperationsInfo')}
            settingsItem="chat.transcript-hide-file-operations"
          />
          <SettingsCheckboxRow
            checked={transcriptFoldFileEdits}
            onChange={(enabled) => {
              setTranscriptFoldFileEdits(enabled);
              void updateDesktopSettings({ transcriptFoldFileEdits: enabled });
            }}
            label={t('settings.openchamber.visual.field.transcriptFoldFileEdits')}
            ariaLabel={t('settings.openchamber.visual.field.transcriptFoldFileEditsAria')}
            info={t('settings.openchamber.visual.field.transcriptFoldFileEditsInfo')}
            settingsItem="chat.transcript-fold-file-edits"
          />
        </div>
      )}
    </div>
  );
};
