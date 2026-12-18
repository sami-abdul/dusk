import { describe, expect, it } from 'vitest';
import { trackFocusSource } from '../focus-source';

function fakeDocument() {
  const target = new EventTarget();
  const dataset: Record<string, string | undefined> = {};
  const doc = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    documentElement: { dataset },
    activeElement: null as { contains: () => boolean } | null,
  };
  const fire = (type: string) => target.dispatchEvent(new Event(type));
  /** Says whether the next press lands on the element that holds focus. */
  const pressLandsOnFocus = (lands: boolean) => {
    doc.activeElement = { contains: () => lands };
  };
  return { doc: doc as unknown as Parameters<typeof trackFocusSource>[0], dataset, fire, pressLandsOnFocus };
}

describe('trackFocusSource', () => {
  it('marks focus that follows a pointer press as pointer focus', () => {
    const { doc, dataset, fire } = fakeDocument();
    trackFocusSource(doc);
    fire('pointerdown');
    fire('mousedown');
    fire('focusin');
    expect(dataset.focusFrom).toBe('pointer');
  });

  it('marks focus that follows a key as keyboard focus, even after a click', () => {
    const { doc, dataset, fire } = fakeDocument();
    trackFocusSource(doc);
    fire('focusin');
    expect(dataset.focusFrom).toBe('keyboard');
    fire('pointerdown');
    fire('focusin');
    expect(dataset.focusFrom).toBe('pointer');
    fire('keydown');
    fire('focusin');
    expect(dataset.focusFrom).toBe('keyboard');
  });

  it('keeps the mark when a key is pressed without focus moving', () => {
    const { doc, dataset, fire } = fakeDocument();
    trackFocusSource(doc);
    fire('touchstart');
    fire('focusin');
    fire('keydown');
    expect(dataset.focusFrom).toBe('pointer');
  });

  it('marks a press on the element that already holds focus, which fires no focus event', () => {
    const { doc, dataset, fire, pressLandsOnFocus } = fakeDocument();
    trackFocusSource(doc);
    fire('keydown');
    fire('focusin');
    expect(dataset.focusFrom).toBe('keyboard');
    pressLandsOnFocus(false);
    fire('pointerdown');
    expect(dataset.focusFrom).toBe('keyboard');
    pressLandsOnFocus(true);
    fire('pointerdown');
    expect(dataset.focusFrom).toBe('pointer');
  });

  it('stops listening once removed', () => {
    const { doc, dataset, fire } = fakeDocument();
    const stop = trackFocusSource(doc);
    fire('pointerdown');
    fire('focusin');
    stop();
    fire('keydown');
    fire('focusin');
    expect(dataset.focusFrom).toBe('pointer');
  });
});
