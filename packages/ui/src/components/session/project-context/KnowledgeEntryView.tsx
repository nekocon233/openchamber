import React from 'react';

export const KnowledgeEntryView: React.FC<{
  meta: React.ReactNode;
  actions?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ meta, actions, onClose, children }) => (
  <div
    className="flex h-full min-h-0 w-full max-w-3xl flex-col"
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    }}
  >
    <div className="flex min-h-7 flex-shrink-0 items-center gap-1.5 pb-2">
      <div className="min-w-0 flex-1">{meta}</div>
      {actions ? <div className="-me-1 flex flex-shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
    <div className="min-h-0 flex-1">{children}</div>
  </div>
);
