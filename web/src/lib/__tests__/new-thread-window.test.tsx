import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { MachineHealth } from '@dusk/shared';
import type { ModelEffortPickerProps } from '@/components/composer/ModelEffortPicker';
import { toast } from '@/components/liquid-glass/glass-toast';
import { clearDraft, forgetPendingStart, forgetRunningForTest, pendingStart, readDraft } from '@/components/new-thread/starts';
import { NewWorkstreamModal } from '@/components/NewWorkstreamModal';
import { planWith } from '@/components/onboarding/__tests__/fixtures';
import type { VoiceRecorderOptions } from '@/hooks/useVoiceRecorder';
import { ApiError } from '@/lib/api';
import { FluidProvider } from '@/lib/fluid-provider';
import { pr11Api } from '@/lib/pr11-api';
import type { ProviderCatalogEntry } from '@/lib/pr11-types';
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
      recording: false, transcribing: false, waiting: false, error: null, clearError: () => {}, cancel: () => {},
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
let receive: (next: DashboardSnapshot) => void;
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
const button = (label: string) => find((p) => Boolean(p.onClick) && Children.toArray(p.children).includes(label));
const submit = () => act(async () => { (find((_p, tag) => tag === 'form')!.onSubmit as (e: object) => void)({ preventDefault() {} }); });
const close = () => press(button('Close'));
const reopen = () => act(async () => setOpen(true));
const beside = () => find((p) => String(p.className).startsWith('fixed inset-0'))!;

async function show() {
  function Harness() {
    const [open, change] = useState(true);
    const [workspaceFilter, filter] = useState('all');
    const [latest, next] = useState(snapshot);
    setOpen = change;
    setFilter = filter;
    receive = next;
    tree = NewWorkstreamModal({ open, snapshot: latest, workspaceFilter, onClose: () => change(false), onSnapshot: () => {} });
    return null;
  }
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
}

beforeEach(async () => {
  const [stored, local] = [new Map<string, string>(), new Map<string, string>()];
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
    localStorage: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => { local.set(key, value); },
    },
    location: { hostname: 'localhost' },
    addEventListener: (name: string, listener: never) => { if (name === 'keydown') keys.add(listener); },
    removeEventListener: (_name: string, listener: never) => { keys.delete(listener); },
  });
  // A browser that can record.
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => undefined } });
  vi.stubGlobal('MediaRecorder', class {});
  for (const kind of ['success', 'info', 'warning', 'error'] as const) vi.spyOn(toast, kind).mockReturnValue('shown');
  vi.spyOn(pr11Api, 'getPlanRooms').mockResolvedValue({});
  for (const workspace of ['all', 'work', 'home']) clearDraft(workspace);
  forgetPendingStart();
  forgetRunningForTest();
  Object.assign(voice, { now: {}, spokenIn: undefined });
  await show();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The pointer goes down on one element and comes up on another. */
function pointer(down: object, up: object) {
  const itself = {};
  const { onPointerDown, onClick } = beside() as Record<string, (e: object) => void>;
  return act(async () => {
    onPointerDown({ target: 'inside' in down ? {} : itself, currentTarget: itself });
    onClick({ target: 'inside' in up ? {} : itself, currentTarget: itself });
  });
}

