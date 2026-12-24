import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { FluidProvider } from '@/lib/fluid-provider';
import { card, installSessionStorage } from './card-harness';

/** The reply field of a thread that has a plan and a model, and was last told "min lane". */
function field(snapshot: { lanes?: boolean }, lane: 'max' | null = null) {
  installSessionStorage();
  const ask = card('card-1', 'ask-1');
  const workstream = { threadId: ask.threadId, activeProvider: 'claude', activeModel: 'claude-opus-5-5', lane: 'min' };
  const props = {
    card: ask, onSnapshot: () => undefined, keysEnabled: false, reply: { note: '', files: [], uploads: {}, open: true, lane },
    snapshot: { workstreams: [workstream], subscriptions: [], voiceStatus: { available: false }, ...snapshot },
  } as unknown as PromptComposerProps;
  const html = renderToStaticMarkup(<FluidProvider><PromptComposer {...props} /></FluidProvider>);
  vi.unstubAllGlobals();
  return html;
}

it('ends with the plan and the model where the agents know no lane, also with a lane kept from before', () => {
  for (const html of [field({}), field({ lanes: false }), field({}, 'max')]) {
    expect(html).toContain('data-model-pill');
    expect(html).not.toMatch(/\blane\b/i);
  }
});

it('offers a lane where the agents know one', () => {
  expect(field({ lanes: true })).toMatch(/data-lane-pill="current".*>min<.* lane</s);
  expect(field({ lanes: true }, 'max')).toMatch(/data-lane-pill="max".*>max<.* on send/s);
});
