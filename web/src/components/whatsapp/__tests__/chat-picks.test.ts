import { describe, expect, it } from 'vitest';
import type { WhatsAppChat } from '@dusk/shared/whatsapp';
import { addPicks, keepOrder, NO_PICKS, samePicks, searchChats, searchTexts, togglePick } from '../chat-picks';

const chat = (id: string, name: string, patch: Partial<WhatsAppChat> = {}): WhatsAppChat =>
  ({ id, name, alias: null, kind: 'person', lastMessageAt: null, archived: false, ...patch });
const dana = chat('491700000001@s.whatsapp.net', 'Dana Reyes');
const jose = chat('491700000002@s.whatsapp.net', 'José Silva');
const crew = chat('1200@g.us', 'Launch crew', { kind: 'group' });
const unknown = chat('491700000004@s.whatsapp.net', '+49 1700 000004', { alias: '~Lee' });
const chats = [dana, jose, crew, unknown];
const some = (...ids: string[]) => ({ allChats: false, chatIds: ids });
const find = (query: string) => searchChats(searchTexts(chats), query).map((found) => found.name);

describe('picking chats', () => {
  it('adds and takes out one chat', () => {
    expect(togglePick(NO_PICKS, dana.id, chats)).toEqual(some(dana.id));
    expect(togglePick(some(dana.id, jose.id), dana.id, chats)).toEqual(some(jose.id));
  });

  it('keeps the others when one chat leaves "all chats"', () => {
    expect(togglePick({ allChats: true, chatIds: [] }, crew.id, chats)).toEqual(some(dana.id, jose.id, unknown.id));
  });

  it('adds what a search found to the chats chosen before, each once', () => {
    expect(addPicks(some(crew.id, dana.id), [dana, jose])).toEqual(some(crew.id, dana.id, jose.id));
    expect(addPicks({ allChats: true, chatIds: [] }, [dana])).toEqual({ allChats: true, chatIds: [] });
  });

  it('does not take another order for a change', () => {
    expect(samePicks(some('a', 'b'), some('b', 'a'))).toBe(true);
    expect(samePicks(some('a'), some('a', 'b'))).toBe(false);
    expect(samePicks(some('a', 'b'), some('a', 'c'))).toBe(false);
    expect(samePicks({ allChats: true, chatIds: [] }, some())).toBe(false);
  });

  it('finds a chat by any part of its name, with or without accents', () => {
    expect(find('')).toHaveLength(4);
    expect(find('rey da')).toEqual(['Dana Reyes']);
    expect(find('jose')).toEqual(['José Silva']);
    expect(find('LEE')).toEqual(['+49 1700 000004']);
    expect(find('nobody')).toEqual([]);
  });

  it('finds a number however it is typed', () => {
    for (const typed of ['+49 1700 000001', '491700000001', '01700 000001', '0170-0000001', '000001']) {
      expect(find(typed), typed).toContain('Dana Reyes');
    }
    expect(find('49')).toEqual(['+49 1700 000004']);
  });

  it('finds the number of a chat known by a linked ID', () => {
    const linked = searchTexts([chat('987654321@lid', '+1 (555) 000\u20118888'), chat('987654322@lid', 'Dana Reyes')]);
    for (const typed of ['5550008888', '555-000-8888', '+1 555 0008888']) expect(searchChats(linked, typed), typed).toHaveLength(1);
    // The linked ID itself is no phone number.
    expect(searchChats(linked, '987654')).toEqual([]);
  });

  it('moves no row when the list is read again, and puts new chats first', () => {
    const later = [chat('5@g.us', 'New crew'), crew, chat(dana.id, 'Dana R.'), jose];
    expect(keepOrder(chats, later).map((entry) => entry.name)).toEqual(['New crew', 'Dana R.', 'José Silva', 'Launch crew']);
    expect(keepOrder([], later)).toEqual(later);
  });
});
