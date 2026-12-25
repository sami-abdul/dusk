import { act, Children, isValidElement, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptComposer, type PromptComposerProps } from '@/components/composer/PromptComposer';
import { InputMessage } from '@/components/ui/input-message';
import { notifyNothingSent } from '@/lib/shortcut-guard';
import { withData } from '@/components/comms/__tests__/harness';
import { card, installSessionStorage } from './card-harness';

vi.mock('@/lib/shortcut-guard', async (load) => ({ ...(await load<object>()), notifyNothingSent: vi.fn() }));

type Field = ComponentProps<typeof InputMessage>;

/** Hands the reply field of a card to `use`. `submit` says whether the text went out. */
async function withField(use: (field: Field) => void, { submit = (): boolean => true, finger = false, dictation = false, note = 'Use the blue one.' } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  Object.assign(window, { matchMedia: () => ({ matches: finger, addEventListener() {}, removeEventListener() {} }) });
  const props = {
    card: card('card-1', 'ask-1'), snapshot: { workstreams: [], subscriptions: [], voiceStatus: { available: dictation } }, onSnapshot: () => undefined, keysEnabled: false,
    reply: { note, hasNote: note !== '', files: [], uploads: {}, open: true, submit },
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

const pressEnter = (submit: () => boolean) => withField((field) => field.onSend!('Use the blue one.', []), { submit });

/** Whether Return reaches the field's own rule, which sends. */
async function returnSends(finger: boolean, keys: { metaKey?: boolean } = {}) {
  class TextArea {}
  vi.stubGlobal('HTMLTextAreaElement', TextArea);
  const stopPropagation = vi.fn();
  const event = { key: 'Enter', target: new TextArea(), metaKey: false, ctrlKey: false, ...keys, stopPropagation };
  await withField((field) => field.onKeyDownCapture?.(event as unknown as KeyboardEvent<HTMLDivElement>), { finger });
  return stopPropagation.mock.calls.length === 0;
}

/** Whether the row of buttons holds a microphone, on a computer that can write speech down. */
async function microphone({ records, finger }: { records: boolean; finger: boolean }) {
  vi.stubGlobal('navigator', records ? { mediaDevices: { getUserMedia: () => undefined } } : {});
  vi.stubGlobal('MediaRecorder', class {});
  const saw = vi.fn();
  await withField((field) => saw(withData((field.leftSlot as (slot: object) => ReactNode)({ openFilePicker() {} }), 'data-voice-button')), { finger, dictation: true });
  const button = saw.mock.calls[0]![0] as { disabled?: boolean } | null;
  return button && !button.disabled;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('the microphone at the reply field', () => {
  it('is there for a finger only where the browser records', async () => {
    expect(await microphone({ records: true, finger: true })).toBe(true);
    expect(await microphone({ records: false, finger: true })).toBeNull();
    expect(await microphone({ records: false, finger: false })).toBe(false);
  });
});

describe('Enter in the reply field', () => {
  it('says so when nothing went out, because the rest of that text must not work as shortcuts', async () => {
    await pressEnter(() => false);
    expect(notifyNothingSent).toHaveBeenCalledOnce();
  });

  it('says nothing after an answer', async () => {
    await pressEnter(() => true);
    expect(notifyNothingSent).not.toHaveBeenCalled();
  });

  it('sends what is chosen above also when nothing stands in the field, and leaves words to the rule of the field itself', async () => {
    class TextArea {}
    vi.stubGlobal('HTMLTextAreaElement', TextArea);
    const press = async (note: string, keys: { shiftKey?: boolean } = {}) => {
      const submit = vi.fn(() => true);
      const event = { key: 'Enter', target: new TextArea(), shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: vi.fn(), ...keys };
      await withField((field) => field.onKeyDown?.(event as unknown as KeyboardEvent<HTMLDivElement>), { note, submit });
      return [submit.mock.calls.length, event.preventDefault.mock.calls.length];
    };
    expect([await press(''), await press('', { shiftKey: true }), await press('Use the blue one.')]).toEqual([[1, 1], [0, 0], [0, 0]]);
  });

  it('starts a new line for a finger, whose keyboard has no Shift for it, and still sends with Cmd', async () => {
    expect(await returnSends(false)).toBe(true);
    expect(await returnSends(true)).toBe(false);
    expect(await returnSends(true, { metaKey: true })).toBe(true);
  });
});
