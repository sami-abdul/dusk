import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import {
  clearNewWorkstreamDraft, clearPendingWorkstreamLaunch, NewWorkstreamModal, resetNewWorkstreamLaunchTrackerForTest,
} from '@/components/NewWorkstreamModal';
import type { VoiceRecorderOptions } from '@/hooks/useVoiceRecorder';
import { ApiError } from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';
import type { DashboardSnapshot } from '@/lib/types';

const voice = vi.hoisted(() => ({ say: (_words: string) => {}, now: {}, place: '', spokenIn: undefined as string | undefined }));
vi.mock('@/hooks/useVoiceRecorder', () => ({
  useVoiceRecorder: (onTranscript: (words: string) => void, { place, targetKey, onBackgroundTranscript }: VoiceRecorderOptions) => {
    voice.place = place;
    voice.say = (words) => {
      const { spokenIn = targetKey } = voice;
      if (spokenIn === targetKey) onTranscript(words);
      else onBackgroundTranscript!(words, spokenIn);
    };
    return {
      recording: false, transcribing: false, error: null, clearError: () => {},
      start: async () => { voice.spokenIn = targetKey; }, stop: () => {}, ...voice.now,
    };
  },
}));

const snapshot = {
  workspaces: [{ id: 'work', label: 'Work' }, { id: 'home', label: 'Home' }],
  projects: [
    { id: 'p-site', title: 'Northwind site', workspace: 'work', defaultProvider: null, defaultModel: null },
    { id: 'p-app', title: 'Northwind app', workspace: 'work', defaultProvider: null, defaultModel: null },
  ],
  subscriptions: [],
  voiceStatus: { available: true, model: '' },
} as unknown as DashboardSnapshot;

type Props = Record<string, unknown> & { children?: ReactNode };
let root: Root;
let tree: ReactNode;
let setOpen: (open: boolean) => void;
let setFilter: (workspace: string) => void;
let send: (next: DashboardSnapshot) => void;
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

