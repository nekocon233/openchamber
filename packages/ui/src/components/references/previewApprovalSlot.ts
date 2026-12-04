import { createContext, type RefCallback } from 'react';

export const PreviewApprovalSlot = createContext<{
    host: HTMLElement | null;
    register: RefCallback<HTMLSpanElement>;
} | null>(null);
