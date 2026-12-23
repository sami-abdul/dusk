import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { byAttr, click, mount, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { PREVIEW_TEXT } from '@/components/onboarding/ConnectorsStep';
import { hasChoice, WhatsAppSetupRow, type WhatsAppSetupRowProps } from '@/components/whatsapp/WhatsAppSetupRow';
import { FluidProvider } from '@/lib/fluid-provider';

const render = (node: React.ReactNode) => renderToStaticMarkup(<FluidProvider><ul>{node}</ul></FluidProvider>);

describe('WhatsApp in setup step 4', () => {
  it('lists WhatsApp with its logo and its own Connect', () => {
    const html = render(<WhatsAppSetupRow initialOnMac />);
    expect(html).toContain('data-onb-service="whatsapp"');
    expect(html).toContain('data-onb-connect="whatsapp"');
    expect(html).toContain('Chats you choose on this Mac. Replies open in WhatsApp for you to send.');
    expect(html).toContain('data-logo="whatsapp"');
    expect(html).not.toContain('data-whatsapp-panel');
  });

  it('opens the same panel as Settings', () => {
    const html = render(<WhatsAppSetupRow initialOnMac initiallyOpen />);
    expect(html).toContain('data-whatsapp-panel');
    expect(html).toContain('aria-expanded="true"');
  });

  it('saves nothing in a replay of setup', () => {
    const html = render(<WhatsAppSetupRow initialOnMac initiallyOpen previewText={PREVIEW_TEXT} />);
    expect(html).toContain(PREVIEW_TEXT);
    expect(html).not.toContain('data-whatsapp-panel');
  });

  it('has a button to change the chats once it is connected', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stubWindow();
    const status = async () => ({ connected: true, state: 'ready', selection: { allChats: true, chatIds: [] } });
    const row = await mount(() => WhatsAppSetupRow({ initialOnMac: true, api: { status } as unknown as WhatsAppSetupRowProps['api'] }));
    await settle();
    expect(row.markup()).toContain('data-state="connected"');
    const button = byAttr(row.view(), 'state').action as { props: Parameters<typeof click>[0] };
    expect(button.props['aria-label']).toBe('Change: WhatsApp');
    await click(button.props);
    expect(row.markup()).toContain('data-whatsapp-panel');
    await unmountAll();
    vi.unstubAllGlobals();
  });

  it('shows nothing until it knows Dusk runs on a Mac, and nothing off the Mac', () => {
    expect(render(<WhatsAppSetupRow />)).not.toContain('data-onb-service');
    expect(render(<WhatsAppSetupRow initialOnMac={false} />)).not.toContain('data-onb-service');
  });

  it('counts as connected only with a chat chosen and WhatsApp readable', () => {
    const status = (connected: boolean, allChats: boolean, chatIds: string[], state = 'ready') =>
      ({ connected, state, selection: { allChats, chatIds } }) as unknown as Parameters<typeof hasChoice>[0];
    expect(hasChoice(status(true, true, []))).toBe(true);
    expect(hasChoice(status(true, false, ['1@s.whatsapp.net']))).toBe(true);
    expect(hasChoice(status(true, false, []))).toBe(false);
    expect(hasChoice(status(false, true, []))).toBe(false);
    expect(hasChoice(status(true, true, [], 'needs_full_disk_access'))).toBe(false);
    expect(hasChoice(status(true, false, ['1@s.whatsapp.net'], 'schema_mismatch'))).toBe(false);
  });
});
