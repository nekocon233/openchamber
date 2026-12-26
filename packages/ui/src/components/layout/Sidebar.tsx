import { holdLayoutAnimation, LAYOUT_ANIMATION_EASING } from '@/lib/layoutAnimation';
import React from 'react';
import { cn } from '@/lib/utils';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { PauseClock } from '@/components/ui/pause-clock';
import { useLayoutAnimationMs } from '@/hooks/useLayoutAnimationMs';
import { useSidebarSpring } from '@/hooks/useSidebarSpring';
import type { SidebarPeek } from './useSidebarPeek';
import { clampSidebarWidth, getSidebarWidth } from '@/lib/workspace/sidebarGeometry';

interface SidebarProps {
    overlay?: boolean;
    className?: string;
    isOpen: boolean;
    isMobile: boolean;
    children: React.ReactNode;
    topBar?: React.ReactNode;
    peek?: SidebarPeek;
    /** Draws the column as a framed card like the editor layout's other panels. */
    framed?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, isMobile, children, topBar, peek, className, overlay = false, framed = false }) => {
    const { t, direction } = useI18n();
    const sidebarWidth = useUIStore((state) => state.sidebarWidth);
    const setSidebarWidth = useUIStore((state) => state.setSidebarWidth);
    const [isResizing, setIsResizing] = React.useState(false);
    const startXRef = React.useRef(0);
    const startWidthRef = React.useRef(getSidebarWidth(sidebarWidth));
    const resizingWidthRef = React.useRef<number | null>(null);
    const activeResizePointerIDRef = React.useRef<number | null>(null);
    const releaseResizeHoldRef = React.useRef<(() => void) | null>(null);
    const sidebarRef = React.useRef<HTMLDivElement | null>(null);
    const asideRef = React.useRef<HTMLElement | null>(null);
    const titlebarOverlayRef = React.useRef<HTMLElement | null>(null);
    const peekOverlayRef = peek?.overlayRef;
    const setAsideRef = React.useCallback((element: HTMLElement | null) => {
        asideRef.current = element;
        if (peekOverlayRef) peekOverlayRef.current = element;
    }, [peekOverlayRef]);

    const getTitlebarOverlay = React.useCallback(() => {
        const cached = titlebarOverlayRef.current;
        if (cached?.isConnected) {
            return cached;
        }

        const overlay = document.querySelector<HTMLElement>('[data-titlebar-left-controls]');
        titlebarOverlayRef.current = overlay;
        return overlay;
    }, []);

    const applyLiveWidth = React.useCallback((nextWidth: number) => {
        const sidebar = sidebarRef.current;
        if (!sidebar) {
            return;
        }

        sidebar.style.width = `${nextWidth}px`;
        sidebar.style.minWidth = `${nextWidth}px`;
        sidebar.style.maxWidth = `${nextWidth}px`;
        sidebar.style.setProperty('--oc-left-sidebar-width', `${nextWidth}px`);
        const overlay = getTitlebarOverlay();
        if (overlay) {
            overlay.style.setProperty('--oc-left-sidebar-width', `${nextWidth}px`);
        }
    }, [getTitlebarOverlay]);

    React.useEffect(() => {
        if (isMobile && isResizing) {
            setIsResizing(false);
        }
    }, [isMobile, isResizing]);

    React.useEffect(() => {
        if (!isResizing) {
            resizingWidthRef.current = null;
            activeResizePointerIDRef.current = null;
            releaseResizeHoldRef.current?.();
            releaseResizeHoldRef.current = null;
        }
    }, [isResizing]);

    React.useEffect(() => {
        if (!isOpen && isResizing) setIsResizing(false);
    }, [isOpen, isResizing]);

    React.useEffect(() => () => {
        releaseResizeHoldRef.current?.();
        releaseResizeHoldRef.current = null;
    }, []);

    const openWidth = getSidebarWidth(sidebarWidth);
    const appliedWidth = isOpen ? openWidth : 0;
    const currentWidth = isResizing ? (resizingWidthRef.current ?? appliedWidth) : appliedWidth;
    const publishedWidth = isResizing ? currentWidth : openWidth;

    React.useEffect(() => {
        document.documentElement.style.setProperty('--oc-left-sidebar-width', `${publishedWidth}px`);
        const overlay = titlebarOverlayRef.current;
        if (!isResizing && overlay) {
            overlay.style.removeProperty('--oc-left-sidebar-width');
        }
    }, [publishedWidth, isResizing]);

    const [contentSkipped, setContentSkipped] = React.useState(!isOpen);
    if (isOpen && contentSkipped) {
        setContentSkipped(false);
    }
    const layoutAnimationMs = useLayoutAnimationMs();
    const peekState = !isOpen && peek ? peek.state : false;
    const peeking = peekState !== false;
    const markContentSkipped = React.useCallback(() => setContentSkipped(true), []);
    const sidebarSpring = useSidebarSpring({
        sidebarRef,
        asideRef,
        isOpen,
        isMobile,
        isResizing,
        peeking,
        openWidth,
        layoutAnimationMs,
        onSettledClosed: markContentSkipped,
    });

    if (isMobile) {
        return null;
    }

    const handlePointerDown = (event: React.PointerEvent) => {
        if (!isOpen) {
            return;
        }

        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // ignore
        }

        sidebarSpring.snapForDragStart(appliedWidth);
        activeResizePointerIDRef.current = event.pointerId;
        setIsResizing(true);
        startXRef.current = event.clientX;
        startWidthRef.current = appliedWidth;
        resizingWidthRef.current = appliedWidth;
        applyLiveWidth(appliedWidth);
        releaseResizeHoldRef.current?.();
        releaseResizeHoldRef.current = holdLayoutAnimation();
        event.preventDefault();
    };

    const handlePointerMove = (event: React.PointerEvent) => {
        if (isMobile || !isResizing || activeResizePointerIDRef.current !== event.pointerId) {
            return;
        }

        const delta = (event.clientX - startXRef.current) * (direction === 'rtl' ? -1 : 1);
        const nextWidth = clampSidebarWidth(startWidthRef.current + delta);
        if (resizingWidthRef.current === nextWidth) {
            return;
        }

        resizingWidthRef.current = nextWidth;
        applyLiveWidth(nextWidth);
    };

    const handlePointerEnd = (event: React.PointerEvent) => {
        if (activeResizePointerIDRef.current !== event.pointerId || isMobile) {
            return;
        }

        try {
            event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
            // ignore
        }

        const finalWidth = clampSidebarWidth(resizingWidthRef.current ?? appliedWidth);
        activeResizePointerIDRef.current = null;
        resizingWidthRef.current = null;
        setIsResizing(false);
        setSidebarWidth(finalWidth);
        releaseResizeHoldRef.current?.();
        releaseResizeHoldRef.current = null;
    };

    const peekAnimation = peeking && peek && peek.animationMs > 0
        ? `${peekState === 'in' ? 'oc-sidebar-peek-in' : 'oc-sidebar-peek-out'} ${peek.animationMs}ms ${LAYOUT_ANIMATION_EASING} forwards`
        : undefined;
    const isClosing = !isOpen && !contentSkipped && !peeking;

    return (
        <>
        <div
            ref={sidebarRef}
            data-left-sidebar=""
            data-workspace-overlay={overlay || undefined}
            data-theme-part="sidebar"
            className={cn(
                'flex h-full',
                framed ? 'isolate bg-background' : 'border-e border-border bg-sidebar',
                overlay ? 'absolute inset-s-0 inset-y-0 z-40' : 'relative',
                overlay && !framed && 'shadow-xl',
                !peeking && 'overflow-hidden',
                isResizing ? 'transition-none' : 'transition-[width,min-width,max-width] motion-reduce:transition-none',
                !isOpen && !framed && 'border-e-0',
                className,
            )}
            style={{
                ['--oc-left-sidebar-width' as string]: `${publishedWidth}px`,
                overflowX: peeking ? undefined : 'clip',
            }}
        >
            {!framed && isOpen && (
                <div
                    className={cn(
                        'pointer-events-none absolute inset-0 z-30',
                        'shadow-[inset_-2px_0_10px_-2px_rgb(0_0_0_/_0.06)] rtl:shadow-[inset_2px_0_10px_-2px_rgb(0_0_0_/_0.06)]',
                    )}
                    aria-hidden="true"
                />
            )}
            {isOpen && (
                <div
                    className={cn(
                        'absolute z-20 cursor-col-resize transition-colors',
                        framed ? 'top-0 bottom-1 inset-e-0 w-[5px]' : 'top-0 h-full inset-e-0 w-[3px]',
                        !framed && 'hover:bg-[var(--interactive-border)]/80',
                        !framed && isResizing && 'bg-[var(--interactive-border)]'
                    )}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerEnd}
                    onPointerCancel={handlePointerEnd}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t('sidebar.resize.leftPanelAria')}
                />
            )}
            <aside
                ref={setAsideRef}
                data-sidebar-peek={peeking ? peekState : undefined}
                className={cn(
                    'flex shrink-0 flex-col',
                    framed
                        ? 'ms-1 me-1 mb-1 h-[calc(100%-0.25rem)] oc-panel-edge overflow-clip rounded-[10px] bg-background'
                        : 'h-full',
                    peeking
                        // Above the chat, the header and an expanded zone (z-20);
                        // under the titlebar controls (z-30).
                        ? 'absolute inset-s-0 top-0 z-[25] border-e border-border bg-sidebar shadow-xl'
                        : 'relative z-10',
                    isResizing && 'pointer-events-none',
                    contentSkipped && !peeking && 'pointer-events-none select-none'
                )}
                style={{
                    width: framed ? 'calc(100% - 0.5rem)' : 'var(--oc-left-sidebar-width)',
                    ...(framed ? {} : { overflowX: 'hidden' }),
                    contentVisibility: contentSkipped && !peeking ? 'hidden' : undefined,
                    animation: peekAnimation,
                    // Sticky headers paint this surface to cover the rows
                    // scrolling under them: the classic column's own colour,
                    // the framed card's canvas colour in editor layout.
                    ['--oc-session-sidebar-surface' as string]: framed ? 'var(--background)' : 'var(--sidebar)',
                    // SAFETY: a CSS custom property, which `CSSProperties` has no key for.
                    ['--oc-peek-offset' as string]: direction === 'rtl' ? '100%' : '-100%',
                }}
                inert={(contentSkipped && !peeking) || undefined}
                onPointerEnter={peeking ? peek?.overlayHandlers.onPointerEnter : undefined}
                onPointerLeave={peeking ? peek?.overlayHandlers.onPointerLeave : undefined}
                onAnimationEnd={peeking ? peek?.overlayHandlers.onAnimationEnd : undefined}
            >
                {isClosing ? <div className="absolute inset-0 z-50" aria-hidden="true" /> : null}
                <PauseClock paused={!isOpen && !peeking}>
                    {topBar}
                    <ScrollableOverlay outerClassName="overlay-scrollbar-wrapper--no-gutter flex-1 min-h-0" disableHorizontal>
                        <ErrorBoundary>{children}</ErrorBoundary>
                    </ScrollableOverlay>
                </PauseClock>
            </aside>
        </div>
        {isOpen && (
            <div
                className={cn(
                    'oc-sidebar-resize relative z-20 shrink-0 cursor-col-resize touch-none after:absolute after:inset-y-0 after:inset-s-0 after:w-[3px] after:rounded-full after:transition-colors hover:after:bg-[var(--interactive-border)]/80',
                    isResizing && 'after:bg-[var(--interactive-border)]'
                )}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                onLostPointerCapture={handlePointerEnd}
                role="separator"
                aria-orientation="vertical"
                aria-label={t('sidebar.resize.leftPanelAria')}
            />
        )}
        </>
    );
};
