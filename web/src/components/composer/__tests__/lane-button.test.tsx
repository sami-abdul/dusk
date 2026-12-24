import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { CardDetail } from '@/components/inbox/CardDetail';
import { setStagedCardAttachments } from '@/lib/draft-store';
import { FluidProvider } from '@/lib/fluid-provider';
import { card, installSessionStorage, loadPage } from './card-harness';

const ask = { ...card('card-1', 'ask-1'), metadata: {} };
const choose = (lane: 'max' | null) => setStagedCardAttachments(ask.id, { askMessageId: 'ask-1', files: [], uploads: {}, lane });

/** The reply field of a thread that has a plan and a model, and was last told "min lane". */
function field(state: { lanes?: boolean }) {
  const props = {
    card: ask, nowMs: Date.parse('2026-12-20T03:00:00.000Z'), workspaceLabel: 'Alpha', threadCount: 1, onSnapshot: () => undefined,
    snapshot: {
      cards: [ask], workspaces: [], workstreams: [{ threadId: ask.threadId, activeProvider: 'claude', activeModel: 'claude-opus-5-5', lane: 'min', openPrs: [] }],
      projects: [], trackers: [], subscriptions: [], voiceStatus: { available: false }, ...state,
    },
  } as unknown as ComponentProps<typeof CardDetail>;
  const html = renderToStaticMarkup(<FluidProvider><CardDetail {...props} /></FluidProvider>);
  return html.slice(html.indexOf('data-prompt-composer'));
}

afterEach(() => {
  choose(null);
  vi.unstubAllGlobals();
});

it('ends with the plan and the model where the agents know no lane', () => {
  installSessionStorage();
  for (const state of [{}, { lanes: false }]) {
    expect(field(state)).toContain('data-model-pill');
    expect(field(state)).not.toMatch(/\blane\b/i);
  }
});

it('offers a lane where the agents know one', () => {
  installSessionStorage();
  expect(field({ lanes: true })).toMatch(/data-lane-pill="current".*>min<.* lane</s);
  choose('max');
  expect(field({ lanes: true })).toMatch(/data-lane-pill="max".*>max<.* on send/s);
});

it('sends no lane that was chosen before the kit went', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  choose('max');
  expect(field({})).not.toMatch(/\blane\b/i);
  const enqueue = vi.fn();
  const page = await loadPage({ enqueue });
  await page.show(ask);
  expect(page.seen.reply).toMatchObject({ lane: null, dirty: false });
  await page.React.act(async () => page.seen.decision!.setNote('Use the blue one.'));
  expect(await page.seen.reply!.submit()).toBe(true);
  expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ lane: null, outgoingText: 'Use the blue one.' }));
  await page.close();
});
