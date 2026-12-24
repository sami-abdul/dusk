import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetTyped,
  isReplyByAgent,
  markReplyByAgent,
  markReplyOpened,
  readDraftText,
  readReply,
  rememberTyped,
  replyOpenedWith,
  typedForOlderDraft,
  writeDraftText,
  writeReply,
} from '@/lib/comms-typed';
import { preserveRetiredWorkspaceDrafts } from '@/lib/draft-store';
import { draft, snapshotOf } from './comms-builders';

function storage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}

describe('what was typed and not sent', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { sessionStorage: storage(), localStorage: storage() });
    vi.stubGlobal('sessionStorage', window.sessionStorage);
    vi.stubGlobal('localStorage', window.localStorage);
  });

  // An agent that changes a draft files it under a new ID, in the same thread
  let thread = 0;
  let [first, second] = [draft({ id: 'x', contact: 'x' }), draft({ id: 'y', contact: 'y' })];
  beforeEach(() => {
    const threadId = `thread-${(thread += 1)}`;
    first = draft({ id: `first-${thread}`, contact: 'Dana Reyes', threadId, text: 'Thursday works.' });
    second = draft({ id: `second-${thread}`, contact: 'Dana Reyes', threadId, text: 'Thursday works for us.' });
  });

  it('stays with its draft, and says when the agent changed the words under it', () => {
    writeDraftText(first, 'Thursday works, thank you.');
    expect(readDraftText(first)).toEqual({ text: 'Thursday works, thank you.', sourceChanged: false });
    expect(readDraftText({ ...first, fullText: 'Friday works.' })).toEqual({ text: 'Thursday works, thank you.', sourceChanged: true });
    expect(readDraftText(second)).toEqual({ text: 'Thursday works for us.', sourceChanged: false });
  });

  it('is offered to the draft that takes the place of the one before', () => {
    expect(typedForOlderDraft(second)).toBeNull();
    writeDraftText(first, 'Thursday works, thank you.');
    rememberTyped(first, { note: 'Mention the badges.' });
    expect(typedForOlderDraft(first)).toBeNull();
    expect(typedForOlderDraft(second)).toEqual({ itemId: first.id, text: 'Thursday works, thank you.', note: 'Mention the badges.' });
    // Another person's draft in the same thread gets nothing
    expect(typedForOlderDraft({ ...second, contact: 'Tom Becker' })).toBeNull();
    forgetTyped(second);
    expect(typedForOlderDraft(second)).toBeNull();
    expect(readDraftText(first).text).toBe('Thursday works.');
  });

  it('is not offered when the agent took it over word for word', () => {
    writeDraftText(first, second.fullText);
    expect(typedForOlderDraft(second)).toBeNull();
  });

  it('is still offered after the first letter in the new draft, and after a reload', () => {
    writeDraftText(first, 'Thursday works, thank you.');
    writeDraftText(second, 'Thursday works for us!');
    expect(typedForOlderDraft(second)).toEqual({ itemId: first.id, text: 'Thursday works, thank you.', note: null });
    // The draft after that is offered the newest of the two
    const third = { ...second, id: `third-${thread}`, fullText: 'Friday works.' };
    expect(typedForOlderDraft(third)).toMatchObject({ itemId: second.id, text: 'Thursday works for us!' });
    forgetTyped(second);
    expect(typedForOlderDraft(third)).toBeNull();
    expect(readDraftText(first).text).toBe('Thursday works.');
  });

  it('stays with a draft that still waits when another one for the same person is confirmed or dropped', () => {
    const waiting = new Set([first.id, second.id]);
    writeDraftText(first, 'Thursday works, thank you.');
    expect(typedForOlderDraft(second, waiting)).toBeNull();
    forgetTyped(second, waiting);
    expect(readDraftText(first).text).toBe('Thursday works, thank you.');
    // Once the first one is replaced, its text is offered as ever
    const third = { ...second, id: `third-${thread}` };
    expect(typedForOlderDraft(third)).toMatchObject({ itemId: first.id, text: 'Thursday works, thank you.' });
  });

  it('is offered to the draft in its place, also when another one was changed after it and still waits', () => {
    writeDraftText(first, 'Thursday works, thank you.');
    writeDraftText(second, 'Thursday works for us!');
    // The agent replaced the first one. The second one waits as before
    const instead = { ...first, id: `instead-${thread}`, fullText: 'Thursday is fine.' };
    const waiting = new Set([second.id, instead.id]);
    expect(typedForOlderDraft(instead, waiting)).toEqual({ itemId: first.id, text: 'Thursday works, thank you.', note: null });
    forgetTyped(instead, waiting);
    expect(typedForOlderDraft(instead, waiting)).toBeNull();
    expect(readDraftText(second).text).toBe('Thursday works for us!');
    expect(typedForOlderDraft(instead)).toMatchObject({ itemId: second.id, text: 'Thursday works for us!' });
  });

  it('keeps the text of a draft when its note comes after another draft was changed', () => {
    writeDraftText(first, 'Thursday works, thank you.');
    writeDraftText(second, 'Thursday works for us!');
    rememberTyped(first, { note: 'Mention the badges.' });
    const third = { ...second, id: `third-${thread}`, fullText: 'Friday works.' };
    expect(typedForOlderDraft(third, new Set([second.id, third.id])))
      .toEqual({ itemId: first.id, text: 'Thursday works, thank you.', note: 'Mention the badges.' });
  });

  it('goes along when its workspace gets another name', () => {
    writeReply(first, 'My own answer');
    markReplyOpened(first, new Set(['m1']));
    writeDraftText(first, 'Thursday works, thank you.');
    const moved = { ...first, workspace: 'northwind' };
    preserveRetiredWorkspaceDrafts(
      snapshotOf([first], { workspaces: [{ id: 'studio', label: 'Studio' }] }),
      snapshotOf([moved], { workspaces: [{ id: 'northwind', label: 'Northwind' }] })
    );
    expect(readReply(moved)).toBe('My own answer');
    expect([...replyOpenedWith(moved)!]).toEqual(['m1']);
    expect(readDraftText(moved).text).toBe('Thursday works, thank you.');
    expect(typedForOlderDraft({ ...second, workspace: 'northwind' })?.text).toBe('Thursday works, thank you.');
  });

  it('stays with the message it answers when its account goes to another workspace', () => {
    const asked = { id: `asked-${thread}`, workspace: 'studio' };
    const moved = { ...asked, workspace: 'northwind' };
    writeReply(asked, 'I look at it tonight.');
    markReplyOpened(asked, new Set(['m1']));
    expect([readReply(moved), [...replyOpenedWith(moved)!]]).toEqual(['I look at it tonight.', ['m1']]);
    writeReply(moved, '');
    expect([readReply(moved), readReply(asked), replyOpenedWith(asked)]).toEqual(['', '', null]);
  });

  it('counts as an agent’s words until the box is empty, however much of them is changed', () => {
    const asked = { id: `by-agent-${thread}`, workspace: 'studio' };
    const moved = { ...asked, workspace: 'northwind' };
    writeReply(asked, 'Thursday works.');
    expect(isReplyByAgent(asked)).toBe(false);
    markReplyByAgent(asked);
    writeReply(asked, 'Friday works.');
    expect(isReplyByAgent(moved)).toBe(true);
    writeReply(asked, ' ');
    expect(isReplyByAgent(asked)).toBe(false);
  });

  it('comes along from an earlier version, whatever workspace its message is in now, and stays gone once it is sent', async () => {
    const asked = { id: 'linked:slack:D1:17', workspace: 'northwind' };
    const stored = (workspace: string, kind: string, value: string) =>
      sessionStorage.setItem(`ci.edit.${workspace}::${kind}::${asked.id}`, JSON.stringify({ value, sourceHash: '', updatedAt: 1 }));
    stored('global', 'comms-reply', 'Typed before I went back to that version');
    stored('studio', 'comms-reply', 'Typed before the update');
    stored('studio', 'comms-reply-opened', '["m1"]');
    const openPage = () => {
      vi.resetModules();
      return import('@/lib/comms-typed');
    };
    const page = await openPage();
    expect([page.readReply(asked), [...page.replyOpenedWith(asked)!]]).toEqual(['Typed before the update', ['m1']]);
    page.writeReply(asked, '');
    expect([(await openPage()).readReply(asked), sessionStorage.length]).toEqual(['', 0]);
  });
});
