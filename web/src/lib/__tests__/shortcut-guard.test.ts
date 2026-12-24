import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installShortcutGuard,
  isShortcutSuppressedAfterInvoluntaryBlur,
  modalDialogOpen,
  notifyEditableContainerUnmounting,
  notifyNothingSent,
  resetShortcutGuardForTest,
  TYPING_PAUSE_MS,
} from '../shortcut-guard';

describe('global shortcuts and modal dialogs', () => {
  it('see any open modal dialog, wherever it was rendered', () => {
    const doc = (hit: boolean) =>
      ({ querySelector: (selector: string) => (hit && selector === '[role="dialog"][aria-modal="true"]' ? {} : null) }) as unknown as Document;
    expect(modalDialogOpen(doc(true))).toBe(true);
    expect(modalDialogOpen(doc(false))).toBe(false);
    expect(modalDialogOpen(undefined)).toBe(false);
  });
});

describe('global shortcuts when the field a person types in goes away', () => {
  const listeners = new Map<string, EventListener>();
  const page = {
    addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Document;
  const body = { tagName: 'BODY', isConnected: true, closest: () => null };
  const reply = {
    tagName: 'TEXTAREA', isConnected: true, disabled: false, value: '', hasAttribute: () => false,
    closest: (selector: string): unknown => (selector.includes('textarea') ? reply : null),
  };
  const card = { contains: (node: unknown) => node === reply } as unknown as ParentNode;

  const send = (type: string, event: object) => listeners.get(type)?.(event as Event);
  /** Presses a key where the focus is, and says whether a shortcut may answer it. */
  const press = (key: string) => {
    send('keydown', { key, target: reply.isConnected ? reply : body });
    return !isShortcutSuppressedAfterInvoluntaryBlur();
  };
  const write = () => {
    reply.value = 'I would say';
    send('input', { target: reply });
  };
  const pause = (ms: number) => vi.advanceTimersByTime(ms);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
    reply.isConnected = true;
    reply.value = '';
    installShortcutGuard(page);
    send('focusin', { target: reply });
  });
  afterEach(() => {
    resetShortcutGuardForTest();
    vi.useRealTimers();
  });

  it('counts the very next key after an answer was sent with Enter', () => {
    write();
    press('Enter');
    reply.isConnected = false;
    expect(press('j')).toBe(true);
  });

  it('holds back the rest of a sentence, and lets go two seconds after its last key', () => {
    write();
    reply.isConnected = false;
    expect(press('e')).toBe(false);
    pause(TYPING_PAUSE_MS - 100);
    expect(press('d')).toBe(false);
    pause(TYPING_PAUSE_MS - 100);
    expect(press('x')).toBe(false);
    pause(TYPING_PAUSE_MS);
    expect(press('j')).toBe(true);
  });

  it('counts the two seconds from the moment the card went', () => {
    write();
    notifyEditableContainerUnmounting(card);
    reply.isConnected = false;
    pause(TYPING_PAUSE_MS - 100);
    expect(isShortcutSuppressedAfterInvoluntaryBlur()).toBe(true);
    pause(100);
    expect(press('j')).toBe(true);
  });

  it('counts the next key also when the person was in another window while the answer went out', () => {
    write();
    press('Enter');
    send('focusin', { target: reply });
    reply.isConnected = false;
    expect(press('j')).toBe(true);
  });

  it('holds back a text that Enter did not send, but not a second Enter in the emptied field', () => {
    write();
    press('Enter');
    notifyNothingSent();
    reply.isConnected = false;
    expect(press('e')).toBe(false);

    send('pointerdown', {});
    reply.isConnected = true;
    write();
    press('Enter');
    reply.value = '';
    press('Enter');
    notifyNothingSent();
    reply.isConnected = false;
    expect(press('j')).toBe(true);
  });

  it('holds back an earlier text that was brought back after an answer', () => {
    write();
    press('Enter');
    press('ArrowUp');
    reply.isConnected = false;
    expect(press('e')).toBe(false);
  });

  it('holds back a sentence that goes on after a new line, or after one that was sent', () => {
    write();
    press('Enter');
    write();
    notifyEditableContainerUnmounting(card);
    reply.isConnected = false;
    expect(press('e')).toBe(false);
  });

  it('stay out of a reply that a person went on to while a menu faded out', () => {
    const item = { closest: (selector: string): unknown => (selector === '[role="menu"]' ? menu : null) };
    const now: { activeElement: object; body: object } = { activeElement: item, body };
    const menu = Object.assign(new EventTarget(), { ownerDocument: now, contains: (node: unknown) => node === item });
    const asks = 'focusScope.autoFocusOnUnmount';
    /** Once the menu is gone, Radix gives the focus to the button that opened it, unless somebody objects. */
    const toButton = vi.fn();
    const gone = (focus: object) => {
      now.activeElement = focus;
      toButton.mockReset();
      menu.addEventListener(asks, toButton);
      const free = menu.dispatchEvent(new Event(asks, { cancelable: true }));
      menu.removeEventListener(asks, toButton);
      return [free, toButton.mock.calls.length];
    };
    send('focusin', { target: item });
    send('focusin', { target: item });
    expect([gone(item), gone(body)]).toEqual([[true, 1], [true, 1]]);
    expect(gone(reply)).toEqual([false, 0]);
  });
});
