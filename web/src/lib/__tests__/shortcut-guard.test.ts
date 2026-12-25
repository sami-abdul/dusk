import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  goOnTyping,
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
    tagName: 'TEXTAREA', isConnected: true, disabled: false, value: '', hasAttribute: () => false, closest: () => reply as unknown,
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

  it('does not wait for a field nobody can type in, such as the one a copy goes through', () => {
    const copied = { ...reply, readOnly: true, closest: () => copied as unknown };
    send('focusin', { target: copied });
    copied.isConnected = false;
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

  describe('and another field takes its place', () => {
    const [here, there] = [{ name: 'the card' }, { name: 'the next card' }];
    /** A field on a card with its caret in the text, or at the end of it. */
    const fieldOn = (onCard: object, label: string, value = '', caret = value.length) => {
      const field = {
        tagName: 'TEXTAREA', isConnected: true, disabled: false, value, selectionStart: caret, selectionEnd: caret,
        hasAttribute: () => false, getAttribute: () => label, focus: vi.fn(),
        closest: (selector: string): unknown => (selector === '[data-card-detail]' ? onCard : field),
        setSelectionRange: vi.fn((start: number, end: number) => Object.assign(field, { selectionStart: start, selectionEnd: end })),
      };
      return field;
    };
    type Field = ReturnType<typeof fieldOn>;
    /** Takes the field away in which a person types. */
    const cutOff = (field: Field, sent = false) => {
      vi.stubGlobal('document', { activeElement: field });
      send('focusin', { target: field });
      send('input', { target: field });
      if (sent) send('keydown', { key: 'Enter', target: field });
      notifyEditableContainerUnmounting({ contains: (node: unknown) => node === field } as unknown as ParentNode);
      field.isConnected = false;
    };
    /** Where the caret is after that, or null when the field did not get it. */
    const caretIn = (field: Field, nextAsk = false) => {
      goOnTyping(field as unknown as HTMLTextAreaElement, nextAsk);
      return field.focus.mock.calls.length > 0 ? [field.selectionStart, field.selectionEnd] : null;
    };
    afterEach(() => vi.unstubAllGlobals());

    it('goes on at the same place when the card is laid out anew', () => {
      cutOff(fieldOn(here, 'Your answer to item 2', 'Friday, or Monday', 6));
      expect(caretIn(fieldOn(here, 'Your answer to item 2', 'Friday, or Monday'))).toEqual([6, 6]);
    });

    it('goes on in the reply box of the next ask, where other words can stand before it', () => {
      cutOff(fieldOn(here, 'Reply', 'Blue, plea', 4));
      expect(caretIn(fieldOn(there, 'Reply', 'From before\n\nBlue, plea'), true)).toEqual([17, 17]);
      cutOff(fieldOn(here, 'Your answer to item 2', 'Friday', 2));
      expect(caretIn(fieldOn(there, 'Reply', '2. Friday'), true)).toEqual([9, 9]);
    });

    it('goes on in no other field', () => {
      cutOff(fieldOn(here, 'Your answer to item 2', 'Friday'));
      expect(caretIn(fieldOn(here, 'Your answer to item 1'))).toBeNull();
      expect(caretIn(fieldOn(there, 'Your answer to item 2'))).toBeNull();
      expect(caretIn({ ...fieldOn(there, 'Reply'), disabled: true }, true)).toBeNull();
    });

    it('does not go on when nothing was cut off: it was sent, the focus was elsewhere, or it is long over', async () => {
      const next = () => caretIn(fieldOn(there, 'Reply'), true);
      cutOff(fieldOn(here, 'Reply', 'Blue'), true);
      expect(next()).toBeNull();
      notifyEditableContainerUnmounting({ contains: () => false } as unknown as ParentNode);
      expect(next()).toBeNull();
      cutOff(fieldOn(here, 'Reply', 'Blue'));
      await Promise.resolve();
      expect(next()).toBeNull();
    });
  });
});
