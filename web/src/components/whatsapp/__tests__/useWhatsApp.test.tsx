import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FullDiskAccessHelp, WhatsAppChat, WhatsAppChatsResponse, WhatsAppMacState, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { call, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { ApiError } from '@/lib/api';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import type { RestartStep } from '@/lib/restart-api';
import type { WhatsAppApi } from '@/lib/whatsapp-api';
import { leftPicks, LOOK_EVERY_MS, RESTART_OFFER_MS, storedStep, useWhatsApp, type WhatsAppControl } from '../useWhatsApp';
import { savePicks, WhatsAppPanel } from '../WhatsAppConnectPanel';

const restarts = vi.hoisted(() => ({ onStep: null as ((step: RestartStep) => void) | null }));
vi.mock('@/lib/restart-api', () => ({
  restartServer: async (onStep: (step: RestartStep) => void) => {
    restarts.onStep = onStep;
    onStep({ phase: 'restarting' });
  },
}));

const help: FullDiskAccessHelp = {
  name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', kind: 'app', settingsUrl: 'x-apple.systempreferences:test', confirms: false, unlisted: false,
};
const chat = (id: string, name: string): WhatsAppChat => ({ id, name, alias: null, kind: 'person', lastMessageAt: null, archived: false });
const dana = chat('1@s.whatsapp.net', 'Dana Reyes');
const lee = chat('2@s.whatsapp.net', 'Lee Park');

let selection: WhatsAppStatusResponse['selection'];
const status = (state: WhatsAppMacState): WhatsAppStatusResponse => ({
  state, connected: state !== 'not_connected', connectedAt: null, selection, missing: [], lastReadAt: null,
  fullDiskAccess: state === 'needs_full_disk_access' || state === 'asking' ? help : null,
});
const answer = (state: WhatsAppMacState, chats: WhatsAppChat[] = []): WhatsAppChatsResponse => ({ status: status(state), chats });

/** What the server says now. */
let says: () => WhatsAppChatsResponse | Promise<WhatsAppChatsResponse>;
const api = {
  status: vi.fn(async () => (await says()).status),
  chats: vi.fn(async (_now?: boolean) => says()),
  connect: vi.fn(async () => (await says()).status),
  saveSelection: vi.fn(async (next: WhatsAppStatusResponse['selection']) => {
    selection = next;
    return (await says()).status;
  }),
  disconnect: vi.fn(async () => {
    selection = { allChats: false, chatIds: [] };
    return status('not_connected');
  }),
} satisfies WhatsAppApi;

let win: ReturnType<typeof stubWindow>;
let page: EventTarget & { hidden: boolean };
let wa: WhatsAppControl;
let open: boolean;
const stored = new Map<string, string>();

const show = (here = true) =>
  mount(() => {
    wa = useWhatsApp({ api, open });
    return <WhatsAppPanel wa={wa} here={here} />;
  });
// Second by second: `act` holds renders back until it ends, and each look starts the wait for the next.
const pass = async (ms: number) => {
  for (let left = ms; left > 0; left -= 1000) await call(() => vi.advanceTimersByTimeAsync(Math.min(left, 1000)));
};
const comeBack = () => call(() => win.listeners.get('focus')?.forEach((heard) => heard({})));
const looks = () => api.chats.mock.calls.length;

beforeEach(() => {
  leftPicks.current = null;
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  win = stubWindow({ sessionStorage: { length: 0 } });
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', page);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  open = true;
  selection = { allChats: false, chatIds: [] };
  says = () => answer('needs_full_disk_access');
});

afterEach(async () => {
  await unmountAll();
  stored.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('WhatsApp notices the permission by itself', () => {
  it('looks every few seconds and shows the chats without a press', async () => {
    const screen = await show();
    expect(screen.markup()).toContain('data-state="needs_full_disk_access"');
    await pass(LOOK_EVERY_MS * 3);
    expect(looks()).toBe(4);
    says = () => answer('ready', [dana, lee]);
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-picker');
    // The looks asked for nothing by themselves, and end with the list on the page.
    expect(api.chats.mock.calls.every(([now]) => now === false)).toBe(true);
    await pass(60_000);
    expect(looks()).toBe(5);
  });

  it.each(['not_installed', 'not_opened', 'asking', 'busy', 'schema_mismatch', 'unreadable'] as const)('goes on from "%s" by itself too', async (state) => {
    says = () => answer(state);
    const screen = await show();
    expect(screen.markup()).toContain(`data-state="${state}"`);
    says = () => answer('ready', [dana]);
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-picker');
  });

  it('waits for the first chats of a WhatsApp that is still empty', async () => {
    says = () => answer('ready');
    const screen = await show();
    expect(screen.markup()).toContain('There are no chats in WhatsApp on this Mac yet');
    says = () => answer('ready', [dana]);
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-picker');
  });

  it('looks at once when the person comes back, and not at all while nobody sees the page', async () => {
    await show();
    await comeBack();
    expect(looks()).toBe(2);
    page.hidden = true;
    await pass(60_000);
    expect(looks()).toBe(2);
    page.hidden = false;
    await call(() => page.dispatchEvent(new Event('visibilitychange')));
    expect(looks()).toBe(3);
    await pass(LOOK_EVERY_MS);
    expect(looks()).toBe(4);
  });

  it('opens the file for sure once after something was done in System Settings, and not on every return', async () => {
    await show();
    await comeBack();
    expect(api.chats).toHaveBeenLastCalledWith(false);
    await call(() => wa.goTo('add'));
    await comeBack();
    expect(api.chats).toHaveBeenLastCalledWith(true);
    // The question of macOS takes the window away and gives it back, which must not ask again.
    await comeBack();
    expect(api.chats).toHaveBeenLastCalledWith(false);
    // The same after the press that leads to the last step, which looks for sure by itself.
    await call(() => wa.goTo('back'));
    await call(() => wa.check());
    expect(api.chats).toHaveBeenLastCalledWith(true);
    await comeBack();
    expect(api.chats).toHaveBeenLastCalledWith(false);
  });

  it('does not ask a computer that is no Mac again', async () => {
    says = () => answer('not_mac');
    await show();
    await comeBack();
    await pass(60_000);
    expect(looks()).toBe(1);
  });

  it('asks only for the state while its row is closed, and for the chats when it opens', async () => {
    open = false;
    says = () => answer('ready', [dana]);
    const screen = await show();
    await pass(60_000);
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(looks()).toBe(0);
    expect(wa.chats).toBeNull();
    // Never "no chats" for a list that was not read yet.
    expect(screen.markup()).not.toContain('There are no chats');
  });
});

describe('what the person did stays', () => {
  it('keeps picks that are not saved, and the order of the list, over a later look', async () => {
    says = () => answer('ready', [dana, lee]);
    await show();
    await call(() => wa.pick({ allChats: false, chatIds: [lee.id] }));
    const late = chat('3@g.us', 'New crew');
    says = () => answer('ready', [lee, late, dana]);
    await comeBack();
    expect(wa.picks.chatIds).toEqual([lee.id]);
    expect(wa.unsaved).toBe(true);
    expect(wa.chats?.map((entry) => entry.name)).toEqual(['New crew', 'Dana Reyes', 'Lee Park']);
  });

  it('keeps picks that are not saved for when the person comes back to the panel, and forgets saved ones', async () => {
    says = () => answer('ready', [dana, lee]);
    await show();
    expect(hasUnsentWork()).toBe(false);
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id] }));
    await unmountAll();
    // They are in no storage, so the page does not load itself anew yet.
    expect(hasUnsentWork()).toBe(true);
    await show();
    expect(wa.picks.chatIds).toEqual([dana.id]);
    expect(wa.unsaved).toBe(true);
    await call(() => wa.save());
    expect(hasUnsentWork()).toBe(false);
    // Picked and taken back.
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id, lee.id] }));
    expect(hasUnsentWork()).toBe(true);
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id] }));
    expect(hasUnsentWork()).toBe(false);
    await unmountAll();
    selection = { allChats: false, chatIds: [lee.id] };
    await show();
    expect(wa.picks.chatIds).toEqual([lee.id]);
  });

  it('keeps the list on the page while WhatsApp is busy for a moment', async () => {
    says = () => answer('ready', [dana, lee]);
    const screen = await show();
    says = () => answer('busy');
    await comeBack();
    expect(screen.markup()).toContain('data-whatsapp-picker');
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    await call(() => wa.save());
    expect(screen.markup()).toContain('data-whatsapp-picker');
    expect(wa.status?.selection.allChats).toBe(true);
    expect(wa.unsaved).toBe(false);
  });

  it('keeps the picks while the permission is away', async () => {
    says = () => answer('ready', [dana]);
    await show();
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    says = () => answer('needs_full_disk_access');
    await comeBack();
    says = () => answer('ready', [dana]);
    await pass(LOOK_EVERY_MS);
    expect(wa.picks.allChats).toBe(true);
    expect(wa.unsaved).toBe(true);
  });

  it('stands on the same step when the page is loaded again, and stores no chat', async () => {
    const first = await show();
    await call(() => wa.goTo('switch'));
    await first.unmount();
    await show();
    expect(wa.step).toBe('switch');
    says = () => answer('ready', [dana]);
    await call(() => wa.check());
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id] }));
    expect(storedStep()).toBeNull();
    expect([...stored.values()].join()).not.toContain('whatsapp.net');
  });

  it('drops an answer that is older than a press', async () => {
    says = () => answer('ready', [dana, lee]);
    await show();
    let late: (value: WhatsAppChatsResponse) => void = () => {};
    says = () => new Promise((resolve) => { late = resolve; });
    await comeBack();
    const before = answer('ready', [dana, lee]);
    says = () => answer('ready', [dana, lee]);
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    await call(() => wa.save());
    await call(() => late(before));
    expect(wa.status?.selection.allChats).toBe(true);
    expect(wa.unsaved).toBe(false);
  });

  it('does not look while a press is under way', async () => {
    open = false;
    says = () => answer('not_connected');
    const screen = await show();
    let connected: (value: WhatsAppStatusResponse) => void = () => {};
    api.connect.mockImplementationOnce(() => new Promise((resolve) => { connected = resolve; }));
    open = true;
    await call(() => void wa.connect());
    await call(() => connected(status('asking')));
    expect(screen.markup()).toContain('data-state="asking"');
    expect(looks()).toBe(0);
  });
});

