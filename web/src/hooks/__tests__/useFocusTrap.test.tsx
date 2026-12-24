import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';

/** A page with a button that opens a dialog, a field, and the dialog with one button in it. */
function installPage() {
  const page = { activeElement: null as FakeElement | null, body: {}, documentElement: { contains: () => true }, contains: () => true };
  class FakeElement {
    nodeType = 1;
    ownerDocument = page;
    offsetParent = {};
    constructor(readonly name: string, readonly inside: FakeElement[] = []) {}
    focus() {
      page.activeElement = this;
    }
    contains = (other: unknown) => other === this || this.inside.includes(other as FakeElement);
    querySelectorAll = () => this.inside;
    /** The menu that it lies in, for the one selector that asks for it. */
    menu: unknown = null;
    closest = (selector: string) => (selector === '[role="menu"]' ? this.menu : null);
    hasAttribute = () => false;
    getAttribute = () => null;
  }
  vi.stubGlobal('HTMLElement', FakeElement);
  vi.stubGlobal('document', page);
  Object.assign(window, { document: page, setTimeout, clearTimeout });
  const [opener, field] = [new FakeElement('opener'), new FakeElement('field')];
  opener.focus();
  return { field, focused: () => page.activeElement?.name, dialog: { current: new FakeElement('dialog', [new FakeElement('close')]) as unknown as HTMLElement } };
}

let page: ReturnType<typeof installPage>;
let show: (open: boolean) => Promise<void>;

beforeEach(async () => {
  installBrowser();
  page = installPage();
  // Read with a browser there, as in a page: without one its effects run later, after React is done
  const { useFocusTrap } = await import('@/hooks/useFocusTrap');
  const Dialog = ({ open }: { open: boolean }) => {
    useFocusTrap(open, page.dialog);
    return null;
  };
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  // Strict as in the app, where React mounts every effect twice
  show = (open) => act(async () => root.render(<StrictMode><Dialog open={open} /></StrictMode>));
});
afterEach(() => vi.unstubAllGlobals());

describe('the focus of a dialog', () => {
  it('goes into it, and back to what opened it while the dialog is still on its way out', async () => {
    await show(true);
    expect(page.focused()).toBe('close');
    await show(false);
    expect(page.focused()).toBe('opener');
  });

  it('stays in the dialog with Tab, and in a menu that hangs from it', async () => {
    await show(true);
    const tab = () => {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab', shiftKey: false });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    page.field.focus();
    expect([tab(), page.focused()]).toEqual([true, 'close']);
    page.field.menu = {};
    page.field.focus();
    expect([tab(), page.focused()]).toEqual([false, 'field']);
  });

  it('stays where something else took it', async () => {
    await show(true);
    page.field.focus();
    await show(false);
    expect(page.focused()).toBe('field');
  });
});
