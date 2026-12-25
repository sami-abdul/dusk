import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ComposerFrame } from '@/components/comms/ComposerFrame';
import { DraftComposer, WholeDraft, type DraftComposerProps } from '@/components/comms/DraftComposer';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { commsApi } from '@/lib/comms-api';
import { holdDraft, isDraftHeld } from '@/lib/comms-held-drafts';
import { typedForDraft, writeDraftText } from '@/lib/comms-typed';
import { draft, snapshotOf } from '@/lib/__tests__/comms-builders';
import type { CommsItem } from '@/lib/types';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

describe('a draft that closed while the operator was in the middle of it', () => {
  let check: Mock<typeof commsApi.laterActivity>;
  let count = 0;

  beforeEach(() => {
    installBrowser();
    check = vi.spyOn(commsApi, 'laterActivity').mockResolvedValue({ state: 'clear' }) as unknown as typeof check;
    vi.spyOn(toast, 'success').mockReturnValue('ok');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The composer of a draft that was copied, or only read, first open and then closed by a sync. */
  const open = async (copied = true, before: (item: CommsItem) => void = () => {}) => {
    const item = draft({ id: `closing-${(count += 1)}`, contact: 'Dana Reyes', threadId: `thread-${count}`, text: 'Thursday works for us.' });
    const props: DraftComposerProps = {
      item, closed: false, waiting: new Set([item.id]), to: 'Dana Reyes', account: null, offline: false, stamp: '1',
      onSnapshot: vi.fn(), onConfirmed: vi.fn(), onUnsaved: vi.fn(),
    };
    if (copied) holdDraft(item.id, { mayBeOut: true });
    before(item);
    const view = await mount(() => WholeDraft(props));
    const after = () => WholeDraft({ ...props, closed: true, waiting: new Set() });
    return { ...view, item, props, isHeld: () => isDraftHeld(item.id), close: () => view.again(after), comeBack: () => mount(after) };
  };
  const slide = (tree: unknown) =>
    (find(tree, (_, kind) => kind === GlassSlideToConfirm)!.onConfirm as () => Promise<void>)();
  const said = (tree: unknown) => {
    const frame = find(tree, (_, kind) => kind === ComposerFrame)!;
    return [(frame.chip as { label: string }).label, wordsOf(frame.hint), wordsOf(find(tree, (_, kind) => kind === GlassSlideToConfirm)!.children)];
  };

  it('asks whether it was sent, and lets go of it at a press', async () => {
    const { now, close, isHeld } = await open();
    expect(said(now())).toEqual(['Draft, not sent', 'Copy it and send it in WhatsApp yourself. Then slide, and the agent knows.', 'Slide after sending']);
    await close();
    expect(said(now())).toEqual(['Draft, closed', 'This draft closed meanwhile. If you sent it, slide, and the agent knows.', 'Slide if you sent it']);
    expect(isHeld()).toBe(true);
    await press(withData(now(), 'data-not-sent'));
    expect(isHeld()).toBe(false);
  });

  it('asks no more when it waits to be checked again', async () => {
    const { now, again, close, props } = await open();
    await close();
    expect(said(now())[0]).toBe('Draft, closed');
    await again(() => WholeDraft(props));
    expect(said(now())[0]).toBe('Draft, not sent');
  });

  it('offers the changes to the draft before it only while it waits', async () => {
    const { now, close } = await open(true, (item) => writeDraftText({ ...item, id: 'the-one-before' }, 'Friday works for us.'));
    expect(withData(now(), 'data-take-older')).not.toBeNull();
    await close();
    expect(withData(now(), 'data-take-older')).toBeNull();
  });

  it('asks nothing when it was confirmed elsewhere or is gone from T3, also when T3 said something else before', async () => {
    for (const state of ['sent', 'gone'] as const) {
      const { now, close, isHeld } = await open();
      check.mockResolvedValue({ state });
      await close();
      expect([said(now())[0], isHeld()], state).toEqual(['Draft, not sent', false]);
      check.mockResolvedValue({ state: 'clear' });
    }
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says that it is marked sent when the answer to the slide got lost, so nobody slides the next one instead', async () => {
    vi.spyOn(api, 'confirmComms').mockRejectedValue(new TypeError('Failed to fetch'));
    for (const walksOn of [false, true]) {
      const { now, close, comeBack, unmount, item, isHeld } = await open();
      writeDraftText(item, 'Thursday, gladly.');
      await act(async () => void (await slide(now()).catch(() => undefined)));
      check.mockResolvedValue({ state: 'sent' });
      if (walksOn) await unmount();
      await (walksOn ? comeBack() : close());
      expect(toast.success).toHaveBeenLastCalledWith('Marked sent for Dana Reyes', { description: '“Thursday works for us.” The agent was told.' });
      expect(toast.success).toHaveBeenCalledTimes(walksOn ? 2 : 1);
      // What was typed for it went out with it, so the next draft does not offer it
      expect([isHeld(), typedForDraft(item)]).toEqual([false, null]);
      check.mockResolvedValue({ state: 'clear' });
    }
  });

  it('waits for a Copy that is still on its way', async () => {
    let answer!: (value: Awaited<ReturnType<typeof commsApi.laterActivity>>) => void;
    check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } });
    const { now, close, isHeld } = await open(false);
    await press(withData(now(), 'data-copy-draft'));
    await close();
    expect([said(now())[0], isHeld()]).toEqual(['Draft, not sent', true]);
    await act(async () => answer({ state: 'clear' }));
    expect([said(now())[0], isHeld()]).toEqual(['Draft, closed', true]);
  });

  it('counts as copied when most of it is copied or cut by hand, and not for a word out of it', async () => {
    for (const how of ['onCopy', 'onCut']) {
      const { now, item, isHeld } = await open(false);
      const takeByHand = (selectionStart: number, selectionEnd: number) =>
        press(withData(now(), 'data-draft-editor'), how, { currentTarget: { selectionStart, selectionEnd, value: item.fullText } });
      await takeByHand(0, 8);
      expect(isHeld(), how).toBe(false);
      await takeByHand(0, item.fullText.length);
      expect(isHeld(), how).toBe(true);
    }
  });

  it('asks nothing while its confirmation is on the way', async () => {
    let answer!: (value: Awaited<ReturnType<typeof api.confirmComms>>) => void;
    vi.spyOn(api, 'confirmComms').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { now, close, props, isHeld } = await open();
    let sliding!: Promise<void>;
    await act(async () => void (sliding = slide(now())));
    await close();
    expect([said(now())[0], isHeld()]).toEqual(['Draft, not sent', true]);
    await act(async () => {
      answer({ ok: true, snapshot: snapshotOf([]) });
      await sliding;
    });
    expect([vi.mocked(props.onConfirmed).mock.calls.length, isHeld()]).toEqual([1, false]);
  });
});

