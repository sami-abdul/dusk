import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PREVIEW_TEXT } from '@/components/onboarding/ConnectorsStep';
import { hasChoice, WhatsAppSetupRow } from '@/components/whatsapp/WhatsAppSetupRow';
import { FluidProvider } from '@/lib/fluid-provider';

const render = (node: React.ReactNode) => renderToStaticMarkup(<FluidProvider><ul>{node}</ul></FluidProvider>);

describe('WhatsApp in setup step 4', () => {
  it('lists WhatsApp with its logo and its own Connect', () => {
    const html = render(<WhatsAppSetupRow />);
    expect(html).toContain('data-onb-service="whatsapp"');
    expect(html).toContain('data-onb-connect="whatsapp"');
    expect(html).toContain('Chats you choose on this Mac. Replies open in WhatsApp for you to send.');
    expect(html).toContain('#25D366');
    expect(html).not.toContain('data-whatsapp-panel');
  });

  it('opens the same panel as Settings', () => {
    const html = render(<WhatsAppSetupRow initiallyOpen />);
    expect(html).toContain('data-whatsapp-panel');
    expect(html).toContain('aria-expanded="true"');
  });

  it('saves nothing in a replay of setup', () => {
    const html = render(<WhatsAppSetupRow initiallyOpen previewText={PREVIEW_TEXT} />);
    expect(html).toContain(PREVIEW_TEXT);
    expect(html).not.toContain('data-whatsapp-panel');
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
