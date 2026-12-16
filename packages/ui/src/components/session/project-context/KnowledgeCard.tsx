import React from 'react';

import { KnowledgeRowContextMenu, type KnowledgeMenuItem } from './KnowledgeActions';

export const KnowledgeCard: React.FC<{
  entryId: string;
  onOpen: () => void;
  label: string;
  header?: React.ReactNode;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  menuItems?: KnowledgeMenuItem[];
  footer?: React.ReactNode;
}> = ({ entryId, onOpen, label, header, children, actions, menuItems, footer }) => {
  const card = (
    <li
      data-knowledge-entry-id={entryId}
      className="group/knowledge oc-tile oc-tile-hover flex cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 transition-colors focus-visible:bg-interactive-hover focus-visible:outline-none"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={label}
    />
  );
  const content = (
    <>
      <div className="flex min-h-6 min-w-0 items-start gap-2">
        <div className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5">{header}</div>

        {actions ? (
          <div
            className="-me-1 flex flex-shrink-0 items-center gap-0.5"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {actions}
          </div>
        ) : null}
      </div>

      {children}

      {footer ? <div className="min-w-0">{footer}</div> : null}
    </>
  );
  return menuItems && menuItems.length > 0
    ? <KnowledgeRowContextMenu items={menuItems} render={card}>{content}</KnowledgeRowContextMenu>
    : React.cloneElement(card, undefined, content);
};
