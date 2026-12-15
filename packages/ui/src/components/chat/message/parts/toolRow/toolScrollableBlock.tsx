import type React from 'react';
import { ToolScrollableSection } from './ToolScrollableSection';

export const renderScrollableBlock = (
    content: React.ReactNode,
    options?: { maxHeightClass?: string; className?: string; disableHorizontal?: boolean; outerClassName?: string; followKey?: string }
) => (
    <ToolScrollableSection
        maxHeightClass={options?.maxHeightClass}
        className={options?.className}
        disableHorizontal={options?.disableHorizontal}
        outerClassName={options?.outerClassName}
        followKey={options?.followKey}
    >
        {content}
    </ToolScrollableSection>
);
