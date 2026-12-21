import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import { openWhatsAppReply, WhatsAppReplyBox } from '@/components/whatsapp/WhatsAppReplyBox';
import { FluidProvider } from '@/lib/fluid-provider';

const person = { conversationKey: 'whatsapp-mac:15550001111@s.whatsapp.net', contact: 'Alex Example' };
const group = { conversationKey: 'whatsapp-mac:120363000000000001@g.us', contact: 'Launch crew' };

describe('WhatsApp reply', () => {
  beforeEach(() => {
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'error').mockReturnValue('err');
  });
  afterEach(() => vi.restoreAllMocks());

  it('opens a person chat with the reply typed in and copies nothing', async () => {
    const navigate = vi.fn();
    const copy = vi.fn(async () => {});
    expect(await openWhatsAppReply(person, 'Friday works', navigate, copy)).toBe('prefilled');
    expect(navigate).toHaveBeenCalledWith('whatsapp://send?phone=15550001111&text=Friday%20works');
    expect(copy).not.toHaveBeenCalled();
  });

  it('copies a group reply, then opens WhatsApp', async () => {
    const navigate = vi.fn();
    const copy = vi.fn(async () => {});
    expect(await openWhatsAppReply(group, 'I have the keys', navigate, copy)).toBe('copied');
    expect(copy).toHaveBeenCalledWith('I have the keys');
    expect(navigate).toHaveBeenCalledWith('whatsapp://');
    expect(toast.success).toHaveBeenCalledWith('Reply copied', expect.objectContaining({
      description: 'Open Launch crew in WhatsApp, paste it and press Send.',
    }));
  });

  it('does not open WhatsApp when the copy fails', async () => {
    const navigate = vi.fn();
    expect(await openWhatsAppReply(group, 'x', navigate, async () => { throw new Error('denied'); })).toBe('copy_failed');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does nothing for a chat from the vault logs', async () => {
    const navigate = vi.fn();
    expect(await openWhatsAppReply({ conversationKey: 'whatsapp:2026-alex', contact: 'Alex' }, 'x', navigate, vi.fn())).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    const html = renderToStaticMarkup(<FluidProvider><WhatsAppReplyBox item={{ conversationKey: 'whatsapp:x', contact: 'A' }} /></FluidProvider>);
    expect(html).toBe('');
  });

  it('says how each kind of chat gets the reply', () => {
    const one = renderToStaticMarkup(<FluidProvider><WhatsAppReplyBox item={person} /></FluidProvider>);
    expect(one).toContain('data-whatsapp-reply="prefilled"');
    expect(one).toContain('Opens WhatsApp with your reply typed in. You press Send.');
    const many = renderToStaticMarkup(<FluidProvider><WhatsAppReplyBox item={group} /></FluidProvider>);
    expect(many).toContain('data-whatsapp-reply="paste"');
    expect(many).toContain('Paste it into the chat and press Send.');
  });
});
