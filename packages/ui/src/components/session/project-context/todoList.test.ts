import { describe, expect, test } from 'bun:test';

import type { ProjectTodoItem } from '@/lib/projectContextApi';
import { canDropTodoOn, moveTodoOnDrop } from './todoList';

const todo = (id: string, completed = false): ProjectTodoItem => ({ id, text: id, completed, createdAt: 1 });
const ids = (items: ProjectTodoItem[] | null) => items?.map((item) => item.id) ?? null;

const list = [todo('open-a'), todo('open-b'), todo('open-c'), todo('done-a', true), todo('done-b', true)];

describe('dropping a dragged todo', () => {
  test('an open todo moves among the open ones, up and down', () => {
    expect(ids(moveTodoOnDrop(list, 'open-a', 'open-c'))).toEqual(['open-b', 'open-c', 'open-a', 'done-a', 'done-b']);
    expect(ids(moveTodoOnDrop(list, 'open-c', 'open-a'))).toEqual(['open-c', 'open-a', 'open-b', 'done-a', 'done-b']);
  });

  test('a completed todo moves among the completed ones', () => {
    expect(ids(moveTodoOnDrop(list, 'done-b', 'done-a'))).toEqual(['open-a', 'open-b', 'open-c', 'done-b', 'done-a']);
  });

  test('an open todo dropped on a completed one, or the reverse, changes nothing and writes nothing', () => {
    expect(moveTodoOnDrop(list, 'open-a', 'done-b')).toBeNull();
    expect(moveTodoOnDrop(list, 'done-a', 'open-a')).toBeNull();
  });

  test('a drop on its own row or on a row that is gone writes nothing', () => {
    expect(moveTodoOnDrop(list, 'open-b', 'open-b')).toBeNull();
    expect(moveTodoOnDrop(list, 'open-b', 'removed')).toBeNull();
    expect(moveTodoOnDrop(list, 'removed', 'open-b')).toBeNull();
  });

  test('only rows in the same state are offered as targets', () => {
    expect(list.filter((target) => canDropTodoOn(list, 'open-b', target.id)).map((target) => target.id))
      .toEqual(['open-a', 'open-b', 'open-c']);
    expect(list.filter((target) => canDropTodoOn(list, 'done-a', target.id)).map((target) => target.id))
      .toEqual(['done-a', 'done-b']);
  });
});
