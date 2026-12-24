import { act, Children, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { InputMessage } from '@/components/ui/input-message';
import { notifyNothingSent } from '@/lib/shortcut-guard';
import { card, installSessionStorage } from './card-harness';

vi.mock('@/lib/shortcut-guard', async (load) => ({ ...(await load<object>()), notifyNothingSent: vi.fn() }));

/** Presses Enter in the reply field of a card. `submit` says whether the text went out. */
async function pressEnter(submit: () => Promise<boolean>, sending = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  const props = {
    card: card('card-1', 'ask-1'), snapshot: { workstreams: [], subscriptions: [], voiceStatus: { available: false } }, onSnapshot: () => undefined, keysEnabled: false,
    reply: { note: 'Use the blue one.', files: [], uploads: {}, open: true, sending, submit },
  } as unknown as PromptComposerProps;
  let view: ReactNode;
  function Field() {
    view = (PromptComposer as unknown as { render: (props: PromptComposerProps, ref: null) => ReactNode }).render(props, null);
    return null;
  }
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root.render(<Field />));
  const find = (node: ReactNode): ComponentProps<typeof InputMessage> | undefined => {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode }>(child)) continue;
      const found = child.type === InputMessage ? (child.props as ComponentProps<typeof InputMessage>) : find(child.props.children);
      if (found) return found;
    }
  };
  await act(async () => find(view)!.onSend!('Use the blue one.', []));
  await act(async () => root.unmount());
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('Enter in the reply field', () => {
  it('says so when nothing went out, because the rest of that text must not work as shortcuts', async () => {
    await pressEnter(async () => false);
    expect(notifyNothingSent).toHaveBeenCalledOnce();
  });

  it('says nothing after an answer, or while one is on its way', async () => {
    await pressEnter(async () => true);
    await pressEnter(async () => false, true);
    expect(notifyNothingSent).not.toHaveBeenCalled();
  });
});
