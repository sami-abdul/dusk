import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import {
  clearNewWorkstreamDraft, clearPendingWorkstreamLaunch, NewWorkstreamModal, resetNewWorkstreamLaunchTrackerForTest,
} from '@/components/NewWorkstreamModal';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot } from '@/lib/types';

const voice = vi.hoisted(() => ({ say: (_words: string) => {} }));
vi.mock('@/hooks/useVoiceRecorder', () => ({
  useVoiceRecorder: (onTranscript: (words: string) => void) => {
    voice.say = onTranscript;
    return { recording: false, transcribing: false, error: null, start: async () => {}, stop: () => {} };
  },
}));

const snapshot = {
  workspaces: [{ id: 'work', label: 'Work' }],
  projects: [
    { id: 'p-site', title: 'Northwind site', workspace: 'work', defaultProvider: null, defaultModel: null },
    { id: 'p-app', title: 'Northwind app', workspace: 'work', defaultProvider: null, defaultModel: null },
  ],
  subscriptions: [],
  voiceStatus: { available: false, model: '' },
} as unknown as DashboardSnapshot;

type Props = Record<string, unknown> & { children?: ReactNode };
let root: Root;
let tree: ReactNode;
let setOpen: (open: boolean) => void;
let keys: Set<(event: { key: string; preventDefault(): void }) => void>;

function find(match: (props: Props, type: unknown) => boolean, node: ReactNode = tree): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (match(child.props, child.type)) return child.props;
    const inside = child.props.children ? find(match, child.props.children) : undefined;
    if (inside) return inside;
  }
  return undefined;
}
const field = (id: string) => find((p) => p.id === id);
const press = (props: Props | undefined) => act(async () => { (props!.onClick as (e: object) => void)({ stopPropagation() {} }); });
const type = (id: string, value: string) => act(async () => { (field(id)!.onChange as (e: object) => void)({ target: { value } }); });
const button = (label: string) => find((p, tag) => tag === 'button' && p.children === label);
const reopen = () => act(async () => setOpen(true));

beforeEach(async () => {
  const stored = new Map<string, string>();
  keys = new Set();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    sessionStorage: {
      get length() { return stored.size; },
      key: (index: number) => [...stored.keys()][index] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); },
    },
    addEventListener: (name: string, listener: never) => { if (name === 'keydown') keys.add(listener); },
    removeEventListener: (_name: string, listener: never) => { keys.delete(listener); },
  });
  vi.spyOn(toast, 'success').mockReturnValue('ok');
  clearNewWorkstreamDraft('all');
  clearPendingWorkstreamLaunch();
  resetNewWorkstreamLaunchTrackerForTest();

  function Harness() {
    const [open, change] = useState(true);
    setOpen = change;
    tree = NewWorkstreamModal({ open, snapshot, workspaceFilter: 'all', onClose: () => change(false), onSnapshot: () => {} });
    return null;
  }
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the new thread window', () => {
  it.each([
    ['Escape', () => act(async () => { for (const listener of keys) listener({ key: 'Escape', preventDefault() {} }); })],
    ['Close', () => press(button('Close'))],
    ['the cross', () => press(find((p) => p['aria-label'] === 'Close modal'))],
    ['a press beside it', () => press(find((p) => String(p.className).startsWith('fixed inset-0')))],
  ])('keeps what was typed and chosen when %s closes it', async (_name, close) => {
    await type('nw-project', 'p-app');
    await type('nw-title', 'Winter sale');
    await type('nw-message', 'Build the winter sale page.');
    await act(async () => { (find((p) => p.type === 'checkbox')!.onChange as (e: object) => void)({ target: { checked: true } }); });
    await type('nw-branch', 'feat/winter-sale');
    await close();
    expect(field('nw-message')).toBeUndefined();

    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-title')?.value).toBe('Winter sale');
    expect(field('nw-project')?.value).toBe('p-app');
    expect(field('nw-branch')?.value).toBe('feat/winter-sale');
  });

  it('is empty again once the thread started', async () => {
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValue({ ok: true, threadId: 'th-1', threadLink: null, snapshot });
    await type('nw-message', 'Build the winter sale page.');
    await act(async () => { (find((_p, tag) => tag === 'form')!.onSubmit as (e: object) => void)({ preventDefault() {} }); });
    expect(field('nw-message')).toBeUndefined();
    await reopen();
    expect(field('nw-message')?.value).toBe('');
  });

  it('empties the text with one press and brings it back with Undo, with the text typed since', async () => {
    const notices = vi.spyOn(toast, 'info');
    expect(button('Clear text')).toBeUndefined();
    await type('nw-project', 'p-app');
    await type('nw-title', 'Winter sale');
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    expect(field('nw-message')?.value).toBe('');
    expect(field('nw-title')?.value).toBe('');
    expect(field('nw-project')?.value).toBe('p-app');
    expect(button('Clear text')).toBeUndefined();
    expect(notices).toHaveBeenCalledWith('Text cleared', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }));
    const undo = (notices.mock.calls[0][1] as unknown as { action: { onAction: () => void } }).action.onAction;

    await press(button('Close'));
    await reopen();
    expect(field('nw-message')?.value).toBe('');
    await type('nw-message', 'And a banner.');
    await act(async () => undo());
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nAnd a banner.');
    expect(field('nw-title')?.value).toBe('Winter sale');
  });

  it('keeps the words of a recording that the closing of the window ended', async () => {
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Close'));
    await act(async () => voice.say('Use the blue banner.'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page. Use the blue banner.');
  });
});
