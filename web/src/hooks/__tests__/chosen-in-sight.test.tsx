import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { useChosenInSight } from '../useChosenInSight';

/** A row on a phone, 370 px wide, with 1,000 px of groups in it. The chosen one stands `at` px from its start. */
class Row extends EventTarget {
  scrollLeft = 0;
  clientWidth = 370;
  scrollWidth = 1000;
  children = [{}];
  moves: [number, string][] = [];
  constructor(public at: number | null, public wide = 80) {
    super();
  }
  getBoundingClientRect = () => ({ left: 10, width: this.clientWidth });
  querySelector = (_: string) => (this.at === null ? null : { getBoundingClientRect: () => ({ left: 10 + this.at! - this.scrollLeft, width: this.wide }) });
  scrollTo = ({ left, behavior }: { left: number; behavior: string }) => {
    if (left !== this.scrollLeft) this.moves.push([left, behavior]);
    this.scrollLeft = left;
  };
}
/** Called by a browser when the row or what is in it gets another size, and once as it begins. */
let sized: Set<() => void>;
let view: Awaited<ReturnType<typeof mount<ReturnType<typeof useChosenInSight>>>>;
const open = async (row: Row, chosen: string | undefined = 'harbor') => {
  view = await mount(() => useChosenInSight(chosen, []));
  await act(async () => view.now()(row as unknown as HTMLElement));
  resized();
};
const resized = () => sized.forEach((tell) => tell());
/** A live event, with whatever groups there are by now. */
const drawn = (chosen = 'harbor') => view.again(() => useChosenInSight(chosen, []));

beforeEach(() => {
  installBrowser();
  sized = new Set();
  vi.stubGlobal('ResizeObserver', class {
    constructor(readonly tell: () => void) {}
    observe = () => void sized.add(this.tell);
    disconnect = () => void sized.delete(this.tell);
  });
});
afterEach(async () => {
  await view?.unmount();
  vi.unstubAllGlobals();
});

it('brings the chosen one to the middle, at once as the row opens and gently after that', async () => {
  const row = new Row(500);
  await open(row);
  expect(row.moves).toEqual([[355, 'instant']]);
  row.at = 700;
  await drawn('north');
  expect(row.moves.slice(1)).toEqual([[555, 'auto']]);
  // The first and the last one stand as near to it as the row allows
  row.at = 20;
  await drawn('acme');
  row.at = 910;
  await drawn('winter');
  expect(row.moves.slice(2)).toEqual([[0, 'auto'], [630, 'auto']]);
  await act(async () => view.now()(null));
  expect(sized.size).toBe(0);
});

it('keeps it there when others come and go, until a finger moves the row', async () => {
  const row = new Row(500);
  await open(row);
  Object.assign(row, { at: 620, scrollWidth: 1120 });
  await drawn();
  expect(row.moves.at(-1)).toEqual([475, 'instant']);
  // Several go, and the browser itself moves a row that would end too early
  Object.assign(row, { at: 380, scrollWidth: 700, scrollLeft: 330 });
  await drawn();
  expect(row.moves.at(-1)).toEqual([235, 'instant']);
  row.scrollLeft = 90;
  Object.assign(row, { at: 500, scrollWidth: 1000 });
  await drawn();
  resized();
  expect([row.scrollLeft, row.moves.length]).toEqual([90, 3]);
  await drawn('north');
  expect(row.moves.at(-1)).toEqual([355, 'auto']);
});

it('ends on the chosen one when the row changes while it is on its way there', async () => {
  const row = new Row(20);
  await open(row);
  row.at = 700;
  await drawn('north');
  // Half way, a group before it gets a longer name
  Object.assign(row, { scrollLeft: 300, at: 760, scrollWidth: 1060 });
  await drawn('north');
  row.scrollLeft = 555;
  row.dispatchEvent(new Event('scrollend'));
  expect(row.moves).toEqual([[555, 'auto'], [615, 'instant']]);
});

it('goes there again when the phone is turned, and when the row was out of the page', async () => {
  const row = new Row(500);
  await open(row);
  row.clientWidth = 600;
  resized();
  expect(row.moves.at(-1)).toEqual([240, 'instant']);
  Object.assign(row, { clientWidth: 0, scrollWidth: 0, scrollLeft: 0 });
  resized();
  Object.assign(row, { clientWidth: 600, scrollWidth: 1000 });
  resized();
  expect(row.moves.slice(1)).toEqual([[240, 'instant'], [240, 'instant']]);
});

it('shows a name that is wider than the phone from its start', async () => {
  const row = new Row(300, 480);
  await open(row);
  expect(row.moves).toEqual([[300, 'instant']]);
});

it('waits for the groups to arrive', async () => {
  const row = new Row(null);
  await open(row, undefined);
  expect(row.moves).toEqual([]);
  row.at = 500;
  await drawn();
  expect(row.moves).toEqual([[355, 'instant']]);
});

it('finds the mark of the chosen one in the glass row', () => {
  const html = renderToStaticMarkup(
    <GlassTabs aria-label="Groups" value="harbor" onValueChange={() => {}} options={[{ value: 'all', label: 'All' }, { value: 'harbor', label: 'Harbor' }]} />,
  );
  expect(html.split('data-glass-highlight=""')).toHaveLength(2);
  expect(html.split('data-glass-highlight=""')[1]).toMatch(/^[^>]*><\/span><span[^>]*>Harbor</);
});
