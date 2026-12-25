import { act, type CSSProperties } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DuskDemoCard, SampleProgress } from '../DuskDemoCard';
import { SampleInboxStep } from '../SampleInboxStep';
import {
  completedCount,
  demoKeyActions,
  initialSampleInbox,
  nextTask,
  SAMPLE_ASKS,
  SAMPLE_COPY,
  SAMPLE_TRANSCRIPT,
  sampleInboxReducer,
  type SampleInboxState,
} from '../sample-inbox';
import { APPROVE_ADVANCE_MS, TAP_LISTEN_MS, TRANSCRIBE_MS, useSampleInbox, type SampleInboxController } from '../useSampleInbox';
import { byAttr, click, hasAttr, mount, press, stubWindow, unmountAll } from './harness';
import { renderToStaticMarkup } from 'react-dom/server';

const http = vi.fn<typeof fetch>();

let win: ReturnType<typeof stubWindow>;

beforeEach(() => {
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow();
});

afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const reduce = (state: SampleInboxState, ...actions: Parameters<typeof sampleInboxReducer>[1][]) =>
  actions.reduce(sampleInboxReducer, state);

describe('sample inbox reducer', () => {
  it('approves once and replays the celebration only for a new approval', () => {
    const approved = reduce(initialSampleInbox, { type: 'open', view: 'approve' }, { type: 'approve' });
    expect(approved).toMatchObject({ view: 'approve', selected: 0, celebrate: 1, done: { approve: true } });
    expect(sampleInboxReducer(approved, { type: 'approve' })).toBe(approved);
    expect(nextTask(approved)).toBe('voice');
  });

  it('records a voice reply: listening, transcribing, then queued', () => {
    let state = reduce(initialSampleInbox, { type: 'voice-start', source: 'hold' });
    expect(state).toMatchObject({ view: 'voice', voicePhase: 'listening', voiceSource: 'hold' });
    expect(sampleInboxReducer(state, { type: 'voice-start', source: 'tap' })).toBe(state);
    expect(sampleInboxReducer(state, { type: 'back' })).toBe(state);
    state = reduce(state, { type: 'voice-stop' }, { type: 'voice-transcribed' });
    expect(state).toMatchObject({ voicePhase: 'queued', done: { voice: true } });
    expect(sampleInboxReducer(initialSampleInbox, { type: 'voice-transcribed' })).toBe(initialSampleInbox);
  });

  it('hides the noise first, and offers the rule for later ones after it', () => {
    const open = reduce(initialSampleInbox, { type: 'open', view: 'teach' });
    expect(sampleInboxReducer(open, { type: 'always' })).toBe(open);
    const hidden = reduce(open, { type: 'hide' });
    expect(hidden).toMatchObject({ always: false, done: { teach: true } });
    expect(completedCount(hidden)).toBe(1);
    expect(sampleInboxReducer(hidden, { type: 'hide' })).toBe(hidden);
    const always = reduce(hidden, { type: 'always' });
    expect(always).toEqual({ ...hidden, always: true });
    expect(sampleInboxReducer(always, { type: 'reset' })).toBe(initialSampleInbox);
  });
});

describe('sample inbox keys', () => {
  const k = (state: SampleInboxState, key: string, extra: Partial<Parameters<typeof demoKeyActions>[1]> = {}) =>
    demoKeyActions(state, { key, type: 'down', ...extra });

  it('holds Space to talk and releases to stop', () => {
    expect(k(initialSampleInbox, ' ', { code: 'Space' })).toEqual([{ type: 'voice-start', source: 'hold' }]);
    expect(k(initialSampleInbox, ' ', { code: 'Space', repeat: true })).toEqual([]);
    const listening = reduce(initialSampleInbox, { type: 'voice-start', source: 'hold' });
    expect(demoKeyActions(listening, { key: ' ', code: 'Space', type: 'up' })).toEqual([{ type: 'voice-stop' }]);
    const tapped = reduce(initialSampleInbox, { type: 'voice-start', source: 'tap' });
    expect(demoKeyActions(tapped, { key: ' ', code: 'Space', type: 'up' })).toEqual([]);
    // Typing a space in a field is just typing.
    expect(k(initialSampleInbox, ' ', { code: 'Space', typing: true })).toBeNull();
  });

  it('leaves Escape to the shell on the queue and steps back from a card', () => {
    expect(k(initialSampleInbox, 'Escape')).toBeNull();
    expect(k(reduce(initialSampleInbox, { type: 'open', view: 'voice' }), 'Escape')).toEqual([{ type: 'back' }]);
  });

  it('opens the noise card with X, hides it with X there, and acts on the card with Enter', () => {
    expect(k(initialSampleInbox, 'x')).toEqual([{ type: 'open', view: 'teach' }]);
    expect(k(initialSampleInbox, 'Enter')).toEqual([{ type: 'open', view: 'approve' }]);
    const approve = reduce(initialSampleInbox, { type: 'open', view: 'approve' });
    expect(k(approve, 'Enter')).toEqual([{ type: 'approve' }]);
    expect(k(reduce(approve, { type: 'approve' }), 'Enter')).toEqual([{ type: 'open', view: 'voice' }]);
    const voice = reduce(initialSampleInbox, { type: 'open', view: 'voice' });
    expect(k(voice, 'Enter')).toEqual([{ type: 'voice-start', source: 'tap' }]);
    const teach = reduce(initialSampleInbox, { type: 'open', view: 'teach' });
    expect([k(teach, 'x'), k(teach, 'Enter')]).toEqual([[{ type: 'hide' }], [{ type: 'hide' }]]);
    expect(k(reduce(teach, { type: 'hide' }), 'Enter')).toEqual([{ type: 'always' }]);
    expect(k(reduce(teach, { type: 'hide' }, { type: 'always' }), 'Enter')).toBeNull();
    expect(['x', 'Enter'].map((key) => k(teach, key, { repeat: true }))).toEqual([[], []]);
    expect(k(teach, 'Enter', { onControl: true })).toBeNull();
    expect(k(teach, 'x', { typing: true })).toBeNull();
    expect(k(initialSampleInbox, 'Enter', { modifier: true })).toBeNull();
  });

  it('moves through the queue with the arrows and j/k', () => {
    expect(k(initialSampleInbox, 'ArrowDown')).toEqual([{ type: 'select', index: 1 }]);
    expect(k(initialSampleInbox, 'k')).toEqual([{ type: 'select', index: -1 }]);
    expect(sampleInboxReducer(initialSampleInbox, { type: 'select', index: -1 }).selected).toBe(0);
    expect(sampleInboxReducer(initialSampleInbox, { type: 'select', index: 9 }).selected).toBe(2);
  });
});

