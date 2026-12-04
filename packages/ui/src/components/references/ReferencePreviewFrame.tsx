import * as React from 'react';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useWorkspaceChildKey, useWorkspaceScroll } from '@/hooks/useWorkspaceViewState';
import { cn } from '@/lib/utils';
import { PreviewApprovalSlot } from './previewApprovalSlot';
import { useReferenceImagePreview } from './useReferenceImagePreview';

const ZOOMABLE_IMAGE_CLASS = '[&_[data-markdown-content]_img:not(a_img):not([aria-hidden=true])]:cursor-zoom-in';

export const ReferencePreviewFrame: React.FC<{
    pinned: boolean;
    approval?: boolean;
    header: React.ReactNode;
    meta: React.ReactNode;
    footer: React.ReactNode;
    children: React.ReactNode;
}> = ({ pinned, approval, header, meta, footer, children }) => {
    const scrollRef = React.useRef<HTMLDivElement>(null);
    useWorkspaceScroll(scrollRef, useWorkspaceChildKey('preview-scroll'), pinned);
    const imagePreview = useReferenceImagePreview();
    const [approvalHost, setApprovalHost] = React.useState<HTMLSpanElement | null>(null);
    const approvalSlot = React.useMemo(() => ({ host: approvalHost, register: setApprovalHost }), [approvalHost]);
    const preview = !pinned ? (
        <article className={cn('flex flex-col gap-4', ZOOMABLE_IMAGE_CLASS)} onClick={imagePreview.onClick}>
            <header className="flex flex-col gap-2">{header}</header>
            <div className="border-b border-edge pb-4">{meta}</div>
            {children}
            <div className="rounded-lg border border-edge px-3 py-2.5">{footer}</div>
            {imagePreview.viewer}
        </article>
    ) : (
        <div className="flex h-full min-h-0 flex-col">
            <div className="shrink-0 border-b border-edge px-6 pb-4 pt-5">
                <header className="flex flex-col gap-2">{header}</header>
            </div>
            <ScrollableOverlay ref={scrollRef} outerClassName="min-h-0 flex-1" className="px-6 pb-5 pt-4" disableHorizontal>
                <article className={cn('flex flex-col gap-4', ZOOMABLE_IMAGE_CLASS)} onClick={imagePreview.onClick}>
                    <div className="border-b border-edge pb-4">{meta}</div>
                    {children}
                </article>
            </ScrollableOverlay>
            <div className="shrink-0 border-t border-edge px-6 py-3">{footer}</div>
            {imagePreview.viewer}
        </div>
    );
    return <PreviewApprovalSlot.Provider value={approval ? approvalSlot : null}>{preview}</PreviewApprovalSlot.Provider>;
};
