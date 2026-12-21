import type { WhatsAppChat, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WhatsAppConnectPanel } from '@/components/whatsapp/WhatsAppConnectPanel';
import { FluidProvider } from '@/lib/fluid-provider';

const base: WhatsAppStatusResponse = {
  state: 'not_connected',
  message: 'Connect to let the app read the WhatsApp chats you choose on this Mac.',
  connected: false,
  connectedAt: null,
  selection: { allChats: false, chatIds: [] },
  fullDiskAccess: null,
  missing: [],
  lastReadAt: null,
};

const render = (status: WhatsAppStatusResponse, chats: WhatsAppChat[] | null = null) =>
  renderToStaticMarkup(
    <FluidProvider>
      <WhatsAppConnectPanel initialStatus={status} initialChats={chats} />
    </FluidProvider>
  );

describe('WhatsAppConnectPanel', () => {
  it('says it needs the Mac on another system, with nothing to press', () => {
    const html = render({ ...base, state: 'not_mac', message: 'WhatsApp works only when the app runs on the Mac.' });
    expect(html).toContain('data-state="not_mac"');
    expect(html).toContain('WhatsApp works only when the app runs on the Mac.');
    expect(html).not.toContain('data-whatsapp-connect');
  });

  it('asks before reading anything', () => {
    const html = render(base);
    expect(html).toContain('data-whatsapp-connect');
    expect(html).toContain('Connect WhatsApp');
    expect(html).not.toContain('data-whatsapp-picker');
  });

  it('lists the Full Disk Access steps with a link to the settings', () => {
    const html = render({
      ...base,
      state: 'needs_full_disk_access',
      connected: true,
      fullDiskAccess: {
        appName: 'Terminal',
        executablePath: '/opt/node/bin/node',
        settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
        steps: ['Open System Settings.', 'Turn on Terminal.'],
      },
    });
    expect(html).toContain('data-whatsapp-fda');
    expect(html).toContain('href="x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"');
    expect(html).toContain('<li>Turn on Terminal.</li>');
    expect(html).toContain('Try again');
    // The user already connected, so they can withdraw it before the read ever works.
    expect(html).toContain('Disconnect WhatsApp');
  });

  it('shows the chat picker with select all, groups and archived chats', () => {
    const chats: WhatsAppChat[] = [
      { id: '1@s.whatsapp.net', name: 'Alex Example', kind: 'person', lastMessageAt: '2026-12-20T11:55:00Z', archived: false },
      { id: '2@g.us', name: 'Launch crew', kind: 'group', lastMessageAt: null, archived: false },
      { id: '3@s.whatsapp.net', name: 'Old Friend', kind: 'person', lastMessageAt: null, archived: true },
    ];
    const html = render(
      { ...base, state: 'ready', connected: true, selection: { allChats: false, chatIds: ['2@g.us'] } },
      chats
    );
    expect(html).toContain('data-whatsapp-picker');
    expect(html).toContain('All chats, including new ones');
    expect(html).toContain('1 of 3 chosen');
    expect(html).toContain('data-whatsapp-chat="2@g.us"');
    expect(html).toContain('>Group<');
    expect(html).toContain('>Archived<');
    expect(html).toContain('Disconnect WhatsApp');
    // Nothing changed yet, so there is nothing to save.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-whatsapp-save/);
  });

  it('counts every chat when all are chosen', () => {
    const chats: WhatsAppChat[] = [
      { id: '1@s.whatsapp.net', name: 'A', kind: 'person', lastMessageAt: null, archived: false },
      { id: '2@s.whatsapp.net', name: 'B', kind: 'person', lastMessageAt: null, archived: false },
    ];
    const html = render({ ...base, state: 'ready', connected: true, selection: { allChats: true, chatIds: [] } }, chats);
    expect(html).toContain('2 of 2 chosen');
  });
});