describe('restarting from the last step', () => {
  const back = { bootId: 'second', canRestart: true, problem: null, runs: 'terminal' as const, command: 'cd /srv/dusk && sh scripts/start.sh' };

  it('is offered only after the person said it is on and macOS went on refusing', async () => {
    const screen = await show();
    await pass(60_000);
    expect(wa.restartOffered).toBe(false);
    await call(() => wa.goTo('back'));
    await call(() => wa.check());
    expect(screen.markup()).toContain('macOS still says no. Check that the switch of Terminal is on.');
    await pass(RESTART_OFFER_MS - LOOK_EVERY_MS);
    expect(screen.markup()).not.toContain('data-whatsapp-restart');
    await pass(LOOK_EVERY_MS * 2);
    expect(screen.markup()).toContain('data-whatsapp-restart');
    // Going back to a step takes the claim back.
    await call(() => wa.goTo('add'));
    expect(wa.restartOffered).toBe(false);
  });

  it('is offered after a page that was loaded again on the last step', async () => {
    stored.set('command-inbox-whatsapp-step', 'back');
    await show();
    await pass(RESTART_OFFER_MS + LOOK_EVERY_MS);
    expect(wa.restartOffered).toBe(true);
  });

  it('says that it restarts, does not look meanwhile, and goes on to the chats', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    const before = looks();
    says = () => Promise.reject(new TypeError('Failed to fetch'));
    await pass(20_000);
    expect(looks()).toBe(before);
    expect(screen.markup()).toContain('Restarting Dusk. This page stays open and goes on here by itself.');
    says = () => answer('ready', [dana]);
    await call(() => restarts.onStep!({ phase: 'back', status: back }));
    expect(api.chats).toHaveBeenLastCalledWith(true);
    expect(screen.markup()).toContain('data-whatsapp-picker');
  });

  it('stays on the step when it did not help, and says what to do for this program', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    await call(() => restarts.onStep!({ phase: 'back', status: back }));
    expect(wa.step).toBe('back');
    const html = screen.markup();
    expect(html).toContain('Dusk started again, and macOS still says no.');
    expect(html).toContain('macOS counts the switch only after Terminal was closed.');
    expect(html).toContain('cd /srv/dusk &amp;&amp; sh scripts/start.sh');
    // It still looks by itself.
    says = () => answer('ready', [dana]);
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-picker');
  });

  it('is offered again after the person went back to a step, because a new switch can need it too', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    await call(() => restarts.onStep!({ phase: 'back', status: back }));
    await call(() => wa.goTo('copy'));
    await call(() => wa.goTo('back'));
    await pass(RESTART_OFFER_MS + LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-restart');
  });

  it('is offered again when the last restart ended while an earlier step was open', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    await call(() => wa.goTo('switch'));
    await call(() => restarts.onStep!({ phase: 'back', status: back }));
    await call(() => wa.goTo('back'));
    await pass(RESTART_OFFER_MS + LOOK_EVERY_MS);
    expect(screen.markup()).toContain('data-whatsapp-restart');
  });

  it('leaves a restart that failed behind once the person goes back to a step', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    await call(() => restarts.onStep!({ phase: 'failed', problem: 'It did not answer.' }));
    await call(() => wa.goTo('add'));
    await call(() => wa.goTo('back'));
    expect(screen.markup()).not.toContain('Could not restart Dusk.');
  });

  it('gives the command when Dusk does not come back, and the reason when it cannot restart', async () => {
    const screen = await show();
    await call(() => wa.goTo('back'));
    await call(() => wa.restart());
    await call(() => restarts.onStep!({ phase: 'away', status: back }));
    expect(screen.markup()).toContain('Dusk has not come back yet.');
    expect(screen.markup()).toContain('data-restart-command');
    await call(() => restarts.onStep!({ phase: 'blocked', status: { ...back, canRestart: false, problem: 'The files Dusk starts from are gone.' } }));
    expect(screen.markup()).toContain('The files Dusk starts from are gone.');
    await call(() => restarts.onStep!({ phase: 'failed', problem: 'It did not answer.' }));
    expect(screen.markup()).toContain('Could not restart Dusk. It did not answer.');
    expect(screen.markup()).toContain('Try again');
  });
});

