import { act, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { watchDusk } from '@/lib/away';
import { FluidProvider } from '@/lib/fluid-provider';

// The web suite runs under Node with no DOM. React owns state, effects and cleanup on a root
// with no host children; the returned elements are kept so their handlers can be called, and
// the real markup comes from rendering them to a string.

export type Props = Record<string, unknown> & { children?: ReactNode };

export interface Mounted {
  view: () => ReactNode;
  markup: () => string;
  unmount: () => Promise<void>;
}

const roots: Root[] = [];

/** `inside` picks what of it lives as well, with a state of its own. */
export async function mount(render: () => ReactNode, inside: (view: ReactNode) => ReactNode = () => null): Promise<Mounted> {
  let latest: ReactNode = null;
  function Capture() {
    latest = render();
    return inside(latest);
  }
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: new EventTarget(),
    addEventListener() {},
  } as unknown as HTMLElement);
  roots.push(root);
  await act(async () => root.render(<Capture />));
  return {
    view: () => latest,
    markup: () => renderToStaticMarkup(<FluidProvider>{latest}</FluidProvider>),
    unmount: async () => act(async () => root.unmount()),
  };
}

export async function unmountAll(): Promise<void> {
  while (roots.length) {
    const root = roots.pop()!;
    await act(async () => root.unmount());
  }
}

/** Every element under `node`, looking through all props, not only children. */
export function findAll(node: unknown, match: (el: ReactElement<Props>) => boolean, out: ReactElement<Props>[] = []) {
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, match, out);
    return out;
  }
  if (!isValidElement<Props>(node)) return out;
  if (match(node)) out.push(node);
  for (const value of Object.values(node.props)) {
    if (Array.isArray(value) || isValidElement(value)) findAll(value, match, out);
  }
  return out;
}

/** The props of the first element whose `key` prop equals `value` (or is present at all). */
export function byAttr(node: unknown, key: string, value?: unknown): Props {
  const found = findAll(node, (el) => (value === undefined ? el.props[key] !== undefined : el.props[key] === value))[0];
  if (!found) throw new Error(`No element with ${key}${value === undefined ? '' : `=${String(value)}`}`);
  return found.props;
}

export function hasAttr(node: unknown, key: string, value?: unknown): boolean {
  return findAll(node, (el) => (value === undefined ? el.props[key] !== undefined : el.props[key] === value)).length > 0;
}

/** The props of the first element of a component type. */
export function byType(node: unknown, type: unknown): Props {
  const found = findAll(node, (el) => el.type === type)[0];
  if (!found) throw new Error('No element of that type');
  return found.props;
}

export async function click(props: Props): Promise<void> {
  if (props.disabled) throw new Error('Control is disabled');
  await act(async () => {
    (props.onClick as (e?: unknown) => void)({ preventDefault() {}, stopPropagation() {} });
  });
}

export async function call(fn: unknown, ...args: unknown[]): Promise<void> {
  await act(async () => {
    await (fn as (...a: unknown[]) => unknown)(...args);
  });
}

export async function type(props: Props, value: string): Promise<void> {
  await act(async () => (props.onChange as (e: unknown) => void)({ target: { value } }));
}

export async function key(props: Props, name: string): Promise<{ prevented: boolean; stopped: boolean }> {
  const seen = { prevented: false, stopped: false };
  await act(async () =>
    (props.onKeyDown as (e: unknown) => void)({
      key: name,
      preventDefault: () => (seen.prevented = true),
      stopPropagation: () => (seen.stopped = true),
    })
  );
  return seen;
}

/** A window with just enough for the hooks here, recording its listeners. */
export function stubWindow(extra: Record<string, unknown> = {}) {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win = {
    listeners,
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => listeners.get(type)?.delete(fn),
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
    location: { search: '', href: 'http://localhost/' },
    history: { state: null, replaceState: vi.fn() },
    setTimeout,
    clearTimeout,
    // React DOM looks for this while committing.
    HTMLIFrameElement: class {},
    ...extra,
  };
  vi.stubGlobal('window', win);
  return win;
}

/** Sends a key event to the stub window's listeners. */
export async function press(
  win: ReturnType<typeof stubWindow>,
  type: 'keydown' | 'keyup',
  init: { key: string; code?: string; target?: unknown; repeat?: boolean }
): Promise<{ prevented: boolean }> {
  const event = {
    key: init.key,
    code: init.code ?? '',
    repeat: init.repeat ?? false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    target: init.target ?? null,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  await act(async () => {
    for (const fn of [...(win.listeners.get(type) ?? [])]) fn(event);
  });
  return { prevented: event.defaultPrevented };
}

/**
 * A fake element for event targets: `closest` answers from a fixed list of matching selectors. `main` is a step's own
 * button, `picked` the card of the plan that is picked.
 */
export function target(kind: 'button' | 'main' | 'picked' | 'input' | 'textarea' | 'none'): { closest: (selector: string) => unknown } {
  return {
    closest: (selector: string) => {
      if (kind === 'main' && selector === '[data-onb-continue]') return {};
      if (kind === 'picked' && selector === '[data-plan][aria-checked="true"]') return {};
      if (['button', 'main', 'picked'].includes(kind) && selector.includes('button')) return {};
      if ((kind === 'input' || kind === 'textarea') && selector.split(', ').includes(kind)) return {};
      return null;
    },
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A Response stand-in that needs no streams, so it works under fake timers. */
export function reply(body: unknown, status = 200) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  return { ok: status >= 200 && status < 300, status, headers, json: async () => body } as unknown as Response;
}

/** Lets pending promises (a stubbed fetch and what follows it) finish inside act. */
export async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

/** Dusk was away and answers again, as an open page notices it. */
export async function comeBack(): Promise<void> {
  vi.stubGlobal('document', Object.assign(new EventTarget(), { querySelector: () => null, body: { nodeType: 1 } }));
  const live = watchDusk(() => {});
  live.broken();
  await call(() => live.alive());
  await settle();
  live.stop();
}
