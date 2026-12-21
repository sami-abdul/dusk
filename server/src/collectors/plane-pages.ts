/**
 * How a Plane list says where its next page starts. Servers page by cursor, with `next_cursor` and
 * `next_page_results`, or by page number, with a `next` URL. The Inbox and Workstreams readers
 * follow both the same way.
 */
export interface PlanePageInfo {
  next_page_results?: boolean;
  next_cursor?: string | null;
  next?: string | null;
}

export type PlaneNextPage = [name: 'cursor' | 'page', value: string];

/**
 * Where the next Plane page starts, or null after the last one. Only the cursor or the page number
 * is kept, so the API key is never sent to a URL the tracker supplied. A page that says more follow
 * without saying where, or names a page already read, throws: the read stops as incomplete instead
 * of passing for whole or looping.
 */
export function nextPlanePage(page: PlanePageInfo, url: string | URL, seen: Set<string>): PlaneNextPage | null {
  if (!page.next_page_results && !page.next) return null;
  const next = page.next ? new URL(page.next, url) : null;
  const cursor = page.next_cursor || next?.searchParams.get('cursor');
  const number = next?.searchParams.get('page');
  const step: PlaneNextPage | null = cursor ? ['cursor', cursor] : number && /^\d+$/.test(number) ? ['page', number] : null;
  const key = step && step.join(':');
  if (!step || !key || seen.has(key)) throw Object.assign(new Error('Pagination did not advance'), { code: 'pagination_stalled' });
  seen.add(key);
  return step;
}