describe('when Dusk does not answer', () => {
  it('says so after two lost answers, keeps what is shown, and goes on by itself', async () => {
    const screen = await show();
    says = () => Promise.reject(new TypeError('Failed to fetch'));
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).not.toContain('data-whatsapp-problem');
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).toContain('Dusk does not answer right now. This page tries again by itself.');
    expect(screen.markup()).toContain('data-whatsapp-fda');
    says = () => answer('needs_full_disk_access');
    await pass(LOOK_EVERY_MS);
    expect(screen.markup()).not.toContain('data-whatsapp-problem');
  });

  it('keeps asking for the state of a closed row until it has one', async () => {
    open = false;
    says = () => Promise.reject(new TypeError('Failed to fetch'));
    await show();
    expect(wa.status).toBeNull();
    says = () => answer('not_connected');
    await pass(LOOK_EVERY_MS);
    expect(wa.status?.state).toBe('not_connected');
  });

  it('asks for a closed row again when a hidden page is seen again', async () => {
    open = false;
    says = () => Promise.reject(new TypeError('Failed to fetch'));
    await show();
    page.hidden = true;
    await pass(LOOK_EVERY_MS * 2);
    says = () => answer('not_connected');
    page.hidden = false;
    await comeBack();
    expect(wa.status?.state).toBe('not_connected');
    expect(api.chats).not.toHaveBeenCalled();
  });

  it('keeps a pick made while a save was under way', async () => {
    says = () => answer('ready', [dana, lee]);
    await show();
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id] }));
    let saved = () => {};
    api.saveSelection.mockImplementationOnce(async (next) => {
      await new Promise<void>((resolve) => { saved = resolve; });
      selection = next;
      return status('ready');
    });
    let saving: Promise<unknown> = Promise.resolve();
    await call(() => { saving = wa.save(); });
    await call(() => wa.pick({ allChats: false, chatIds: [dana.id, lee.id] }));
    await call(async () => { saved(); await saving; });
    expect(wa.picks.chatIds).toEqual([dana.id, lee.id]);
    expect(wa.unsaved).toBe(true);
  });

  it('does not say that a choice was saved after another page disconnected WhatsApp', async () => {
    says = () => answer('ready', [dana]);
    const screen = await show();
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    api.saveSelection.mockResolvedValueOnce(status('not_connected'));
    let after: unknown;
    await call(async () => { after = await savePicks(wa); });
    expect(after).toBeNull();
    expect(wa.unsaved).toBe(false);
    expect(screen.markup()).toContain('data-whatsapp-connect');
  });

  it('says that a choice was not saved, keeps it, and leaves that on the page', async () => {
    says = () => answer('ready', [dana]);
    const screen = await show();
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    api.saveSelection.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await call(() => wa.save());
    expect(wa.unsaved).toBe(true);
    await comeBack();
    expect(screen.markup()).toContain('Dusk did not answer. Check that it is running, then try again.');
    api.saveSelection.mockRejectedValueOnce(new ApiError('Choose fewer chats.', 400));
    await call(() => wa.save());
    expect(screen.markup()).toContain('Choose fewer chats.');
  });

  it('forgets the picks and the steps with Disconnect', async () => {
    says = () => answer('ready', [dana]);
    const screen = await show();
    await call(() => wa.pick({ allChats: true, chatIds: [] }));
    await call(() => wa.disconnect());
    expect(wa.unsaved).toBe(false);
    expect(screen.markup()).toContain('data-whatsapp-connect');
  });
});
