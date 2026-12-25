import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REMEMBERED_AT_MOST } from '@dusk/shared';
import { byAttr, byType, call, click, findAll, hasAttr, mount, settle, stubWindow, type, unmountAll } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { notifyMaintenance } from '@/lib/live-events';
import type { RememberedSentence } from '@/lib/types';
import { RememberedSection } from '../RememberedSection';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const said = (id: string, text: string): RememberedSentence => ({ id, text, at: '2026-12-24T09:00:00.000Z' });
const plane = said('s1', "Plane is Northwind's, Linear is ours");
const blog = said('s2', 'The blog is a side project');
/** What the server keeps, and what it was asked to do. */
let kept: RememberedSentence[];
let asked: [string, string, unknown][];
let refuse = false;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  kept = [plane, blog];
  asked = [];
  refuse = false;
  vi.stubGlobal('fetch', async (url: string, { method = 'GET', body }: RequestInit = {}) => {
    const words = body ? (JSON.parse(String(body)) as { id?: string; text: string }) : undefined;
    if (method !== 'GET') asked.push([method, url, words]);
    if (refuse) return Response.json({ error: 'Not now' }, { status: 503 });
    const id = url.split('/').at(-1)!;
    if (method === 'DELETE') kept = kept.filter((one) => one.id !== id);
    if (method === 'PUT') kept = kept.map((one) => (one.id === id ? said(id, words!.text) : one));
    if (method === 'POST') kept = [said(words!.id!, words!.text), ...kept];
    return Response.json({ sentences: kept });
  });
});
afterEach(async () => {
  await unmountAll();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const show = async () => {
  const page = await mount(RememberedSection);
  await settle();
  return page;
};
const lines = (view: ReactNode) => findAll(view, ({ props }) => props.one !== undefined);
const texts = (view: ReactNode) => lines(view).map(({ props }) => (props.one as RememberedSentence).text);
const lineOf = (view: ReactNode, index: number) => {
  const line = lines(view)[index];
  return mount(() => (line.type as (props: object) => ReactNode)(line.props));
};
const submit = (view: ReactNode) => call(byType(view, 'form').onSubmit, { preventDefault() {} });

it('shows word for word what was said, and again whenever that changed anywhere', async () => {
  const page = await show();
  expect(page.markup()).toContain('What you tell the maintenance agent, in the chat beside Tidy now, stands here word for word. Your plan reads it each time it tidies or sorts.');
  expect(texts(page.view())).toEqual([plane.text, blog.text]);
  kept = [];
  await call(notifyMaintenance);
  await settle();
  expect(hasAttr(page.view(), 'data-nothing-remembered')).toBe(true);
});

it('removes a sentence, and brings it back under the same ID', async () => {
  const page = await show();
  await click(byAttr((await lineOf(page.view(), 0)).view(), 'data-remembered-remove'));
  await settle();
  expect(texts(page.view())).toEqual([blog.text]);
  const [[title, options]] = vi.mocked(toast).mock.calls as unknown as [[string, { description: string; action: { onAction: () => void } }]];
  expect([title, options.description]).toEqual(['Your plan forgets this', plane.text]);
  await call(options.action.onAction);
  await settle();
  expect(asked).toEqual([['DELETE', '/api/maintenance/remembered/s1', undefined], ['POST', '/api/maintenance/remembered', { id: 's1', text: plane.text }]]);
  expect(texts(page.view())).toEqual([plane.text, blog.text]);
});

it('changes one in place, and keeps what was typed when that did not work', async () => {
  const page = await show();
  const line = await lineOf(page.view(), 1);
  await click(byAttr(line.view(), 'data-remembered-change'));
  await type(byType(line.view(), 'textarea'), 'The blog belongs to Northwind');
  refuse = true;
  await submit(line.view());
  await settle();
  expect(vi.mocked(toast.error).mock.calls).toMatchObject([['The sentence was not changed', {}]]);
  expect(byType(line.view(), 'textarea').value).toBe('The blog belongs to Northwind');
  refuse = false;
  await submit(line.view());
  await settle();
  expect(texts(page.view())).toEqual([plane.text, 'The blog belongs to Northwind']);
  expect(findAll(line.view(), (one) => one.type === 'textarea')).toEqual([]);
});

it('takes a new one, as long as there is room', async () => {
  const page = await show();
  await type(byType(page.view(), 'input'), '  Dana answers for the shop ');
  await submit(page.view());
  await settle();
  expect(asked).toEqual([['POST', '/api/maintenance/remembered', { id: expect.any(String), text: 'Dana answers for the shop' }]]);
  expect([texts(page.view())[0], byType(page.view(), 'input').value]).toEqual(['Dana answers for the shop', '']);
  kept = Array.from({ length: REMEMBERED_AT_MOST }, (_, index) => said(`n${index}`, `Sentence ${index}`));
  await call(notifyMaintenance);
  await settle();
  expect(findAll(page.view(), (one) => one.type === 'form')).toEqual([]);
});

it('says so when it could not be read, and tries once more on a press', async () => {
  refuse = true;
  const page = await show();
  expect(page.markup()).toContain('This could not be read.');
  refuse = false;
  await click(findAll(page.view(), ({ props }) => props.children === 'Try again')[0].props);
  await settle();
  expect(texts(page.view())).toEqual([plane.text, blog.text]);
});
