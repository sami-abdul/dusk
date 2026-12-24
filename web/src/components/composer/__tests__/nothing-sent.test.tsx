import { act, Children, isValidElement, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { InputMessage } from '@/components/ui/input-message';
import { notifyNothingSent } from '@/lib/shortcut-guard';
import { card, installSessionStorage } from './card-harness';

vi.mock('@/lib/shortcut-guard', async (load) => ({ ...(await load<object>()), notifyNothingSent: vi.fn() }));

type Field = ComponentProps<typeof InputMessage>;

/** Hands the reply field of a card to `use`. `submit` says whether the text went out. */
async function withField(use: (field: Field) => void, { submit = async () => true, sending = false, finger = false } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  Object.assign(window, { matchMedia: () => ({ matches: finger, addEventListener() {}, removeEventListener() {} }) });
  const props = {
    card: card('card-1', 'ask-1'), snapshot: { workstreams: [], subscriptions: [], voiceStatus: { available: false } }, onSnapshot: () => undefined, keysEnabled: false,
    reply: { note: 'Use the blue one.', files: [], uploads: {}, open: true, sending, submit },
  } as unknown as PromptComposerProps;
  let view: ReactNode;
  function Composer() {
    view = (PromptComposer as unknown as { render: (props: PromptComposerProps, ref: null) => ReactNode }).render(props, null);
    return null;
  }
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root.render(<Composer />));
  const find = (node: ReactNode): Field | undefined => {
    for (const child of Children.toArray(node)) {
      if (!isValidElement<{ children?: ReactNode }>(child)) continue;
      const found = child.type === InputMessage ? (child.props as Field) : find(child.props.children);
      if (found) return found;
    }
  };
  await act(async () => use(find(view)!));
  await act(async () => root.unmount());
}

const pressEnter = (submit: () => Promise<boolean>, sending = false) =>
  withField((field) => field.onSend!('Use the blue one.', []), { submit, sending });

/** Whether Return reaches the field's own rule, which sends. */
async function returnSends(finger: boolean, keys: { metaKey?: boolean } = {}) {
  class TextArea {}
  vi.stubGlobal('HTMLTextAreaElement', TextArea);
  const stopPropagation = vi.fn();
  const event = { key: 'Enter', target: new TextArea(), metaKey: false, ctrlKey: false, ...keys, stopPropagation };
  await withField((field) => field.onKeyDownCapture?.(event as unknown as KeyboardEvent<HTMLDivElement>), { finger });
  return stopPropagation.mock.calls.length === 0;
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

  it('starts a new line for a finger, whose keyboard has no Shift for it, and still sends with Cmd', async () => {
    expect(await returnSends(false)).toBe(true);
    expect(await returnSends(true)).toBe(false);
    expect(await returnSends(true, { metaKey: true })).toBe(true);
  });
});