describe('the new thread window', () => {
  it.each([
    ['Escape', () => act(async () => { for (const listener of keys) listener({ key: 'Escape', preventDefault() {} }); })],
    ['Close', close],
    ['the cross', () => press(find((p) => p['aria-label'] === 'Close'))],
    ['a press beside it', () => pointer({}, {})],
  ])('keeps what was typed and chosen when %s closes it', async (_name, leave) => {
    await type('nw-project', 'p-app');
    await type('nw-title', 'Winter sale');
    await type('nw-message', 'Build the winter sale page.');
    await act(async () => { (find((p) => p.type === 'checkbox')!.onChange as (e: object) => void)({ target: { checked: true } }); });
    await type('nw-branch', 'feat/winter-sale');
    await leave();
    expect(field('nw-message')).toBeUndefined();

    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-title')?.value).toBe('Winter sale');
    expect(field('nw-project')?.value).toBe('p-app');
    expect(field('nw-branch')?.value).toBe('feat/winter-sale');
  });

  it('stays open when a drag that marks text ends beside it, and for a press inside', async () => {
    await type('nw-message', 'Build the winter sale page.');
    await pointer({ inside: true }, {});
    await pointer({}, { inside: true });
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
  });

  it('keeps the form and its text while the app names no project for a moment', async () => {
    await type('nw-project', 'p-app');
    await type('nw-message', 'Build the winter sale page.');
    await act(async () => receive({ ...snapshot, projects: [] }));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-project')?.value).toBe('p-app');
  });

  it('is empty again once the thread started', async () => {
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValue({ ok: true, threadId: 'th-1', threadLink: null, snapshot });
    await type('nw-project', 'p-app');
    await type('nw-message', 'Build the winter sale page.');
    await submit();
    expect(field('nw-message')).toBeUndefined();
    await reopen();
    expect(field('nw-message')?.value).toBe('');
    expect(field('nw-project')?.value).toBe('p-app');
  });

  it('empties the text with one press and brings it back with Undo, with the text typed since', async () => {
    const notices = vi.mocked(toast.info);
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

    await close();
    await reopen();
    expect(field('nw-message')?.value).toBe('');
    await type('nw-message', 'And a banner.');
    await act(async () => undo());
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nAnd a banner.');
    expect(field('nw-title')?.value).toBe('Winter sale');
  });

  it('Undo keeps a title typed since, and leaves out text that is being sent', async () => {
    const notices = vi.mocked(toast.info);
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
    await type('nw-project', 'p-site');
    await type('nw-message', 'Fix the footer.');
    await submit();
    await undo();
    await act(async () => started({ ok: true, threadId: 'th-1', threadLink: null, snapshot }));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nBanner');
  });

  const refused = () => new ApiError('Refused', 400, true, true);

  it('a launch refused while another group is in view leaves the text kept there', async () => {
    let refuse = (_error: unknown) => {};
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    await close();
    await act(async () => setFilter('home'));
    await reopen();
    await type('nw-message', 'Paint the fence.');
    await close();
    await act(async () => setFilter('all'));
    await reopen();
    await type('nw-project', 'p-site');
    await type('nw-message', 'Build the winter sale page.');
    await submit();
    await close();
    await act(async () => setFilter('home'));
    await reopen();
    await act(async () => refuse(refused()));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    await close();
    await reopen();
    expect(field('nw-message')?.value).toBe('Paint the fence.');
  });

  it('a launch refused after its group went into another one leaves the text there', async () => {
    let refuse = (_error: unknown) => {};
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    const groups = (names: Record<string, string>, movedGroups = {}) => ({ ...snapshot, contextVisibility: {
      contexts: Object.entries(names).map(([contextId, label]) => ({ contextId, label, workspaceIds: [], hidden: false })),
      hiddenContextIds: [], hiddenWorkspaceIds: [], movedGroups,
    } }) as unknown as DashboardSnapshot;
    await close();
    await act(async () => { receive(groups({ group_a: 'Acme', group_h: 'Harbor', group_n: 'Northwind' })); setFilter('group_h'); });
    await reopen();
    await type('nw-project', 'p-site');
    await type('nw-message', 'Build the winter sale page.');
    await submit();
    await close();
    await act(async () => { receive(groups({ group_a: 'Acme', group_n: 'Northwind' }, { group_h: 'group_n' })); setFilter('group_n'); });
    await act(async () => refuse(refused()));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
  });

  it('Undo during a launch that is then refused keeps both texts', async () => {
    let refuse = (_error: unknown) => {};
    const notices = vi.mocked(toast.info);
    vi.spyOn(pr11Api, 'startThreadWithEffort').mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    await type('nw-project', 'p-site');
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    await type('nw-message', 'Fix the footer.');
    await submit();
    await act(async () => (notices.mock.lastCall![1] as unknown as { action: { onAction: () => void } }).action.onAction());
    await act(async () => refuse(refused()));
    expect(field('nw-message')?.value).toBe('Build the winter sale page.\n\nFix the footer.');
  });

  it('Undo keeps the project chosen since', async () => {
    const notices = vi.mocked(toast.info);
    await type('nw-message', 'Build the winter sale page.');
    await press(button('Clear text'));
    await type('nw-project', 'p-app');
    await act(async () => (notices.mock.lastCall![1] as unknown as { action: { onAction: () => void } }).action.onAction());
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(field('nw-project')?.value).toBe('p-app');
  });

  it('files the words of a recording where it started, with the choices made there', async () => {
    const dictate = () => press(button('Dictate'));
    await type('nw-project', 'p-app');
    await dictate();
    await close();
    await act(async () => setFilter('home'));
    await act(async () => voice.say('Use the blue banner.'));
    await reopen();
    expect(field('nw-message')?.value).toBe('');

    await close();
    await act(async () => setFilter('all'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Use the blue banner.');
    expect(field('nw-project')?.value).toBe('p-app');

    await dictate();
    await close();
    await act(async () => setFilter('home'));
    await reopen();
    await act(async () => voice.say('And a footer.'));
    expect(field('nw-message')?.value).toBe('');
    await close();
    await act(async () => setFilter('all'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Use the blue banner. And a footer.');
  });

  it('files the words where they were said, also when the window was opened and closed elsewhere before they came', async () => {
    await type('nw-project', 'p-app');
    await press(button('Dictate'));
    await close();
    await act(async () => setFilter('home'));
    await reopen();
    await type('nw-project', 'p-site');
    await close();
    await act(async () => voice.say('Use the blue banner.'));
    await act(async () => setFilter('all'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Use the blue banner.');
    expect(field('nw-project')?.value).toBe('p-app');
  });

  it('keeps a recording for one workspace out of the way of a thread in another', async () => {
    const { place } = voice;
    await close();
    await act(async () => setFilter('home'));
    await reopen();
    expect(voice.place).not.toBe(place);
  });

  it('says outside a closed window why there are no words', async () => {
    voice.now = { error: 'No speech detected.' };
    await act(async () => receive({ ...snapshot }));
    expect(toast.error).not.toHaveBeenCalled();
    voice.now = {};
    await close();
    voice.now = { error: 'No speech detected.' };
    await act(async () => receive({ ...snapshot }));
    expect(toast.error).toHaveBeenCalledWith('Voice note not captured', { description: 'No speech detected.' });
  });

  it('says that a recording waits for Dusk, and lets go of it', async () => {
    const cancel = vi.fn();
    voice.now = { transcribing: true, cancel };
    await type('nw-message', 'Build the winter sale page.');
    expect(words()).not.toContain('Your recording waits');
    voice.now = { transcribing: true, waiting: true, cancel };
    await act(async () => receive({ ...snapshot }));
    expect(words()).toContain('Your recording waits until Dusk answers. The thread can start once it is written down.');
    await press(button('Discard recording'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('keeps words that come after the page took the window away', async () => {
    await type('nw-message', 'Build the winter sale page.');
    const { say } = voice;
    await act(async () => root.unmount());
    say('Use the blue banner.');
    await show();
    expect(field('nw-message')?.value).toBe('Build the winter sale page. Use the blue banner.');
  });

  it('keeps the words of a recording that the closing of the window ended', async () => {
    await type('nw-message', 'Build the winter sale page.');
    await close();
    await act(async () => voice.say('Use the blue banner.'));
    await reopen();
    expect(field('nw-message')?.value).toBe('Build the winter sale page. Use the blue banner.');
  });
});

const machine = (id: string, name: string, more: Partial<MachineHealth> = {}) => ({
  id, name, kind: 'local', thisDevice: id === 'env-laptop', state: 'connected', route: 'local', reason: null, silent: false,
  lastSuccessAt: '2026-12-24T08:00:00.000Z', ...more,
}) as MachineHealth;
const model = (id: string, label: string) => ({
  id, label, options: [{ id: 'effort', label: 'Effort', defaultValue: 'high', choices: [{ value: 'high', label: 'High' }, { value: 'max', label: 'Max' }] }],
});
const plans: Record<string, ProviderCatalogEntry[]> = {
  'env-laptop': [{ providerId: 'claude_laptop', label: 'Laptop Claude', provider: 'claudeAgent', status: 'ok', models: [model('claude-opus-5-5', 'Claude Opus 5.5')] }],
  'env-studio': [
    { providerId: 'claude_studio', label: 'Studio Claude', provider: 'claudeAgent', status: 'ok', models: [model('claude-opus-5-5', 'Claude Opus 5.5')] },
    { providerId: 'codex_studio', label: 'Studio Codex', provider: 'codex', status: 'ok', models: [model('gpt-6-codex', 'GPT-6 Codex')] },
  ],
};
const onLaptop = {
  id: 'p-site', title: 'Northwind site', workspace: 'work', environmentId: 'env-laptop', worktree: false,
  defaultProvider: 'claude_laptop', defaultModel: 'claude-opus-5-5', defaultOptions: { effort: 'high' },
};
const onStudio = {
  id: 'p-app', title: 'Northwind app', workspace: 'work', environmentId: 'env-studio', worktree: true,
  defaultProvider: 'claude_studio', defaultModel: 'claude-opus-5-5', defaultOptions: { effort: 'max' },
};
/** The app as it stands with these machines in Connections. */
const connected = (machines: MachineHealth[], projects: object[] = [onLaptop, onStudio]) => ({
  ...snapshot, projects, t3: { state: 'connected', otherProfile: false, machines },
}) as unknown as DashboardSnapshot;
const [laptop, studio] = [machine('env-laptop', 'Laptop'), machine('env-studio', 'Studio')];

const picker = () => find((p) => 't3Default' in p) as unknown as ModelEffortPickerProps;
const startButton = () => find((p) => p.type === 'submit')!;
const mark = (name: string) => find((p) => p[name] !== undefined);
/** What a person reads in the window. */
const words = () => renderToStaticMarkup(<FluidProvider>{tree}</FluidProvider>)
  .replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replace(/\s+/g, ' ');

type Answer = Awaited<ReturnType<typeof pr11Api.startThreadWithEffort>>;
const started: Answer = { ok: true, threadId: 'th-1', threadLink: 't3-thread://v2/env-studio/th-1', snapshot };
/** Dusk's own answer to a start that went wrong. */
function failed(status: number, message: string, more: { mayHaveArrived?: boolean; before?: boolean } = {}) {
  const error = new ApiError(message, status, true, more.before);
  error.outcome = { repeat: status === 503, mayHaveArrived: more.mayHaveArrived ?? false };
  return error;
}

describe('a new thread on a machine', () => {
  let starts: MockInstance<typeof pr11Api.startThreadWithEffort>;
  const sent = (index: number) => starts.mock.calls[index][0];
  const writeFor = async (project: string, message = 'Build the winter sale page.') => {
    if (field('nw-project')?.value !== project) await type('nw-project', project);
    await type('nw-message', message);
  };
  /** Opens the page again: what it held in its own memory is gone. */
  const loadAgain = async () => {
    await act(async () => root.unmount());
    forgetRunningForTest();
    await show();
    await act(async () => receive(connected([laptop, studio])));
  };

  beforeEach(async () => {
    starts = vi.spyOn(pr11Api, 'startThreadWithEffort').mockResolvedValue(started);
    vi.spyOn(pr11Api, 'getProviderCatalog').mockImplementation(async (id) => plans[id!] ?? []);
    await act(async () => receive(connected([laptop, studio])));
  });

  it('starts where, and with the plan, that is picked', async () => {
    expect(field('nw-project')?.value).toBe('');
    await type('nw-machine', 'env-studio');
    expect(field('nw-project')?.value).toBe('p-app');
    expect(picker().entries.map(({ label }) => label)).toEqual(['Studio Claude', 'Studio Codex']);
    await act(async () => picker().onSelect({ providerId: 'codex_studio', model: 'gpt-6-codex', effort: 'high', effortOptionId: 'effort' }));
    await type('nw-message', '  Build the winter sale page.  ');
    await submit();
    expect(starts).toHaveBeenCalledTimes(1);
    expect(sent(0)).toEqual({
      environmentId: 'env-studio', projectId: 'p-app', message: 'Build the winter sale page.', title: undefined,
      clientRequestId: expect.stringMatching(/^ws-/), provider: 'codex_studio', model: 'gpt-6-codex', effort: 'high', effortOptionId: 'effort',
      worktree: 'HEAD', branch: undefined,
    });
    expect(field('nw-message')).toBeUndefined();
    expect(toast.success).toHaveBeenCalledWith('Thread started', expect.objectContaining({ description: 'Northwind app on Studio' }));
  });

  it('names the group that each project stands in, and begins with the project of the group in view', async () => {
    const contexts = [['group_n', 'Northwind'], ['group_h', 'Harbor']].map(([contextId, label]) => ({ contextId, label, workspaceIds: [], hidden: false }));
    const state = connected([laptop, studio], [{ ...onLaptop, groupId: 'group_n' }, { ...onStudio, groupId: 'group_h' }]);
    await act(async () => receive({ ...state, contextVisibility: { contexts, hiddenContextIds: [], hiddenWorkspaceIds: [] } } as unknown as DashboardSnapshot));
    expect(words()).toContain('Northwind site (Northwind)');
    await close();
    await act(async () => setFilter('group_h'));
    await reopen();
    expect(field('nw-project')?.value).toBe('p-app');
    expect(words()).toContain('Northwind app (Harbor)');
  });

  it('leaves the plan to T3 until one is picked, and shows which one T3 takes', async () => {
    await writeFor('p-site');
    expect(picker()).toMatchObject({ providerId: 'claude_laptop', model: 'claude-opus-5-5', effort: 'high', t3Default: { picked: true } });
    await act(async () => picker().onSelect({ providerId: 'claude_laptop', model: 'claude-opus-5-5', effort: 'max', effortOptionId: 'effort' }));
    expect(picker()).toMatchObject({ effort: 'max', t3Default: { picked: false } });
    await act(async () => picker().t3Default!.onPick());
    await submit();
    expect(sent(0)).toMatchObject({ environmentId: 'env-laptop', projectId: 'p-site' });
    expect(sent(0)).not.toHaveProperty('provider');
    expect(sent(0)).not.toHaveProperty('worktree');
  });

  it('follows T3 on whether the agent works in a new worktree, until the person says otherwise', async () => {
    await type('nw-machine', 'env-studio');
    expect(field('nw-in-worktree')?.checked).toBe(true);
    await type('nw-machine', 'env-laptop');
    expect(field('nw-in-worktree')?.checked).toBe(false);
    await act(async () => { (field('nw-in-worktree')!.onChange as (e: object) => void)({ target: { checked: true } }); });
    await type('nw-worktree', 'release');
    await type('nw-branch', 'feat/winter-sale');
    await writeFor('p-site');
    await submit();
    expect(sent(0)).toMatchObject({ worktree: 'release', branch: 'feat/winter-sale' });
  });

  it('leaves a box nobody touched to T3 after a start that was refused', async () => {
    const box = () => field('nw-in-worktree')?.checked;
    starts.mockRejectedValueOnce(failed(409, 'T3 on Laptop said no.', { before: true }));
    await writeFor('p-site');
    await submit();
    expect(words()).toContain('T3 on Laptop said no.');
    expect(box()).toBe(false);
    await type('nw-machine', 'env-studio');
    expect(box()).toBe(true);
    await submit();
    expect(sent(1)).toMatchObject({ projectId: 'p-app', worktree: 'HEAD' });
  });

  it('shows of a start that is out what it went out with, whatever T3 is set to since', async () => {
    starts.mockReturnValueOnce(new Promise(() => {}));
    await type('nw-machine', 'env-studio');
    await writeFor('p-app');
    await submit();
    await act(async () => receive(connected([laptop, studio], [onLaptop, { ...onStudio, worktree: false }])));
    expect(field('nw-in-worktree')?.checked).toBe(true);
    await loadAgain();
    await press(mark('data-retry-launch'));
    expect(sent(1)).toEqual(sent(0));
  });

  it('begins the next one where the last one started', async () => {
    await type('nw-machine', 'env-studio');
    await writeFor('p-app');
    await submit();
    await reopen();
    expect(field('nw-machine')?.value).toBe('env-studio');
    expect(field('nw-project')?.value).toBe('p-app');
    expect(field('nw-message')?.value).toBe('');
  });

  it('makes one thread of two presses, and of a new try after the answer got lost', async () => {
    let lose = (_error: unknown) => {};
    starts.mockReturnValueOnce(new Promise((_resolve, reject) => { lose = reject; }));
    await writeFor('p-site');
    const form = find((_p, tag) => tag === 'form')!.onSubmit as (e: object) => void;
    await act(async () => {
      form({ preventDefault() {} });
      form({ preventDefault() {} });
    });
    expect(starts).toHaveBeenCalledTimes(1);
    expect(startButton()).toMatchObject({ loading: true, disabled: true });

    await act(async () => lose(failed(503, 'T3 did not answer.', { mayHaveArrived: true })));
    expect(words()).toContain('It is not known whether the thread started T3 did not answer. Trying again never starts a second thread.');
    expect(startButton()).toMatchObject({ loading: false, disabled: true });
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');

    await press(mark('data-retry-launch'));
    expect(sent(1)).toEqual(sent(0));
    expect(field('nw-message')).toBeUndefined();
    await reopen();
    expect(field('nw-message')?.value).toBe('');
  });

  it('knows of a start also after the page was loaded again, and tries it with the same ID', async () => {
    starts.mockReturnValueOnce(new Promise(() => {}));
    await writeFor('p-site');
    await submit();
    await loadAgain();
    expect(words()).toContain('This page was loaded again before the answer came. Trying again never starts a second thread.');
    expect(field('nw-project')?.value).toBe('p-site');
    await press(mark('data-retry-launch'));
    expect(sent(1)).toEqual(sent(0));
  });

  it('gives the message back to be changed, and only an unchanged one goes out as the same start', async () => {
    starts.mockRejectedValue(failed(503, 'T3 did not answer.', { mayHaveArrived: true }));
    await writeFor('p-site');
    await submit();
    await press(mark('data-discard-uncertain-launch'));
    expect(mark('data-uncertain-launch')).toBeUndefined();
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    await submit();
    expect(sent(1).clientRequestId).toBe(sent(0).clientRequestId);

    await press(mark('data-discard-uncertain-launch'));
    await type('nw-message', 'Build the spring sale page.');
    await submit();
    expect(sent(2)).toMatchObject({ message: 'Build the spring sale page.' });
    expect(sent(2).clientRequestId).not.toBe(sent(0).clientRequestId);
  });

  it('asks the person to look in T3 before an unchanged one goes through the t3 command, once this computer left Connections', async () => {
    starts.mockRejectedValueOnce(failed(503, 'T3 did not answer.', { mayHaveArrived: true }));
    await writeFor('p-site');
    await submit();
    // T3's history on this computer lists the same project.
    await act(async () => receive(connected([], [{ ...onLaptop, environmentId: undefined }])));
    starts.mockRejectedValue(failed(409, 'An earlier try may have started it already.', { mayHaveArrived: true }));
    for (const time of [1, 2]) {
      await press(mark('data-discard-uncertain-launch'));
      expect(field('nw-message')?.value).toBe('Build the winter sale page.');
      await submit();
      expect(sent(time)).toEqual({ ...sent(0), environmentId: undefined });
      expect(words()).toContain('An earlier try may have started it already. Look in T3 first. If the thread is not there, try again.');
    }
    starts.mockResolvedValue(started);
    await press(mark('data-retry-launch'));
    expect(sent(3)).toEqual({ ...sent(0), environmentId: undefined, confirmNotDelivered: true });
    expect(field('nw-message')).toBeUndefined();
    expect(pendingStart()).toBeNull();
  });

  it('says why T3 refused a start, keeps the text, and tries anew with another ID', async () => {
    starts.mockRejectedValueOnce(failed(409, 'T3 has no branch “release”.', { before: true }));
    await writeFor('p-site');
    await submit();
    expect(find((p) => p['data-start-refused'] !== undefined)?.children).toBe('T3 has no branch “release”.');
    expect(field('nw-message')?.value).toBe('Build the winter sale page.');
    expect(pendingStart()).toBeNull();
    await submit();
    expect(sent(1).clientRequestId).not.toBe(sent(0).clientRequestId);

    await reopen();
    expect(mark('data-start-refused')).toBeUndefined();
  });

  it('says it is starting only when that takes a while, and tells in a notice how it ended once it is closed', async () => {
    let answer = (_answer: Answer) => {};
    starts.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await type('nw-machine', 'env-studio');
    await writeFor('p-app');
    vi.useFakeTimers();
    await submit();
    await act(async () => vi.advanceTimersByTime(900));
    expect(mark('data-pending-launch')).toBeUndefined();
    await act(async () => vi.advanceTimersByTime(100));
    expect(words()).toContain('Starting it on Studio. You can close this window, a notice tells you when it runs.');
    await close();
    await act(async () => answer(started));
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(pendingStart()).toBeNull();
    expect(readDraft('all')).toBeNull();
  });

  it('shows a machine that goes away meanwhile, and starts once it is back', async () => {
    await type('nw-machine', 'env-studio');
    await writeFor('p-app');
    await act(async () => receive(connected([laptop, machine('env-studio', 'Studio', { state: 'asleep', silent: true, lastSuccessAt: null })], [onLaptop])));
    expect(words()).toContain('Studio is offline. Your text stays here until it is back.');
    expect(startButton().disabled).toBe(true);
    await submit();
    expect(starts).not.toHaveBeenCalled();
    expect([field('nw-machine')?.value, field('nw-project')?.value, field('nw-message')?.value]).toEqual(['env-studio', 'p-app', 'Build the winter sale page.']);

    await act(async () => receive(connected([laptop, studio])));
    expect(startButton().disabled).toBe(false);
    await submit();
    expect(sent(0).environmentId).toBe('env-studio');
  });

  it('says so while the app itself cannot be reached, and starts nothing then', async () => {
    await writeFor('p-site');
    vi.stubGlobal('navigator', { onLine: false });
    vi.stubGlobal('window', Object.assign(window, { location: { hostname: 'dusk.example.ts.net' } }));
    await act(async () => receive(connected([laptop, studio])));
    expect(words()).toContain('This device is offline. Your text stays here until Dusk answers again.');
    expect(startButton().disabled).toBe(true);
    await submit();
    expect(starts).not.toHaveBeenCalled();
  });

  it('never puts words into another project when theirs is gone from T3', async () => {
    await writeFor('p-site');
    await act(async () => receive(connected([laptop, studio], [{ ...onLaptop, id: 'p-shop', title: 'Northwind shop' }, onStudio])));
    expect(field('nw-project')?.value).toBe('');
    expect(mark('data-start-problem')).toMatchObject({ 'data-start-problem': 'gone', children: 'That project is not in the list any more. Pick another one.' });
    expect(startButton().disabled).toBe(true);
    await type('nw-project', 'p-shop');
    await submit();
    expect(sent(0).projectId).toBe('p-shop');
  });

  it('says of the plan in use that it cannot run now', async () => {
    vi.mocked(pr11Api.getPlanRooms).mockResolvedValue({
      claude_studio: planWith({ headroomPct: 0, exhausted: true, healthy: false, resetsAt: null }).quota, codex_studio: planWith({ headroomPct: 60 }).quota,
    });
    await type('nw-machine', 'env-studio');
    expect(pr11Api.getPlanRooms).toHaveBeenLastCalledWith('env-studio');
    expect(words()).toContain('Out of room. Pick another plan.');
    await act(async () => picker().onSelect({ providerId: 'codex_studio', model: 'gpt-6-codex', effort: 'high', effortOptionId: 'effort' }));
    expect(mark('data-plan-cannot')).toBeUndefined();
    await type('nw-machine', 'env-laptop');
    expect(picker()).toMatchObject({ providerId: 'claude_laptop', t3Default: { picked: true } });
  });

  it.each([
    ['a branch name that git does not take', 'nw-branch', 'winter sale', 'A branch cannot be named “winter sale”. Use letters, digits and . _ / - only.'],
    ['a message that is too long', 'nw-message', 'a'.repeat(12_001), 'The message is 1 character too long. Shorten it before you start.'],
  ])('starts nothing with %s', async (_name, id, value, line) => {
    await type('nw-machine', 'env-studio');
    await writeFor('p-app');
    await type(id, value);
    expect(words()).toContain(line);
    expect(startButton().disabled).toBe(true);
    await submit();
    expect(starts).not.toHaveBeenCalled();
  });

  it('asks for the project where there are several', async () => {
    await act(async () => receive(connected([laptop], [onLaptop, { ...onLaptop, id: 'p-shop', title: 'Northwind shop' }])));
    expect(field('nw-machine')).toBeUndefined();
    expect(field('nw-project')?.value).toBe('');
    expect(mark('data-start-problem')).toBeUndefined();
    await type('nw-message', 'Build the winter sale page.');
    expect(mark('data-start-problem')?.children).toBe('Pick a project.');
    await submit();
    expect(starts).not.toHaveBeenCalled();
    await type('nw-project', 'p-shop');
    await submit();
    expect(sent(0)).toMatchObject({ environmentId: 'env-laptop', projectId: 'p-shop' });
  });

  it.each(['recording', 'transcribing'])('starts nothing before the words are in, while it is %s', async (state) => {
    voice.now = { [state]: true };
    await writeFor('p-site');
    expect(startButton().disabled).toBe(true);
    await submit();
    expect(starts).not.toHaveBeenCalled();
    voice.now = {};
    await writeFor('p-site', 'Build the winter sale page with a banner.');
    expect(startButton().disabled).toBe(false);
  });
});

describe('a new thread through the t3 command of this computer', () => {
  it('is not sent twice, and is done with once the person found it in T3', async () => {
    const starts = vi.spyOn(pr11Api, 'startThreadWithEffort').mockRejectedValueOnce(new ApiError('HTTP 504', 504, false));
    await type('nw-project', 'p-site');
    await type('nw-message', 'Build the winter sale page.');
    await submit();
    expect(words()).toContain('Look in T3 first. If the thread is not there, try again.');
    starts.mockRejectedValueOnce(new ApiError('This start went out already.', 409));
    await press(mark('data-retry-launch'));
    expect(starts.mock.calls[1][0]).toEqual({ ...starts.mock.calls[0][0], confirmNotDelivered: true });
    expect(words()).toContain('This start went out already. Look in T3 whether the thread is there.');
    expect(mark('data-retry-launch')).toBeUndefined();

    await press(mark('data-start-is-there'));
    expect(field('nw-message')).toBeUndefined();
    await reopen();
    expect(field('nw-message')?.value).toBe('');
    expect(pendingStart()).toBeNull();
  });
});
