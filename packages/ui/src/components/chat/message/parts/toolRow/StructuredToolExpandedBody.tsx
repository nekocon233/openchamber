import React from 'react';
import { z } from 'zod';

import { useI18n } from '@/lib/i18n';
import type { Metadata, ToolInput, ToolPart } from '@/lib/opencode/model';
import { normalizeToolName } from '@/lib/opencode/tools';
import type { ToolPopupContent } from '../../types';
import { GeneratedImages } from '../GeneratedImages';
import { ToolScrollableSection } from './ToolScrollableSection';
import {
    ManageTaskExpandedBody,
    TaskCreateExpandedBody,
    TaskStopExpandedBody,
    TaskUpdateExpandedBody,
} from './TaskAndChecklistViews';
import {
    MonitorExpandedBody,
    PushNotificationExpandedBody,
    ScheduleExpandedBody,
    SendMessageExpandedBody,
} from './CoordinationToolViews';
import {
    isManageTaskTool,
    isTaskCreateTool,
    isTaskStopTool,
    isTaskUpdateTool,
    parseManageTask,
    parseTaskCreate,
    parseTaskStop,
    parseTaskUpdate,
} from './taskAndChecklistModel';
import {
    isMonitorTool,
    isPushNotificationTool,
    isScheduleTool,
    isSendMessageTool,
    parseMonitorCall,
    parsePushNotificationCall,
    parseScheduleCall,
    parseSendMessageCall,
} from './coordinationToolModel';

const imageViewInputSchema = z.object({
    filePath: z.string().trim().min(1),
});

export const NativeImageViewExpanded: React.FC<{
    part: ToolPart;
    input: ToolInput | undefined;
    metadata: Metadata | undefined;
    completed: boolean;
    onShowPopup?: (content: ToolPopupContent) => void;
}> = ({ part, input, metadata, completed, onShowPopup }) => {
    if (!completed || metadata?.nativeImageView !== true) return null;
    const parsed = imageViewInputSchema.safeParse(input);
    if (!parsed.success) return null;
    return <GeneratedImages part={part} paths={[parsed.data.filePath]} onShowPopup={onShowPopup} />;
};

export const StructuredToolExpandedBody: React.FC<{
    tool: string;
    input: ToolInput | undefined;
    metadata: Metadata | undefined;
    output: string;
    rawOutput: string;
    error?: string;
    resolvedTaskSubject?: string;
    onShowPopup?: (content: ToolPopupContent) => void;
}> = ({ tool, input, metadata, output, rawOutput, error, resolvedTaskSubject, onShowPopup }) => {
    const { t } = useI18n();
    const normalizedTool = normalizeToolName(tool);
    let body: React.ReactNode = null;
    if (isTaskCreateTool(normalizedTool)) {
        body = <TaskCreateExpandedBody parsed={parseTaskCreate(input, metadata, rawOutput)} />;
    } else if (isTaskUpdateTool(normalizedTool)) {
        body = <TaskUpdateExpandedBody parsed={parseTaskUpdate(input, metadata)} resolvedSubject={resolvedTaskSubject} />;
    } else if (isTaskStopTool(normalizedTool)) {
        body = <TaskStopExpandedBody parsed={parseTaskStop(input, metadata, rawOutput)} />;
    } else if (isManageTaskTool(normalizedTool)) {
        body = <ManageTaskExpandedBody parsed={parseManageTask(input)} output={rawOutput} />;
    } else if (isMonitorTool(normalizedTool)) {
        body = <MonitorExpandedBody parsed={parseMonitorCall(input)} output={output} />;
    } else if (isScheduleTool(normalizedTool)) {
        body = <ScheduleExpandedBody parsed={parseScheduleCall(input, rawOutput)} output={rawOutput} />;
    } else if (isSendMessageTool(normalizedTool)) {
        body = <SendMessageExpandedBody parsed={parseSendMessageCall(input)} output={rawOutput} onShowPopup={onShowPopup} />;
    } else if (isPushNotificationTool(normalizedTool)) {
        body = <PushNotificationExpandedBody parsed={parsePushNotificationCall(input)} />;
    }
    if (!body) return null;
    return (
        <>
            <ToolScrollableSection maxHeightClass="max-h-[46vh]">{body}</ToolScrollableSection>
            {error ? (
                <div>
                    <div className="typography-meta font-medium text-muted-foreground mb-1">{t('chat.toolPart.error')}</div>
                    <div
                        className="typography-meta p-2 rounded-xl"
                        style={{ backgroundColor: 'var(--status-error-background)', color: 'var(--status-error)' }}
                    >
                        {error}
                    </div>
                </div>
            ) : null}
        </>
    );
};