describe('the sample inbox card', () => {
  let demo: SampleInboxController;
  const mountDemo = (listenOnWindow = false) =>
    mount(() => {
      demo = useSampleInbox({ listenOnWindow });
      return DuskDemoCard({ state: demo.state, dispatch: demo.dispatch, touch: false });
    });
  const spaceEvent = () => ({ key: ' ', code: 'Space', repeat: false, metaKey: false, ctrlKey: false, altKey: false, target: null, preventDefault: vi.fn() });

  it('approves the defaults with a celebration, then moves on to the voice card', async () => {
    vi.useFakeTimers();
    const card = await mountDemo();
    await click(byAttr(card.view(), 'data-demo-card', 'approve'));
    // It is clear what the press approves: each question stands with its safe default.
    for (const { ask, safe } of SAMPLE_ASKS) expect(card.markup()).toContain(`<strong>${ask}</strong><span class="onb-ask-safe">Safe default: ${safe}</span>`);
    await click(byAttr(card.view(), 'data-demo-approve', true));
    expect(demo.state).toMatchObject({ celebrate: 1, done: { approve: true } });
    const html = card.markup();
    expect(html).toContain('Answered');
    expect(html).toContain('onb-confetti');
    expect(html.match(/onb-ask-number" data-done="true"/g)).toHaveLength(SAMPLE_ASKS.length);
    await act(async () => vi.advanceTimersByTime(APPROVE_ADVANCE_MS));
    expect(demo.state.view).toBe('voice');
    expect(http).not.toHaveBeenCalled();
  });

  it('holds Space to record, shows the waveform, and queues the transcript without sending', async () => {
    vi.useFakeTimers();
    const card = await mountDemo();
    const down = spaceEvent();
    await act(async () => void demo.handleKey(down, 'down'));
    expect(down.preventDefault).toHaveBeenCalled();
    expect(demo.state).toMatchObject({ view: 'voice', voicePhase: 'listening' });
    expect(card.markup()).toContain('onb-wave');
    const reply = () => (byAttr(card.view(), 'data-demo-reply', true).style as CSSProperties).visibility;
    expect(reply()).toBe('hidden');
    // Holding longer than a tap does not stop on its own.
    await act(async () => vi.advanceTimersByTime(TAP_LISTEN_MS * 2));
    expect(demo.state.voicePhase).toBe('listening');
    await act(async () => void demo.handleKey(spaceEvent(), 'up'));
    expect(demo.state.voicePhase).toBe('transcribing');
    await act(async () => vi.advanceTimersByTime(TRANSCRIBE_MS));
    expect(demo.state.voicePhase).toBe('queued');
    expect(reply()).toBe('visible');
    expect(card.markup()).toContain(SAMPLE_TRANSCRIPT);
    expect(card.markup()).toContain('This is a sample, so nothing was sent.');
    expect(http).not.toHaveBeenCalled();
  });

  it('records from a mic tap and stops by itself', async () => {
    vi.useFakeTimers();
    const card = await mountDemo();
    await click(byAttr(card.view(), 'data-demo-card', 'voice'));
    await click(byAttr(card.view(), 'data-demo-mic', true));
    expect(demo.state).toMatchObject({ voicePhase: 'listening', voiceSource: 'tap' });
    await act(async () => vi.advanceTimersByTime(TAP_LISTEN_MS));
    await act(async () => vi.advanceTimersByTime(TRANSCRIBE_MS));
    expect(demo.state.voicePhase).toBe('queued');
  });

  it('hides the noise with X, then its thread, and says that a sample saves no rule', async () => {
    const card = await mountDemo();
    const x = () => act(async () => void demo.handleKey({ ...spaceEvent(), key: 'x', code: 'KeyX' }, 'down'));
    await x();
    expect(demo.state.view).toBe('teach');
    await x();
    expect(card.markup()).toContain('this card is in Closed now.');
    expect(card.markup()).toContain('Always hide this thread');
    await click(byAttr(card.view(), 'data-demo-teach', true));
    expect(demo.state).toMatchObject({ always: true, done: { teach: true } });
    expect(card.markup()).toContain('This is a sample, so no rule was saved.');
    expect(card.markup()).not.toContain('Rule saved');
    await act(async () => void demo.handleKey({ ...spaceEvent(), key: 'Escape', code: 'Escape' }, 'down'));
    expect(card.markup()).toContain('2 of 12 threads need you');
  });

  it('listens on the window when standalone, and stops talking when the window loses focus', async () => {
    await mountDemo(true);
    await press(win, 'keydown', { key: ' ', code: 'Space' });
    expect(demo.state.voicePhase).toBe('listening');
    await act(async () => {
      for (const fn of win.listeners.get('blur') ?? []) fn({});
    });
    expect(demo.state.voicePhase).toBe('transcribing');
  });

  it('offers to start over once all three are done, without claiming Enter', async () => {
    const card = await mountDemo();
    expect(hasAttr(card.view(), 'data-demo-reset')).toBe(false);
    await act(async () => {
      for (const action of [
        { type: 'approve' },
        { type: 'voice-start', source: 'tap' },
        { type: 'voice-stop' },
        { type: 'voice-transcribed' },
        { type: 'hide' },
        { type: 'back' },
      ] as const) {
        demo.dispatch(action);
      }
    });
    expect(completedCount(demo.state)).toBe(3);
    expect(hasAttr(card.view(), 'data-demo-open-next')).toBe(false);
    const reset = byAttr(card.view(), 'data-demo-reset', true);
    expect(card.markup()).not.toMatch(/data-demo-reset[^>]*>[^<]*<kbd/);
    await click(reset);
    expect(demo.state).toEqual(initialSampleInbox);
    expect(hasAttr(card.view(), 'data-demo-open-next')).toBe(true);
  });

  it('ticks off the three tries in the progress row', () => {
    const all = reduce(
      initialSampleInbox,
      { type: 'approve' },
      { type: 'voice-start', source: 'tap' },
      { type: 'voice-stop' },
      { type: 'voice-transcribed' },
      { type: 'hide' }
    );
    const html = renderToStaticMarkup(<SampleProgress state={all} />);
    expect(html).toContain('data-demo-progress="3"');
    expect(html).toContain('3/3');
    expect(renderToStaticMarkup(<SampleProgress state={initialSampleInbox} />)).toContain('0/3');
  });

  it('notes free-text answers on card 1 and shows Return only on the button Return presses', async () => {
    expect(SAMPLE_COPY.approve.copy).toBe(
      'Approve every safe default at one press. On your own cards you can also answer in your own words.'
    );
    const step = await mount(() => {
      demo = useSampleInbox({ listenOnWindow: false });
      return SampleInboxStep({ demo, touch: false, onContinue: vi.fn() });
    });
    // Reach 3/3 on the teach card before pressing "Always hide this thread".
    await act(async () => {
      for (const action of [
        { type: 'approve' },
        { type: 'voice-start', source: 'tap' },
        { type: 'voice-stop' },
        { type: 'voice-transcribed' },
        { type: 'open', view: 'teach' },
        { type: 'hide' },
      ] as const) {
        demo.dispatch(action);
      }
    });
    // Return presses "Always hide this thread", so only that button shows the Return cap.
    const beforeAlways = step.markup();
    expect(beforeAlways.match(/<kbd class="onb-cap"[^>]*>↵<\/kbd>/g)).toHaveLength(1);
    expect(byAttr(step.view(), 'data-onb-continue', true)['aria-keyshortcuts']).toBeUndefined();
    await act(async () => demo.dispatch({ type: 'always' }));
    // Once hidden from now on, Return moves on to "Set up mine" and only that button shows the cap.
    const afterAlways = step.markup();
    expect(afterAlways.match(/<kbd class="onb-cap"[^>]*>↵<\/kbd>/g)).toHaveLength(1);
    expect(byAttr(step.view(), 'data-onb-continue', true)['aria-keyshortcuts']).toBe('Enter');
    await act(async () => demo.dispatch({ type: 'back' }));
    // Back on the list at 3/3, Return moves on to "Set up mine" and "Start over" has no cap.
    const backOnList = step.markup();
    expect(backOnList.match(/<kbd class="onb-cap"[^>]*>↵<\/kbd>/g)).toHaveLength(1);
    expect(byAttr(step.view(), 'data-onb-continue', true)['aria-keyshortcuts']).toBe('Enter');
  });
});
