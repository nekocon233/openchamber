import React, { type ComponentProps } from 'react';
import { usePlanExpansion } from '../planExpansion';
import ToolPart from './ToolPart';

type Props = Omit<ComponentProps<typeof ToolPart>, 'isExpanded' | 'onToggle'> & {
    callID: string;
    defaultExpanded: boolean;
};

/** The plan has one disclosure owner even when its visible representation changes. */
export function PlanToolPart({ callID, defaultExpanded, ...props }: Props) {
    const { expanded, toggle } = usePlanExpansion(props.part.sessionID, props.part.messageID, callID, defaultExpanded);
    return <ToolPart {...props} isExpanded={expanded} onToggle={toggle} />;
}
