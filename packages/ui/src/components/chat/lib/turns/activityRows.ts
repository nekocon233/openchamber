import { createContext } from 'react';

import type { Part, ToolPart } from '@/lib/opencode/model';
import { readSessionNoticePart } from '@/lib/opencode/session-notices';
import { isShownInPlace } from '@/lib/opencode/tools';
import { isEmptyTextPart } from '../../message/partUtils';
import { showsWithFileChangesOnly } from '../../message/parts/toolRenderUtils';


export const isToolRunning = (status: string | undefined): boolean => (
    status === 'pending' || status === 'running' || status === 'started'
);

export const isToolRowShown = (toolPart: ToolPart): boolean => {
    const { state } = toolPart;
    if (isToolRunning(state.status)) return true;
    if (state.status !== 'completed' && state.status !== 'error') return false;
    return state.time.end >= state.time.start;
};
export const isActivityRowPart = (part: Part, fileChangesOnly: boolean, hideFileOperations = false): boolean => {
    if (part.type === 'tool') {
        return isToolRowShown(part) && (!fileChangesOnly || showsWithFileChangesOnly(part, { hideFileOperations })
            || isShownInPlace(part.tool, part.state) || Boolean(readSessionNoticePart(part)));
    }
    if (part.type === 'text') return !isEmptyTextPart(part);
    return part.type === 'reasoning';
};

export const ActivityRowSkipContext = createContext<{ messageId: string; rows: number } | null>(null);
