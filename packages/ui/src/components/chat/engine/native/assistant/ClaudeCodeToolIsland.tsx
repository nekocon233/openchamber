import React from 'react';
import type { ToolPart as ToolPartType } from '@/lib/opencode/model';
import { isToolExpandedInCache, readExpandedToolsCache, writeExpandedToolsCache } from '../../../message/expandedToolsCache';
import ToolPart from '../../../message/parts/ToolPart';
import type { ToolPopupContent } from '../../../message/types';

export function ClaudeCodeToolIsland({
    part,
    isMobile,
    alwaysShowActions,
    onShowPopup,
}: {
    part: ToolPartType;
    isMobile: boolean;
    alwaysShowActions: boolean;
    onShowPopup: (content: ToolPopupContent) => void;
}) {
    const [expanded, setExpanded] = React.useState(() => isToolExpandedInCache(part.messageID, part.id));
    React.useEffect(() => {
        setExpanded(isToolExpandedInCache(part.messageID, part.id));
    }, [part.id, part.messageID]);
    const handleToggle = React.useCallback(() => {
        setExpanded((previous) => {
            const next = !previous;
            const stored = readExpandedToolsCache(part.messageID);
            if (next) stored.add(part.id);
            else stored.delete(part.id);
            writeExpandedToolsCache(part.messageID, stored);
            return next;
        });
    }, [part.id, part.messageID]);
    return (
        <ToolPart
            part={part}
            isExpanded={expanded}
            onToggle={handleToggle}
            isMobile={isMobile}
            alwaysShowActions={alwaysShowActions}
            onShowPopup={onShowPopup}
            animateTailText={false}
        />
    );
}
