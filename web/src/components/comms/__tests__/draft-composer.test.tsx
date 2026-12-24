import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ComposerFrame } from '@/components/comms/ComposerFrame';
import { DraftComposer, type DraftComposerProps } from '@/components/comms/DraftComposer';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { api } from '@/lib/api';
import { beginDraft, endDraft } from '@/lib/comms-begun-replies';
import { commsApi } from '@/lib/comms-api';
import { draft, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

describe('a draft that closed while the operator was in the middle of it', () => {
  let check: Mock<typeof commsApi.laterActivity>;
  let count = 0;

  beforeEach(() => {
    installBrowser();
    check = vi.spyOn(commsApi, 'laterActivity').mockResolvedValue({ state: 'clear' }) as unknown as typeof check;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The composer of a draft that was copied, first open and then closed by a sync. */
  const open = async () => {
    const item = draft({ id: `closing-${(count += 1)}`, contact: 'Dana Reyes', threadId: 'thread-1', text: 'Thursday works for us.' });
    const props: DraftComposerProps = {
      item, closed: false, waiting: new Set([item.id]), to: 'Dana Reyes', account: null, offline: false, stamp: '1',
      onSnapshot: vi.fn(), onConfirmed: vi.fn(), onLetGo: vi.fn(), onUnsaved: vi.fn(),
    };
    beginDraft(item.id);
    const view = await mount(() => DraftComposer(props));
    return { ...view, props, close: (more: Partial<DraftComposerProps> = {}) => view.again(() => DraftComposer({ ...props, closed: true, waiting: new Set(), ...more })) };
  };
  const said = (tree: unknown) => {
    const frame = find(tree, (_, kind) => kind === ComposerFrame)!;
    return [(frame.chip as { label: string }).label, wordsOf(frame.hint), wordsOf(find(tree, (_, kind) => kind === GlassSlideToConfirm)!.children)];
  };

  it('asks whether it was sent, and lets go of it at a press', async () => {
    const { now, close, props } = await open();
    expect(said(now())).toEqual(['Draft, not sent', 'Copy it and send it in WhatsApp yourself. Then slide, and the agent knows.', 'Slide after sending']);
    await close();
    expect(said(now())).toEqual(['Draft, closed', 'This draft closed meanwhile. If you sent it, slide, and the agent knows.', 'Slide if you sent it']);
    expect(props.onLetGo).not.toHaveBeenCalled();
    await press(withData(now(), 'data-not-sent'));
    expect(props.onLetGo).toHaveBeenCalledWith(props.item.id);
  });

  it('asks nothing when it was confirmed elsewhere or is gone from T3, also when T3 said something else before', async () => {
    for (const state of ['sent', 'gone'] as const) {
      const { now, close, props } = await open();
      check.mockResolvedValue({ state });
      await close();
      expect(said(now())[0], state).toBe('Draft, not sent');
      expect(props.onLetGo, state).toHaveBeenCalledWith(props.item.id);
      check.mockResolvedValue({ state: 'clear' });
    }
  });

  it('asks nothing while its confirmation is on the way', async () => {
    let answer!: (value: Awaited<ReturnType<typeof api.confirmComms>>) => void;
    vi.spyOn(api, 'confirmComms').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { now, close, props } = await open();
    const slider = find(now(), (_, kind) => kind === GlassSlideToConfirm)!;
    let sliding!: Promise<void>;
    await act(async () => void (sliding = (slider.onConfirm as () => Promise<void>)()));
    await close();
    expect(said(now())[0]).toBe('Draft, not sent');
    await act(async () => {
      answer({ ok: true, snapshot: snapshotOf([]) });
      await sliding;
    });
    expect(props.onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('goes away by itself when it was only to be changed and that is over', async () => {
    const { close, props } = await open();
    endDraft(props.item.id);
    await close();
    expect(props.onLetGo).toHaveBeenCalledWith(props.item.id);
  });
});
