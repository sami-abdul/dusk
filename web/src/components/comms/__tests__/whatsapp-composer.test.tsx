import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsAppComposer, wentOut } from '@/components/comms/WhatsAppComposer';
import { toast } from '@/components/liquid-glass/glass-toast';
import { markReplyOpened, readReply, replyOpenedWith, writeReply } from '@/lib/comms-typed';
import { FluidProvider } from '@/lib/fluid-provider';
import type { CommsItem } from '@/lib/types';
import { openWhatsAppReply } from '@/lib/whatsapp-reply';

const person = { conversationKey: 'whatsapp-mac:15550001111@s.whatsapp.net', contact: 'Alex Example' };
const group = { conversationKey: 'whatsapp-mac:120363000000000001@g.us', contact: 'Launch crew' };

const item = (chat: { conversationKey: string; contact: string }): CommsItem =>
  ({ id: `comms-${chat.contact}`, workspace: 'studio', channel: 'WhatsApp', messages: [], ...chat }) as unknown as CommsItem;
const show = (chat: { conversationKey: string; contact: string }) =>
  renderToStaticMarkup(
    <FluidProvider>
      <WhatsAppComposer item={item(chat)} to={chat.contact} onUnsaved={() => {}} />
    </FluidProvider>
  );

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

  it('copies every reply in T3\'s window, which opens no other app', async () => {
    const navigate = vi.fn();
    const copy = vi.fn(async () => {});
    vi.stubGlobal('window', { parent: {}, location: { ancestorOrigins: ['t3code://app'] } });
    try {
      expect(await openWhatsAppReply(person, 'Friday works', navigate, copy)).toBe('copied');
      const page = show(person);
      expect(page).toContain('Copy the reply');
      expect(page).not.toMatch(/Opens WhatsApp|Open in WhatsApp/);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(copy).toHaveBeenCalledWith('Friday works');
    expect(navigate).not.toHaveBeenCalled();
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
    const vault = { conversationKey: 'whatsapp:2026-olive', contact: 'Olive' };
    expect(await openWhatsAppReply(vault, 'x', navigate, vi.fn())).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(show(vault)).toBe('');
  });

  it('says how each kind of chat gets the reply', () => {
    const one = show(person);
    expect(one).toContain('data-whatsapp-reply="prefilled"');
    expect(one).toContain('Opens WhatsApp with your reply typed in. You press Send.');
    const many = show(group);
    expect(many).toContain('data-whatsapp-reply="paste"');
    expect(many).toContain('Paste it into the chat and press Send.');
  });

  it('keeps the text until a new message carries it', () => {
    const own = (id: string, text: string, isOperator = true) => ({ id, text, isOperator, sender: 'x', sentAt: null });
    const chat = { messages: [own('m1', 'Ok'), own('m2', 'Ok', false)] };
    // Typed, and never opened in WhatsApp: the same word from before is no answer
    expect(wentOut(chat, 'Ok', null)).toBe(false);
    const before = new Set(['m1']);
    expect(wentOut(chat, 'Ok', before)).toBe(false);
    expect(wentOut({ messages: [...chat.messages, own('m3', 'Not yet')] }, 'Ok', before)).toBe(false);
    expect(wentOut({ messages: [...chat.messages, own('m3', 'Ok', false)] }, 'Ok', before)).toBe(false);
    expect(wentOut({ messages: [...chat.messages, own('m3', ' Ok\n')] }, 'Ok', before)).toBe(true);
  });

  it('remembers over a change of the person that the reply was opened, until its words change', () => {
    const reply = { id: 'comms-remember', workspace: 'studio' };
    writeReply(reply, 'Friday works');
    expect(replyOpenedWith(reply)).toBeNull();
    markReplyOpened(reply, new Set(['m1', 'm2']));
    expect([...replyOpenedWith(reply)!]).toEqual(['m1', 'm2']);
    writeReply(reply, 'Friday works for me');
    expect(readReply(reply)).toBe('Friday works for me');
    expect(replyOpenedWith(reply)).toBeNull();
  });
});
