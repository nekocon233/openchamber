import { matchesRankQuery } from '@/lib/search/fuzzySearch';
import React from 'react';
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { CSS as DndCSS } from '@dnd-kit/utilities';

import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import {
  PROJECT_TODO_TEXT_MAX_LENGTH,
  type ProjectPlanLink,
  type ProjectTodoChange,
  type ProjectTodoItem,
} from '@/lib/projectContextApi';
import { cn } from '@/lib/utils';
import { hasTextSelectionWithin } from '@/lib/textSelection';
import { KnowledgeComposer } from './KnowledgeComposer';
import { WorkspaceViewScope, useWorkspaceChildKey, useWorkspaceViewState } from '@/hooks/useWorkspaceViewState';
import { useWorkspaceDraft } from '@/hooks/useWorkspaceDraft';
import { DraftRecoveryNotice } from '@/components/ui/draft-recovery-notice';
import { useWorkspaceDraftStore } from '@/stores/useWorkspaceDraftStore';
import { KNOWLEDGE_ICON_BUTTON_CLASS, useKnowledgeRevealClass } from './knowledgeRowStyle';
import { KnowledgeMenu, KnowledgeRowContextMenu, type KnowledgeMenuItem } from './KnowledgeActions';
import { insertTodoBeforeCompleted, sortTodosWithCompletedLast, unfinishedDependencies, withTodoCompleted } from './todoList';