function Harness() {
  const [open, change] = useState(true);
  const [workspaceFilter, filter] = useState('all');
  const [latest, receive] = useState(snapshot);
  setOpen = change;
  setFilter = filter;
  send = receive;
  tree = NewWorkstreamModal({ open, snapshot: latest, workspaceFilter, onClose: () => change(false), onSnapshot: () => {} });
  return null;
}
async function appear() {
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
}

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
  // A browser that can record.
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => undefined } });
  vi.stubGlobal('MediaRecorder', class {});
  vi.spyOn(toast, 'success').mockReturnValue('ok');
  for (const workspace of ['all', 'work', 'home']) clearNewWorkstreamDraft(workspace);
  clearPendingWorkstreamLaunch();
  resetNewWorkstreamLaunchTrackerForTest();
  voice.spokenIn = undefined;
  await appear();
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

  it('keeps the form and its text while the app names no project for a moment', async () => {
    await type('nw-project', 'p-app');
    await type('nw-message', 'Build the winter sale page.');
    await act(async () => send({ ...snapshot, projects: [] }));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-project')?.value).toBe('p-app');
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

  it('Undo keeps a title typed since, and leaves out text that is being sent', async () => {
    const notices = vi.spyOn(toast, 'info');
    const undo = () => act(async () => (notices.mock.lastCall![1] as unknown as { action: { onAction: () => void } }).action.onAction());
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    await type('nw-title', 'Spring sale');
    await undo();
    expect(field('nw-title')?.value).toBe('Spring sale');
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');

    await press(button('Clear text'));
    await type('nw-title', 'Banner');
    await undo();
    expect(field('nw-title')?.value).toBe('Spring sale');
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nBanner');

    let started = (_result: Awaited<ReturnType<typeof pr11Api.startThreadWithEffort>>) => {};
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((resolve) => { started = resolve; }));
    await press(button('Clear text'));
    await type('nw-message', 'Fix the footer.');
    await act(async () => { (find((_p, tag) => tag === 'form')!.onSubmit as (e: object) => void)({ preventDefault() {} }); });
    await undo();
    await act(async () => started({ ok: true, threadId: 'th-1', threadLink: null, snapshot }));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nBanner');
  });

  const submit = () => act(async () => { (find((_p, tag) => tag === 'form')!.onSubmit as (e: object) => void)({ preventDefault() {} }); });
  const refused = () => new ApiError('Refused', 400, true, true);

  it('a launch refused while another workspace is in view leaves the text kept there', async () => {
    let refuse = (_error: unknown) => {};
    vi.spyOn(toast, 'error').mockReturnValue('no');
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    await press(button('Close'));
    await act(async () => setFilter('home'));
    await reopen();
    await type('nw-message', 'Paint the fence.');
    await press(button('Close'));
    await act(async () => setFilter('all'));
    await reopen();
    await type('nw-message', 'Build the winter sale page.');
    await submit();
    await press(button('Close'));
    await act(async () => setFilter('home'));
    await reopen();
    await act(async () => refuse(refused()));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    await press(button('Close'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Paint the fence.');
  });

  it('Undo during a launch that is then refused keeps both texts', async () => {
    let refuse = (_error: unknown) => {};
    const notices = vi.spyOn(toast, 'info');
    vi.spyOn(toast, 'error').mockReturnValue('no');
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    await type('nw-message', 'Fix the footer.');
    await submit();
    await act(async () => (notices.mock.lastCall![1] as unknown as { action: { onAction: () => void } }).action.onAction());
    await act(async () => refuse(refused()));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nFix the footer.');
  });

  it('Undo keeps the project chosen since', async () => {
    const notices = vi.spyOn(toast, 'info');
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    await type('nw-project', 'p-app');
    await act(async () => (notices.mock.lastCall![1] as unknown as { action: { onAction: () => void } }).action.onAction());
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-project')?.value).toBe('p-app');
  });

  it('files the words of a recording where it started, with the choices made there', async () => {
    const dictate = () => press(find((p, tag) => tag === 'button' && Children.toArray(p.children as ReactNode).includes('Dictate')));
    await type('nw-project', 'p-app');
    await dictate();
    await press(button('Close'));
    await act(async () => setFilter('home'));
    await act(async () => voice.say('Use the blue banner.'));
    await reopen();
    expect(field('nw-message')?.value).toBe('');

    await press(button('Close'));
    await act(async () => setFilter('all'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Use the blue banner.');
    expect(field('nw-project')?.value).toBe('p-app');

    await dictate();
    await press(button('Close'));
    await act(async () => setFilter('home'));
    await reopen();
    await act(async () => voice.say('And a footer.'));
    expect(field('nw-message')?.value).toBe('');
    await press(button('Close'));
    await act(async () => setFilter('all'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Use the blue banner. And a footer.');
  });

  it.each(['recording', 'transcribing'])('launches only when the words are in, not while it is %s', async (state) => {
    const launch = () => find((p, tag) => tag === 'button' && p.type === 'submit');
    voice.now = { [state]: true };
    await type('nw-message', 'Build the winter');
    expect(launch()?.disabled).toBe(true);
    voice.now = {};
    await type('nw-message', 'Build the winter sale page.');
    expect(launch()?.disabled).toBe(false);
  });

  it('keeps a recording for one workspace out of the way of a thread in another', async () => {
    const { place } = voice;
    await press(button('Close'));
    await act(async () => setFilter('home'));
    await reopen();
    expect(voice.place).not.toBe(place);
  });

  it('says outside a closed window why there are no words', async () => {
    const said = vi.spyOn(toast, 'error').mockReturnValue('no');
    await press(button('Close'));
    voice.now = { error: 'No speech detected.' };
    await act(async () => send({ ...snapshot }));
    voice.now = {};
    expect(said).toHaveBeenCalledWith('Voice note not captured', { description: 'No speech detected.' });
  });

  it('lets go of a recording that is still being written down', async () => {
    const cancel = vi.fn();
    voice.now = { transcribing: true, cancel };
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Discard recording'));
    voice.now = {};
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('keeps words that come after the page took the window away', async () => {
    await type('nw-message', 'Build the winter sale page.');
    const { say } = voice;
    await act(async () => root.unmount());
    say('Use the blue banner.');
    await appear();
    expect(field('nw-message')?.value).toBe('Build the winter sale page. Use the blue banner.');
  });

  it('keeps the words of a recording that the closing of the window ended', async () => {
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Close'));
    await act(async () => voice.say('Use the blue banner.'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page. Use the blue banner.');
  });
});
