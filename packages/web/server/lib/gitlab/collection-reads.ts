import { isPlainObject, obj } from './merge-request-summary.js';
import type { Reply } from './merge-request-summary.js';
import type { JsonValue } from '../shared/json-values.js';

type ListPage = { maxPages: number; perPage: number; showExpanded: true };

export const array = (value: Reply | undefined): value is JsonValue[] => Array.isArray(value);

const COLLECTION_PER_PAGE = 100;
const COLLECTION_MAX_PAGES = 20;

export function readPage(payload: Reply) {
  if (!isPlainObject(payload) || !array(payload.data)) return { items: null, hasMore: false };
  return { items: payload.data, hasMore: Boolean(obj(payload.paginationInfo)?.next) };
}

export async function readCollection(load: (options: ListPage) => Promise<Reply>, message: string, perPage = COLLECTION_PER_PAGE) {
  const maxPages = Math.ceil((COLLECTION_MAX_PAGES * COLLECTION_PER_PAGE) / perPage);
  const page = readPage(await load({ maxPages, perPage, showExpanded: true }));
  if (page.hasMore) throw new Error(message);
  return page.items;
}

export const LIVE_SUMMARY_CONCURRENCY = 4;

export async function mapLimited<Item, Result>(items: Item[], limit: number, task: (item: Item | undefined) => Promise<Result>) {
  const results = new Array<Result>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