const createTodoId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `todo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
};


type SortableTodoHandleProps = {
  attributes: ReturnType<typeof useSortable>['attributes'];
  listeners: ReturnType<typeof useSortable>['listeners'];
  setActivatorNodeRef: ReturnType<typeof useSortable>['setActivatorNodeRef'];
  isDragging: boolean;
};

const SortableTodoItem: React.FC<{
  id: string;
  disabled: boolean;
  children: (dragHandleProps: SortableTodoHandleProps) => React.ReactNode;
}> = ({ id, disabled, children }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: DndCSS.Translate.toString(transform),
        transition,
      }}
      className={cn(isDragging && 'opacity-60')}
    >
      {children({ attributes, listeners, setActivatorNodeRef, isDragging })}
    </li>
  );
};

const TodoEditor: React.FC<{
  initialText: string;
  disabled: boolean;
  saving: boolean;
  onSave: (text: string) => Promise<boolean>;
  onCancel: () => void;
  draftKey: string | null;
}> = ({ initialText, disabled, saving, onSave, onCancel, draftKey }) => {
  const { t } = useI18n();
  const input = useWorkspaceDraft(draftKey, initialText);
  const { value: text, setValue: setText } = input;
  const field = React.useRef<HTMLTextAreaElement>(null);
  const recoveredInitially = React.useRef(input.recovered);
  React.useEffect(() => {
    if (recoveredInitially.current) return;
    field.current?.focus();
    const length = field.current?.value.length ?? 0;
    field.current?.setSelectionRange(length, length);
  }, []);
  const save = () => {
    if (!disabled && !saving && text.trim()) void onSave(text.trim()).then(ok => { if (ok) input.acknowledge(text); });
  };
  const cancel = () => { input.useLatest(); onCancel(); };
  return <form className="min-w-0 flex-1 space-y-2 py-1" aria-busy={saving} onSubmit={event => { event.preventDefault(); save(); }}>
    <DraftRecoveryNotice conflict={input.conflict} onResume={() => { input.resume(); save(); }} onUseLatest={input.useLatest} />
    <Textarea
      ref={field}
      value={text}
      onChange={event => setText(event.target.value)}
      aria-label={t('rightSidebar.contextNotesTodo.todo.editorLabel')}
      dir="auto"
      maxLength={PROJECT_TODO_TEXT_MAX_LENGTH}
      rows={3}
      disabled={disabled || saving}
      onKeyDown={event => {
        if (isIMECompositionEvent(event)) return;
        if (event.key === 'Escape' && !saving) {
          event.preventDefault(); event.stopPropagation(); cancel();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault(); save();
        }
      }}
    />
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={cancel}>{t('rightSidebar.contextNotesTodo.todo.cancel')}</Button>
      <Button type="submit" size="sm" disabled={disabled || saving || !text.trim()}>
        {saving ? <Icon name="loader-4" className="size-3.5 animate-spin" /> : null}
        {t('rightSidebar.contextNotesTodo.todo.save')}
      </Button>
    </div>
  </form>;
};

export const TodosSection: React.FC<{
  projectPath: string;
  todos: ProjectTodoItem[];
  loaded: boolean;
  readFailed: boolean;
  /** Panel-wide filter. Mutations still act on the full list. */
  plans: ProjectPlanLink[];
  onOpenPlan: (planId: string) => void;
  query: string;
  disabled: boolean;
  canCreateWorktree: boolean;
  sendingTodoId: string | null;
  showComposer?: boolean;
  sharedList?: boolean;
  /**
   * Shows `next` and persists it through the container's store write: one
   * todo when `change` names it, otherwise the whole list.
   */
  onPersistTodos: (next: ProjectTodoItem[], change?: ProjectTodoChange) => Promise<boolean>;
  onSendToCurrentSession: (todoId: string, todoText: string) => void;
  onSendToNewSession: (todoId: string, todoText: string) => void;
  onSendToNewWorktreeSession: (todoId: string, todoText: string) => void;
}> = ({
  projectPath,
  todos,
  plans,
  onOpenPlan,
  query,
  disabled,
  loaded,
  readFailed,
  canCreateWorktree,
  sendingTodoId,
  showComposer = true,
  sharedList = false,
  onPersistTodos,
  onSendToCurrentSession,
  onSendToNewSession,
  onSendToNewWorktreeSession,
}) => {
  const { t } = useI18n();
  const owner = React.useContext(WorkspaceViewScope);
  const [expandedTodoIds, setExpandedTodoIds] = useWorkspaceViewState('knowledge', owner, 'expandedTodos');
  const [editingTodoId, setEditingTodoId] = useWorkspaceViewState('knowledge', owner, 'editingTodo');
  const newTodoDraftKey = useWorkspaceChildKey('todo');
  const editingExists = todos.some(todo => todo.id === editingTodoId);
  const editingInList = editingTodoId !== null && editingExists;
  const orphanKey = newTodoDraftKey && editingTodoId ? JSON.stringify([newTodoDraftKey, editingTodoId]) : null;
  const orphan = useWorkspaceDraftStore(state => orphanKey ? state.drafts[orphanKey] : undefined);
  React.useEffect(() => {
    if (loaded && editingTodoId && !editingExists && !orphan) setEditingTodoId(null);
  }, [editingExists, editingTodoId, loaded, orphan, setEditingTodoId]);
  const [savingEdit, setSavingEdit] = React.useState(false);
  const reveal = useKnowledgeRevealClass();
  const blocked = disabled || savingEdit;

  const handleEditTodo = async (id: string, text: string) => {
    if (blocked || !text.trim()) return false;
    const todo = todos.find(item => item.id === id);
    if (!todo) return false;
    if (todo.text === text) { setEditingTodoId(null); return true; }
    setSavingEdit(true);
    try {
      const saved = await onPersistTodos(todos.map(item => item.id === id ? { ...item, text } : item), { kind: 'edit', id, text });
      if (saved) setEditingTodoId(current => current === id ? null : current);
      return saved;
    } finally { setSavingEdit(false); }
  };

  const handleAddTodo = React.useCallback((trimmed: string) => {
    const id = createTodoId();
    const text = trimmed.slice(0, PROJECT_TODO_TEXT_MAX_LENGTH);
    return onPersistTodos(insertTodoBeforeCompleted(todos, {
      id,
      text,
      completed: false,
      createdAt: Date.now(),
    }), { kind: 'create', id, text });
  }, [onPersistTodos, todos]);

  const handleToggleTodoExpanded = React.useCallback((id: string) => {
    setExpandedTodoIds((previous) => {
      return previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id];
    });
  }, [setExpandedTodoIds]);

  const handleToggleTodo = React.useCallback(
    (id: string, completed: boolean) => {
      const next = withTodoCompleted(todos, id, completed);
      if (next) onPersistTodos(next, { kind: 'complete', id, completed });
    },
    [onPersistTodos, todos]
  );

  const handleDeleteTodo = React.useCallback(
    (id: string) => {
      onPersistTodos(todos.filter((todo) => todo.id !== id), { kind: 'delete', id });
    },
    [onPersistTodos, todos]
  );

  const handleClearCompletedTodos = React.useCallback(() => {
    const next = todos.filter((todo) => !todo.completed);
    if (next.length === todos.length) {
      return;
    }
    onPersistTodos(next);
  }, [onPersistTodos, todos]);

  const handleTodoReorder = React.useCallback(
    (event: DragEndEvent) => {
      if (blocked || editingInList) return;
      const { active, over } = event;
      if (!over || active.id === over.id) {
        return;
      }
      const oldIndex = todos.findIndex((todo) => todo.id === active.id);
      const newIndex = todos.findIndex((todo) => todo.id === over.id);
      if (oldIndex === -1 || newIndex === -1) {
        return;
      }
      onPersistTodos(sortTodosWithCompletedLast(arrayMove(todos, oldIndex, newIndex)));
    },
    [blocked, editingInList, onPersistTodos, todos]
  );

  const todoSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );

  const completedTodoCount = todos.filter((todo) => todo.completed).length;
  const planTitles = React.useMemo(() => new Map(plans.map((plan) => [plan.id, plan.title])), [plans]);
  const todosById = React.useMemo(() => new Map(todos.map((todo) => [todo.id, todo])), [todos]);
  const visibleTodos = React.useMemo(
    () => todos.filter((todo) => todo.id === editingTodoId || matchesRankQuery([todo.text], query)),
    [editingTodoId, query, todos],
  );

  return (
    <div className="space-y-2">
      {showComposer ? <KnowledgeComposer
        projectPath={projectPath}
        draftKind="todo"
        placeholder={t('rightSidebar.contextNotesTodo.todo.inputPlaceholder')}
        addLabel={t('rightSidebar.contextNotesTodo.todo.addAria')}
        maxLength={PROJECT_TODO_TEXT_MAX_LENGTH}
        disabled={blocked}
        onSubmit={handleAddTodo}
      /> : null}

      {!editingExists && orphan && (loaded || readFailed) ? (
        <div className="space-y-2 rounded-md bg-[var(--status-warning-background)] p-3">
          <p role="status" className="typography-micro">{t(loaded ? 'workspaceRestore.itemMissing' : 'rightSidebar.contextNotesTodo.toast.loadNotesFailed')}</p>
          <Textarea value={orphan.value} readOnly rows={3} aria-label={t('rightSidebar.contextNotesTodo.todo.editorLabel')} />
          <Button size="sm" variant="ghost" onClick={() => setEditingTodoId(null)}>{t('rightSidebar.contextNotesTodo.todo.cancel')}</Button>
        </div>
      ) : null}

      <div className={sharedList ? undefined : 'rounded-lg border border-edge bg-background/40'}>
        {visibleTodos.length === 0 ? (
          sharedList ? null : <p className="px-3 py-3 typography-meta text-muted-foreground">
            {query.trim()
              ? t('rightSidebar.contextNotesTodo.search.noResults', { query: query.trim() })
              : t('rightSidebar.contextNotesTodo.todo.empty')}
          </p>
        ) : (
          <DndContext
            sensors={todoSensors}
            collisionDetection={closestCenter}
            onDragEnd={handleTodoReorder}
          >
            <SortableContext
              items={visibleTodos.map((todo) => todo.id)}
              strategy={verticalListSortingStrategy}
            >
              <ul className="divide-y divide-edge">
                {visibleTodos.map((todo) => {
                  const isExpandedTodo = expandedTodoIds.includes(todo.id);
                  const isEditingTodo = editingTodoId === todo.id;
                  const planId = todo.planId;
                  const planTitle = planId ? planTitles.get(planId) : undefined;
                  const waitingFor = unfinishedDependencies(todo, todosById);
                  const menuItems: KnowledgeMenuItem[] = [{
                    id: 'edit',
                    label: t('rightSidebar.contextNotesTodo.todo.menu.edit'),
                    disabled: editingInList || sendingTodoId === todo.id,
                    onSelect: () => setEditingTodoId(todo.id),
                  }, {
                    id: 'send-new-session',
                    label: t('rightSidebar.contextNotesTodo.todo.sendMenu.newSession'),
                    disabled: sendingTodoId !== null,
                    onSelect: () => onSendToNewSession(todo.id, todo.text),
                  }, {
                    id: 'send-new-worktree',
                    label: t('rightSidebar.contextNotesTodo.todo.sendMenu.newWorktreeSession'),
                    disabled: !canCreateWorktree || sendingTodoId !== null,
                    onSelect: () => onSendToNewWorktreeSession(todo.id, todo.text),
                  }, {
                    id: 'delete',
                    label: t('rightSidebar.contextNotesTodo.todo.menu.delete'),
                    destructive: true,
                    onSelect: () => handleDeleteTodo(todo.id),
                  }];
                  if (sharedList && todo.completed) {
                    menuItems.push({
                      id: 'clear-completed',
                      label: t('rightSidebar.contextNotesTodo.todo.clearCompleted'),
                      disabled: blocked || editingInList,
                      onSelect: handleClearCompletedTodos,
                    });
                  }
                  return (
                    <SortableTodoItem key={todo.id} id={todo.id} disabled={blocked || editingInList}>
                      {(dragHandleProps) => (
                        <KnowledgeRowContextMenu
                          items={menuItems}
                          disabled={isEditingTodo || blocked}
                          render={<div className={cn('group/knowledge flex gap-1.5 px-2.5 py-1.5', isExpandedTodo || isEditingTodo ? 'items-start' : 'items-center')} />}
                        >
                          <button
                            type="button"
                            disabled={blocked || editingInList}
                            ref={dragHandleProps.setActivatorNodeRef}
                            {...dragHandleProps.attributes}
                            {...dragHandleProps.listeners}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                            }}
                            className={cn('flex h-6 w-4 flex-shrink-0 touch-none items-center justify-center text-muted-foreground hover:text-foreground', reveal)}
                            aria-label={t('rightSidebar.contextNotesTodo.todo.actions.reorder', { text: todo.text })}
                            title={t('rightSidebar.contextNotesTodo.todo.actions.reorder', { text: todo.text })}
                          >
                            <Icon name="draggable" className="h-3.5 w-3.5" />
                          </button>
                          <div className="flex h-6 items-center">
                            <Checkbox
                              disabled={blocked || isEditingTodo}
                              checked={todo.completed}
                              onChange={(checked) => handleToggleTodo(todo.id, checked)}
                              ariaLabel={t('rightSidebar.contextNotesTodo.todo.actions.markComplete', { text: todo.text })}
                            />
                          </div>
                          {isEditingTodo ? <TodoEditor
                            draftKey={newTodoDraftKey ? JSON.stringify([newTodoDraftKey, todo.id]) : null}
                            initialText={todo.text}
                            disabled={disabled}
                            saving={savingEdit}
                            onSave={text => handleEditTodo(todo.id, text)}
                            onCancel={() => setEditingTodoId(null)}
                          /> : <>
                          <div
                            role="button"
                            tabIndex={0}
                            aria-expanded={isExpandedTodo}
                            onClick={(event) => {
                              if (!hasTextSelectionWithin(event.currentTarget)) handleToggleTodoExpanded(todo.id);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                handleToggleTodoExpanded(todo.id);
                              }
                            }}
                            className={cn(
                              'block min-h-6 min-w-0 flex-1 cursor-text select-text bg-transparent p-0 text-start typography-ui-label leading-normal text-foreground',
                              isExpandedTodo ? 'whitespace-pre-wrap break-words' : 'overflow-hidden text-ellipsis whitespace-nowrap',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              todo.completed && 'text-muted-foreground line-through'
                            )}
                            title={isExpandedTodo ? undefined : todo.text}
                            aria-label={
                              isExpandedTodo
                                ? t('rightSidebar.contextNotesTodo.todo.actions.collapse', { text: todo.text })
                                : t('rightSidebar.contextNotesTodo.todo.actions.expand', { text: todo.text })
                            }
                          >
                            {todo.text}
                          </div>
                            {waitingFor.length > 0 && !todo.completed ? (
                              <span
                                className="inline-flex flex-shrink-0 text-muted-foreground"
                                data-row-tooltip={t('rightSidebar.contextNotesTodo.todo.waitingFor', { todos: waitingFor.map((dependency) => dependency.text).join(', ') })}
                              >
                                <Icon name="lock" className="size-3" />
                                <span className="sr-only">
                                  {t('rightSidebar.contextNotesTodo.todo.waitingFor', { todos: waitingFor.map((dependency) => dependency.text).join(', ') })}
                                </span>
                              </span>
                            ) : null}
                            {planTitle && planId ? (
                              <button
                                type="button"
                                onClick={() => onOpenPlan(planId)}
                                className="ms-auto min-w-12 max-w-[40%] shrink-[4] truncate typography-micro text-muted-foreground hover:text-foreground focus-visible:outline-none"
                                data-row-tooltip={t('rightSidebar.contextNotesTodo.todo.openPlan')}
                                dir="auto"
                              >
                                {planTitle}
                              </button>
                            ) : null}
                          <div className="-me-1 flex h-6 items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => onSendToCurrentSession(todo.id, todo.text)}
                              disabled={blocked || sendingTodoId !== null}
                              className={cn(KNOWLEDGE_ICON_BUTTON_CLASS, reveal)}
                              aria-label={t('rightSidebar.contextNotesTodo.todo.actions.send', { text: todo.text })}
                              data-row-tooltip={t('rightSidebar.contextNotesTodo.todo.actions.send', { text: todo.text })}
                            >
                              <Icon name="send-plane" className="h-3.5 w-3.5" />
                            </button>
                            <KnowledgeMenu disabled={blocked} items={menuItems} />
                          </div>
                          </>}
                        </KnowledgeRowContextMenu>
                      )}
                    </SortableTodoItem>
                  );
                })}
              </ul>
            </SortableContext>
          </DndContext>
        )}
      </div>

      {!sharedList && completedTodoCount > 0 ? (
        <button
          type="button"
          onClick={handleClearCompletedTodos}
          disabled={blocked || editingInList}
          className="px-1 typography-meta text-muted-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('rightSidebar.contextNotesTodo.todo.clearCompleted')}
        </button>
      ) : null}
    </div>
  );
};
