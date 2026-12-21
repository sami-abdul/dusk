import { describe, expect, it } from 'vitest';
import {
  hasWhatsAppMedia,
  withoutWhatsAppMediaNote,
  isWhatsAppMediaLabel,
  WHATSAPP_MEDIA_LABELS,
  isWhatsAppMacConversation, whatsappMacConversationKey, whatsappPhoneFromChatId, whatsappReplyTarget,
} from '../whatsapp.js';

describe('WhatsApp reply target', () => {
  it('opens a person chat with the reply typed in', () => {
    const key = whatsappMacConversationKey('15550001111@s.whatsapp.net');
    const target = whatsappReplyTarget(key, 'On it, 5 + 2 & done?');
    expect(target?.kind).toBe('prefilled');
    const url = new URL(target!.href);
    expect(url.protocol).toBe('whatsapp:');
    expect(target!.href).toContain('%20');
    expect(target!.href).not.toMatch(/\+(?!\d)/);
    const params = new URLSearchParams(target!.href.split('?')[1]);
    expect(params.get('phone')).toBe('15550001111');
    expect(params.get('text')).toBe('On it, 5 + 2 & done?');
  });

  it('leaves the text out when the reply is empty', () => {
    expect(whatsappReplyTarget(whatsappMacConversationKey('15550001111@s.whatsapp.net'), '  ')?.href)
      .toBe('whatsapp://send?phone=15550001111');
  });

  it('asks to paste for a group or a linked ID', () => {
    expect(whatsappReplyTarget(whatsappMacConversationKey('120363000000000001@g.us'), 'hi'))
      .toEqual({ kind: 'paste', href: 'whatsapp://' });
    expect(whatsappReplyTarget(whatsappMacConversationKey('987654321@lid'), 'hi'))
      .toEqual({ kind: 'paste', href: 'whatsapp://' });
  });

  it('ignores conversations the desktop reader did not file', () => {
    expect(whatsappReplyTarget('whatsapp:2026-12-01-someone', 'hi')).toBeNull();
    expect(whatsappReplyTarget(null, 'hi')).toBeNull();
    expect(isWhatsAppMacConversation('whatsapp-mac:x@g.us')).toBe(true);
  });

  it('reads a phone number only from a person chat ID', () => {
    expect(whatsappPhoneFromChatId('923001234567@s.whatsapp.net')).toBe('923001234567');
    expect(whatsappPhoneFromChatId('status@broadcast')).toBeNull();
    expect(whatsappPhoneFromChatId('12@s.whatsapp.net')).toBeNull();
  });

  it('tells the media notes Dusk writes from typed text', () => {
    expect(isWhatsAppMediaLabel('[Voice note]')).toBe(true);
    expect(isWhatsAppMediaLabel(WHATSAPP_MEDIA_LABELS[1])).toBe(true);
    expect(isWhatsAppMediaLabel('<Media omitted>')).toBe(false);
    expect(isWhatsAppMediaLabel('[file]')).toBe(false);
    expect(hasWhatsAppMedia('[Photo] the receipt')).toBe(true);
    expect(hasWhatsAppMedia('[Voice note]')).toBe(true);
    expect(hasWhatsAppMedia('[Photo]graphy')).toBe(false);
    expect(hasWhatsAppMedia('see [Photo] below')).toBe(false);
    expect(isWhatsAppMediaLabel('[Sticker]')).toBe(false);
    expect(hasWhatsAppMedia('[Sticker]')).toBe(false);
    expect(withoutWhatsAppMediaNote('[Photo] the receipt')).toBe('the receipt');
    expect(withoutWhatsAppMediaNote('[Voice note]')).toBe('[Voice note]');
    expect(withoutWhatsAppMediaNote('see [Photo] below')).toBe('see [Photo] below');
  });
});
