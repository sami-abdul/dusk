import { act, isValidElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

/** Runs hooks and components without a page: nothing is drawn, their values and elements are read. */

type Props = Record<string, unknown>;

/** A browser as far as these parts need one. Returns its storage, which survives a second mount like a reload. */
export function installBrowser({ wide = true }: { wide?: boolean } = {}) {
  const store = () => {
    const entries = new Map<string, string>();
    return {
      get length() {
        return entries.size;
      },
      key: (index: number) => [...entries.keys()][index] ?? null,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key),
    };
  };
  const events = new EventTarget();
  const [localStorage, sessionStorage] = [store(), store()];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    localStorage,
    sessionStorage,
    HTMLIFrameElement: class {},
    matchMedia: (query: string) => ({ matches: query.includes(wide ? 'min-width' : 'max-width'), addEventListener() {}, removeEventListener() {} }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  });
  return { localStorage, sessionStorage };
}

/** Mounts a hook or a component's body. `now()` is what it returned last. */
export async function mount<T>(use: () => T): Promise<{ now: () => T; again: (next: () => T, elsewhere?: string) => Promise<void>; unmount: () => Promise<void> }> {
  let current: { value: T } | null = null;
  function Probe({ run }: { run: () => T }) {
    current = { value: run() };
    return null;
  }
  const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  // `elsewhere` names another place on the page: the one before leaves as this one comes
  const show = (run: () => T, elsewhere?: string) => act(async () => root.render(<Probe key={elsewhere} run={run} />));
  await show(use);
  return { now: () => current!.value, again: show, unmount: () => act(async () => root.unmount()) };
}

/** The props of the first element that fits, wherever it stands: also in a prop such as `right`. */
export function find(node: unknown, fits: (props: Props, type: unknown) => boolean): Props | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, fits);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Props>(node)) return null;
  if (fits(node.props, node.type)) return node.props;
  return find(Object.values(node.props), fits);
}

export const withData = (tree: ReactNode, name: string) => find(tree, (props) => props[name] !== undefined && props[name] !== false);

export const press = (props: Props | null, handler = 'onClick', ...args: unknown[]) =>
  act(async () => void (await (props![handler] as (...a: unknown[]) => unknown)(...args)));

/** The words in a tree, for sentences that are put together from parts. */
export function wordsOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(wordsOf).join('');
  return isValidElement<Props>(node) ? wordsOf(node.props.children) : '';
}
