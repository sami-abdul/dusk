import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { changeDraft } from '@/components/decision/useDecisionDraft';
import { byAttr, call, click, findAll, mount, unmountAll } from '@/components/onboarding/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { CopyAction } from '@/components/rich/CopyAction';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { askAnew, askForCards } from '@/lib/closed-cards';
import { clearAllScopedDrafts, draftStorageKey, setStagedCardAttachments } from '@/lib/draft-store';
import type { InboxCard } from '@/lib/types';
import { NotSent } from '../NotSent';
import { showAbove } from '../queue-place';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: vi.fn() }));

const closed = (id: string, sender: string, resolutionNote: string | null, more: Partial<InboxCard> = {}): InboxCard =>
  ({ ...card(id, `ask-${id}`), sender, status: 'done', resolutionNote, resolvedAt: '2026-12-20T03:00:00.000Z', ...more });
const banner = closed('banner', 'Banner colour', 'marked_done_in_inbox');
const invoice = closed('invoice', 'Invoice for May', null, { status: 'hidden', resolvedAt: '2026-12-20T02:00:00.000Z' });

type Props = Parameters<typeof NotSent>[0];
let props: Props;
const open = (more: Partial<Props> = {}) => {
  props = { cards: [banner, invoice], openCardId: null, shows: () => true, covered: false, onOpen: vi.fn(), ...more };
  return mount(() => NotSent(props));
};
type Page = Awaited<ReturnType<typeof open>>;
/** The list as a person reads it. */
const read = (page: Page) => page.markup().replace(/<svg.*?<\/svg>/g, '').split(/<[^>]*>/).map((word) => word.trim()).filter(Boolean);
const row = (page: Page, id: string) => byAttr(page.view(), 'data-not-sent-card', id);
const opens = (page: Page, id: string) => findAll(row(page, id).children, (el) => el.type === 'button').map(({ props }) => props);
const write = (one: InboxCard, note: string, askChanged?: 'reply') => changeDraft(one, (now) => ({ ...now, note, askChanged }));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
});
afterEach(async () => {
  await unmountAll();
  clearAllScopedDrafts();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Not sent', () => {
  it('is not there while everything was sent', async () => {
    const page = await open();
    expect(page.view()).toBeNull();
  });

  it('says for each what was written, for which thread, and what became of its card', async () => {
    write(banner, 'Blue, please');
    write(invoice, 'It is due on Monday', 'reply');
    setStagedCardAttachments('invoice', { ask: null, files: [new File([''], 'invoice.pdf'), new File([''], 'list.csv')], uploads: {}, lane: null });
    const page = await open();
    expect(read(page)).toEqual([
      'Not sent', '2',
      'Banner colour', 'Blue, please', 'Done', 'Copy', 'Delete',
      'Invoice for May', 'It is due on Monday', 'invoice.pdf, list.csv',
      'Hidden. It may have reached the agent. Look in T3 before you send it again.', 'Copy', 'Delete',
    ]);
  });

  it('opens the card, and marks the one that is open', async () => {
    write(banner, 'Blue, please');
    const page = await open({ openCardId: 'banner' });
    const [button] = opens(page, 'banner');
    expect(button['aria-current']).toBe('true');
    await click(button);
    expect(props.onOpen).toHaveBeenCalledWith('banner');
  });

  it('gives the text of a card that is gone for copying', async () => {
    write(banner, 'Blue, please');
    const answer = vi.spyOn(api, 'closedCards').mockRejectedValue(new Error('HTTP 500'));
    askForCards(['banner'], new Set());
    await Promise.resolve();
    const page = await open({ cards: [] });
    expect([read(page), opens(page, 'banner')]).toEqual([['Not sent', '1', 'Banner colour', 'Blue, please', 'Copy', 'Delete'], []]);
    // One that closed long ago comes with its title and how it ended, and the page has nothing to open.
    answer.mockResolvedValue({ cards: [{ ...banner, sender: 'Banner, by now' }], gone: [] });
    askAnew();
    await act(async () => askForCards(['banner'], new Set()));
    expect([read(page), opens(page, 'banner')]).toEqual([['Not sent', '1', 'Banner, by now', 'Blue, please', 'Done', 'Copy', 'Delete'], []]);
    askForCards([], new Set(['banner']));
    const [copy] = findAll(page.view(), (el) => el.type === CopyAction);
    expect((copy.props.getText as () => string)()).toBe('Blue, please');
  });

  it('has nothing to copy where only a file waits', async () => {
    setStagedCardAttachments('banner', { ask: null, files: [new File([''], 'banner.png')], uploads: {}, lane: null });
    expect(read(await open())).toEqual(['Not sent', '1', 'Banner colour', 'banner.png', 'Done', 'Delete']);
  });

  it('throws it away with Delete, and offers Undo', async () => {
    write(banner, 'Blue, please');
    const page = await open();
    const [remove] = findAll(row(page, 'banner').children, (el) => el.type === Button);
    await click(remove.props);
    expect([page.view(), window.localStorage.getItem(draftStorageKey('banner'))]).toEqual([null, null]);
    const [said, { description, action }] = vi.mocked(toast).mock.calls[0] as unknown as [string, { description: string; action: { onAction: () => void } }];
    expect([said, description]).toEqual(['Deleted', '“Banner colour”']);
    await call(action.onAction);
    expect(read(page)).toContain('Blue, please');
  });

  it('leaves out what a filter of the list leaves out', async () => {
    write(banner, 'Blue, please');
    write(invoice, 'It is due on Monday');
    const page = await open({ shows: (card, { text }) => card?.id === 'invoice' && text.includes('Monday') });
    expect(read(page).slice(0, 3)).toEqual(['Not sent', '1', 'Invoice for May']);
  });

  it('leaves out hidden-group drafts when those cards are omitted from the snapshot', async () => {
    const acme = { ...banner, id: 'acme-open', status: 'open' as const, workspace: 'ws-acme', groupId: 'acme', sender: 'Acme secret' };
    write(acme, 'Private note');
    const page = await open({
      cards: [invoice],
      scope: {
        workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
        contextVisibility: {
          contexts: [
            { contextId: 'acme', label: 'Acme', description: null, workspaceIds: ['ws-acme'], hidden: true, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
            { contextId: 'ws-alpha', label: 'Alpha', description: null, workspaceIds: ['ws-alpha'], hidden: false, backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
          ],
          hiddenContextIds: ['acme'],
          hiddenWorkspaceIds: ['ws-acme'],
        },
      },
    });
    expect(page.view()).toBeNull();
  });
});

describe('the list that has it above its cards', () => {
  it('comes back at its top with what is new there, once', () => {
    const list = { scrollTop: 400 };
    // It came in under an open card, and then the list went to the row of the next one.
    showAbove(list, ['a'], { covered: true, wasCovered: true });
    expect(list.scrollTop).toBe(0);
    list.scrollTop = 300;
    showAbove(list, ['a'], { covered: false, wasCovered: true });
    expect(list.scrollTop).toBe(0);
    list.scrollTop = 500;
    showAbove(list, ['a'], { covered: true, wasCovered: false });
    showAbove(list, ['a'], { covered: false, wasCovered: true });
    expect(list.scrollTop).toBe(500);
  });

  it('never moves under the eyes of the person, who sees it the next time', () => {
    const list = { scrollTop: 400 };
    showAbove(list, ['b'], { covered: false, wasCovered: false });
    showAbove(list, ['b'], { covered: true, wasCovered: false });
    expect(list.scrollTop).toBe(400);
    showAbove(list, ['b'], { covered: false, wasCovered: true });
    expect(list.scrollTop).toBe(0);
  });
});
