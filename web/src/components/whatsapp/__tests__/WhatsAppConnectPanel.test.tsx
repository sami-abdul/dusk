import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FullDiskAccessHelp, WhatsAppChat, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { FluidProvider } from '@/lib/fluid-provider';
import { ROWS_AT_ONCE } from '../ChatPicker';
import { useWhatsApp, type WhatsAppView } from '../useWhatsApp';
import { WhatsAppPanel } from '../WhatsAppConnectPanel';

const base: WhatsAppStatusResponse = {
  state: 'not_connected', connected: false, connectedAt: null, selection: { allChats: false, chatIds: [] },
  fullDiskAccess: null, missing: [], lastReadAt: null,
};
const terminal: FullDiskAccessHelp = {
  name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app', settingsUrl: 'x-apple.systempreferences:test', confirms: false, unlisted: false,
};
const chat = (id: string, name: string, patch: Partial<WhatsAppChat> = {}): WhatsAppChat =>
  ({ id, name, alias: null, kind: 'person', lastMessageAt: null, archived: false, ...patch });

const Panel = ({ initial, here }: { initial: WhatsAppView; here: boolean }) => <WhatsAppPanel wa={useWhatsApp({ initial })} here={here} />;
const render = (status: Partial<WhatsAppStatusResponse>, chats: WhatsAppChat[] | null = null, here = true) =>
  renderToStaticMarkup(
    <FluidProvider>
      <Panel initial={{ status: { ...base, ...status }, chats }} here={here} />
    </FluidProvider>
  );
const button = (html: string, attr: string) => new RegExp(`<button[^>]*${attr}[^>]*>`).exec(html)?.[0] ?? null;
/** The steps as they show for someone who is on this one. */
const onStep = (step: string, here = true) => {
  vi.stubGlobal('localStorage', { getItem: () => step, setItem() {}, removeItem() {} });
  return render({ state: 'needs_full_disk_access', connected: true, fullDiskAccess: terminal }, null, here);
};
const places = (html: string) => [...html.matchAll(/data-whatsapp-step="(\w+)" data-state="(\w+)"/g)].map(([, id, place]) => `${id} ${place}`);

const said = { about: { version: null, updateCommand: 'sh ~/dusk/scripts/update.sh' }, failed: false };
let asked: { about: typeof said.about | null; failed: boolean } = said;
vi.mock('@/hooks/useAbout', () => ({ useAbout: () => asked }));
afterEach(() => vi.unstubAllGlobals());

describe('WhatsAppPanel', () => {
  it('has nothing to press on a computer that is no Mac', () => {
    const html = render({ state: 'not_mac' });
    expect(html).toContain('Run Dusk on the Mac where you use WhatsApp, and connect it there.');
    expect(html).not.toContain('<button');
  });

  it('asks before reading anything', () => {
    const html = render({});
    expect(button(html, 'data-whatsapp-connect')).not.toBeNull();
    expect(html).not.toContain('data-whatsapp-picker');
    expect(html).not.toContain('Disconnect WhatsApp');
  });

  it('shows every step in order, and only the current one open with its button', () => {
    const first = render({ state: 'needs_full_disk_access', connected: true, fullDiskAccess: terminal });
    expect(places(first)).toEqual(['copy current', 'open next', 'add next', 'switch next', 'back next']);
    expect(first.match(/aria-current="step"/g)).toHaveLength(1);
    expect(first).toContain(terminal.path);
    expect(first.match(/data-wa-go/g)).toHaveLength(1);
    // Connected already, so it can be undone before the first read ever worked.
    expect(first).toContain('Disconnect WhatsApp');

    const fourth = onStep('switch');
    expect(places(fourth)).toEqual(['copy done', 'open done', 'add done', 'switch current', 'back next']);
    expect(fourth).toContain('aria-label="The row of Terminal in the list, with its switch on"');
    // What was done can be done again: the settings stay one press away.
    expect(fourth).toContain('href="x-apple.systempreferences:test"');
    expect(fourth).toContain('Copy again');
  });

  it('links to no other app in T3\'s window, which opens none', () => {
    vi.stubGlobal('window', { parent: {}, location: { ancestorOrigins: ['t3code://app'] } });
    const open = onStep('open');
    expect(open).not.toContain('x-apple.systempreferences');
    expect(open).toContain('It is open');
    expect(open).not.toContain('Your browser may ask first');
  });

  it('links nowhere on this device when the Mac is another one', () => {
    for (const step of ['open', 'add', 'back']) expect(onStep(step, false)).not.toContain('x-apple.systempreferences');
    expect(onStep('add', false)).toContain(terminal.path);
    expect(render({ state: 'not_opened', connected: true }, null, false)).not.toContain('whatsapp://');
  });

  it('shows the question of macOS with the program it names', () => {
    const html = render({ state: 'asking', connected: true, fullDiskAccess: { ...terminal, name: 'node', kind: 'program' } });
    expect(html).toContain('“node” would like to access data from other apps.');
  });

  it('gives the command that updates this copy when WhatsApp keeps its chats in a new way, and only then', () => {
    expect(render({ state: 'schema_mismatch', connected: true })).toContain('>sh ~/dusk/scripts/update.sh</code>');
    expect(render({ state: 'unreadable', connected: true })).not.toContain('update.sh');
    // The line above it ends with "run this:".
    asked = { about: null, failed: true };
    expect(render({ state: 'schema_mismatch', connected: true })).toContain('Show the command');
    asked = said;
  });

  it('lists people, groups and archived chats, and marks a name they gave themselves', () => {
    const html = render(
      { state: 'ready', connected: true, selection: { allChats: false, chatIds: ['2@g.us'] } },
      [
        chat('1@s.whatsapp.net', '+49 1700 000001', { alias: '~Dana', lastMessageAt: '2026-12-20T11:55:00Z' }),
        chat('2@g.us', 'Launch crew', { kind: 'group' }), chat('3@s.whatsapp.net', 'Lee Park', { archived: true }),
      ]
    );
    expect(html).toContain('1 of 3 chosen');
    expect(html).toContain('~Dana');
    expect(html).toContain('>Group<');
    expect(html).toContain('>Archived<');
    // Nothing changed yet, so there is nothing to save.
    expect(button(html, 'data-whatsapp-save')).toContain('disabled=""');
    // The list is one Tab stop: only one of its boxes is in the order.
    expect(html.match(/<li><label[^>]*><input type="checkbox" tabindex="0"/gi)).toHaveLength(1);
  });

  it('counts every chat when all are chosen', () => {
    const html = render({ state: 'ready', connected: true, selection: { allChats: true, chatIds: [] } }, [chat('1@g.us', 'A'), chat('2@g.us', 'B')]);
    expect(html).toContain('2 of 2 chosen');
    expect(html).toContain('New chats are read too.');
  });

  it('can clear chosen chats that WhatsApp no longer lists', () => {
    const html = render({ state: 'ready', connected: true, selection: { allChats: false, chatIds: ['gone@g.us'] } }, [chat('1@g.us', 'A')]);
    expect(html).toContain('0 of 1 chosen');
    expect(button(html, 'data-whatsapp-clear')).not.toBeNull();
  });

  it('draws a part of a very long list, and counts all of it', () => {
    const many = Array.from({ length: 5_000 }, (_, n) => chat(`${n}@g.us`, `Group ${n}`));
    const html = render({ state: 'ready', connected: true, selection: { allChats: false, chatIds: ['4999@g.us'] } }, many);
    expect(html.match(/data-whatsapp-chat=/g)).toHaveLength(ROWS_AT_ONCE);
    expect(html).toContain('1 of 5,000 chosen');
  });
});