describe('the note that asks the agent for a change', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Whether Return reaches the field's own rule, which sends. */
  const returnSends = async (finger: boolean, metaKey = false) => {
    installBrowser();
    Object.assign(window, { matchMedia: () => ({ matches: finger, addEventListener() {}, removeEventListener() {} }) });
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    const item = draft({ id: 'asking', contact: 'Dana Reyes', threadId: 'thread-asking', text: 'Thursday works for us.' });
    const { now, unmount } = await mount(() => WholeDraft({
      item, closed: false, waiting: new Set([item.id]), to: 'Dana Reyes', account: null, offline: false, stamp: '1',
      onSnapshot: vi.fn(), onConfirmed: vi.fn(), onUnsaved: vi.fn(),
    }));
    await press(withData(now(), 'data-ask-changes'));
    const field = withData(now(), 'data-revision-composer')!.textareaProps as { onKeyDownCapture: (event: object) => void };
    const stopPropagation = vi.fn();
    field.onKeyDownCapture({ key: 'Enter', metaKey, ctrlKey: false, stopPropagation });
    await unmount();
    return stopPropagation.mock.calls.length === 0;
  };

  it('gets a new line from Return with a finger, and still goes out with Cmd', async () => {
    expect(await returnSends(false)).toBe(true);
    expect(await returnSends(true)).toBe(false);
    expect(await returnSends(true, true)).toBe(true);
  });

  it('holds Copy and Slide when a draft has missing links, as for a cut draft', () => {
    installBrowser();
    const item: CommsItem = {
      ...draft({ id: 'missing-links', contact: 'Dana Reyes', threadId: 'thread-missing', text: 'The plan is in this file (link missing).' }),
      missingLinks: true,
    };
    const html = renderToStaticMarkup(
      <DraftComposer
        item={item}
        closed={false}
        waiting={new Set([item.id])}
        to="Dana Reyes"
        account={null}
        offline={false}
        stamp="1"
        onSnapshot={vi.fn()}
        onConfirmed={vi.fn()}
        onUnsaved={vi.fn()}
      />
    );
    expect(html).toContain('data-draft-missing-links');
    expect(html).toContain('Draft, link missing');
    expect(html).toContain('The plan is in this file (link missing).');
    expect(html).not.toContain('data-copy-draft');
    expect(html).not.toContain('data-confirm-slider');
  });
});
