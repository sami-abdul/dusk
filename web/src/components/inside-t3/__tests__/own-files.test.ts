import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { T3_WINDOW } from '@dusk/shared';
import { saveOwnFiles } from '../own-files';

const failed = vi.hoisted(() => vi.fn());
vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { error: failed } }));

const AT = 'http://127.0.0.1:8470';
class Link {
  constructor(private href: string, private target = '_blank') {}
  closest() { return this.target === '_blank' ? this : null; }
  getAttribute() { return this.href; }
}
let press: (event: unknown) => void;
const open = vi.fn();
const saved = { href: '', download: '', click: vi.fn() };
let signIns: { current: boolean }[];
let picture: () => Promise<Response>;

beforeEach(() => {
  signIns = [{ current: true }];
  picture = async () => new Response('a picture');
  const page = {
    location: { origin: AT, ancestorOrigins: [T3_WINDOW] }, parent: {}, open,
    addEventListener: (_: string, listener: typeof press) => { press = listener; }, removeEventListener: vi.fn(),
  };
  vi.stubGlobal('window', page);
  vi.stubGlobal('Element', Link);
  vi.stubGlobal('document', { createElement: () => saved });
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => (String(url).endsWith('/api/access') ? Response.json({ signIns }) : picture())));
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
  saveOwnFiles();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const spy of [open, saved.click, failed]) spy.mockReset();
});

const pressOn = (href: string, target?: string, more: object = {}) => {
  const event = { type: 'click', button: 0, ...more, target: new Link(href, target), defaultPrevented: false, preventDefault: vi.fn() };
  press(event);
  return event.preventDefault.mock.calls.length > 0;
};
const PICTURE = '/api/media?path=%2Ftmp%2Fnotes%2Fplan.png';

it('saves a picture after a sign-in in the window', async () => {
  expect(pressOn(PICTURE)).toBe(true);
  await vi.waitFor(() => expect(saved.click).toHaveBeenCalledOnce());
  expect(saved).toMatchObject({ href: 'blob:one', download: 'plan.png' });
  expect(open).not.toHaveBeenCalled();
});

it('has the browser open it where that needs no sign-in', async () => {
  signIns = [{ current: false }];
  expect(pressOn(PICTURE)).toBe(true);
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(`${AT}${PICTURE}`, '_blank', 'noopener,noreferrer'));
  expect(saved.click).not.toHaveBeenCalled();
});

it('says why a file does not come', async () => {
  picture = async () => Response.json({ error: 'The file is gone.' }, { status: 404 });
  pressOn(PICTURE);
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith('Could not open the file', { description: 'The file is gone.' }));
  expect(open).not.toHaveBeenCalled();
});

it('opens nothing when nobody can say whether a sign-in is needed', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
  pressOn(PICTURE);
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
  expect(open).not.toHaveBeenCalled();
});

it('takes the middle button too, and a second press on the same file once', async () => {
  expect(pressOn(PICTURE, undefined, { type: 'auxclick', button: 2 })).toBe(false);
  expect(pressOn(PICTURE, undefined, { type: 'auxclick', button: 1 })).toBe(true);
  expect(pressOn(PICTURE)).toBe(true);
  await vi.waitFor(() => expect(saved.click).toHaveBeenCalled());
  expect(saved.click).toHaveBeenCalledOnce();
});

it('leaves every other link alone', () => {
  for (const href of ['/api/connectors/linear/sign-in/open?ticket=one', '/?view=comms', 'https://example.com/api/media?path=x', 'http://[']) expect(pressOn(href), href).toBe(false);
  expect(pressOn(PICTURE, '')).toBe(false);
});
