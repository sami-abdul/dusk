import { readFileSync } from 'node:fs';
import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BRAND, mergeAlertSettings, TEST_ALERT_TAG, type AlertRefusal, type AlertSettings } from '@dusk/shared';
import { AGENTS } from '@/components/access/__tests__/browser';
import { BrowserAlertsRow } from '@/components/onboarding/BrowserAlertsRow';
import { comeBack } from '@/components/onboarding/__tests__/harness';
import { AlertsSection, TimeField } from '@/components/settings/AlertsSection';
import { PREPARE_DICTATION, VoiceSection } from '@/components/settings/VoiceSection';
import { useRenewedAlerts, type RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { ALERT_CHOICE_KEY, ALERT_CHOICES, chooseAlerts, chosenAlerts, type AlertChoice } from '@/lib/alert-choice';
import { playSound, soundReady } from '@/lib/alert-sound';
import { alertsTurnedOff, alertsWanted, giveSignUp, madeWithKey, rememberWanted, TURNED_OFF_KEY } from '@/lib/browser-push';
import { FluidProvider } from '@/lib/fluid-provider';
import { unreachable } from '@/lib/reach';
import type { DashboardSnapshot } from '@/lib/types';
import { shellFiles } from '../../../vite/brand-shell';

vi.mock('@/lib/alert-sound', () => ({ playSound: vi.fn(async () => true), soundReady: vi.fn(async () => true) }));

const KEY = 'BPk-7_x9';
const keyBytes = (key: string) => Uint8Array.from(Buffer.from(key, 'base64url')).buffer;
const HERE = 'https://web.push.apple.com/this-browser';
const EARLIER = 'https://web.push.apple.com/this-browser-before';
const REFUSED: AlertRefusal = { service: 'Apple', answer: '403 BadJwtToken', at: '2026-01-01T00:00:00Z' };

/** What the server holds. Requests change it, as they do there. */
let settings: AlertSettings;
let signedUp: Set<string>;
let refusal: AlertRefusal | null;
/** Cards that somebody has dealt with. */
const answered = new Set<string>();
/** What this browser holds. */
let browser: { sub: ReturnType<typeof signUpOf> | null; permission: string; answer: string };

const signUpOf = (key: string, endpoint = HERE) => ({
  endpoint,
  options: { applicationServerKey: keyBytes(key) },
  toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  unsubscribe: vi.fn(async () => { browser.sub = null; return true; }),
});
const snapshot = () => ({
  syncedAt: '2026-01-01T00:00:00Z', hostName: '', tailscaleUrl: '', workspaces: [], counts: {}, cards: [], workstreams: [],
  projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
  pushStatus: {
    enabled: true, subscriptionCount: signedUp.size, vapidPublicKey: KEY, quietHoursPkt: { start: 0, end: 0 },
    settings: structuredClone(settings), refusal,
  },
  voiceStatus: { available: false, model: '' },
}) as unknown as DashboardSnapshot;

const calls: [string, string, unknown][] = [];
const subscribe = vi.fn(async (options: { applicationServerKey: Uint8Array }) => {
  browser.sub = signUpOf(Buffer.from(options.applicationServerKey).toString('base64url'));
  return browser.sub;
});
const answer = vi.fn(async (url: string, body: Record<string, never>): Promise<Response> => {
  if (url === '/api/alerts') settings = mergeAlertSettings(settings, body);
  if (url === '/api/push/subscribe') signedUp.add(body.endpoint);
  if (url === '/api/push/unsubscribe') signedUp.delete(body.endpoint);
  if (url === '/api/push/status') return Response.json({ known: signedUp.has(body.endpoint), refusal });
  if (url === '/api/push/test') return Response.json(refusal ? { sent: 0, failed: 1, refusal } : { sent: 1, failed: 0, refusal: null });
  if (url.startsWith('/api/push/may-ring')) return Response.json({ ring: !answered.has(new URL(url, 'http://localhost').searchParams.get('card')!) });
  if (url.startsWith('/api/push/')) return Response.json({ ok: true });
  return Response.json(url === '/api/snapshot' ? snapshot() : { ok: true, snapshot: snapshot() });
});
/** How the page keeps this browser signed up. */
let renewed: RenewedAlerts;

let root: Root | undefined;
let view: ReactNode;
let receive: (next: DashboardSnapshot) => void;

beforeEach(() => {
  renewed = { renewing: false, settled: vi.fn() };
  settings = {
    quietHours: { enabled: true, start: '22:30', end: '07:15', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    alerts: { humanBlockingAsks: true, urgentFailures: true },
  };
  signedUp = new Set();
  refusal = null;
  answered.clear();
  browser = { sub: null, permission: 'default', answer: 'granted' };
  calls.length = 0;
  const notification = {
    get permission() { return browser.permission; },
    requestPermission: async () => (browser.permission = browser.answer),
  };
  const registration = { pushManager: { getSubscription: async () => browser.sub, subscribe } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Notification', notification);
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  // Where a test before this one could keep nothing, its choice is still in the page.
  chooseAlerts('off');
  kept.clear();
  vi.stubGlobal('navigator', {
    userAgent: 'Test', platform: 'Test', maxTouchPoints: 0,
    serviceWorker: Object.assign(new EventTarget(), {
      getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration),
    }),
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {}, isSecureContext: true, PushManager: class {}, Notification: notification, atob,
  }));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push([init?.method ?? 'GET', url, body]);
    return answer(url, body);
  });
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// As in contexts.test.tsx: React owns state and effects on a root with no host children, and the
// returned elements are kept to press and to render.
const emptyRoot = () => createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
async function mount(render = (snap: DashboardSnapshot, onSnapshot: (next: DashboardSnapshot) => void): ReactNode =>
  AlertsSection({ pushStatus: snap.pushStatus, alerts: renewed, onSnapshot })) {
  function App() {
    const [snap, setSnapshot] = useState(snapshot);
    receive = setSnapshot;
    view = render(snap, setSnapshot);
    return null;
  }
  root = emptyRoot();
  await act(async () => root!.render(<App />));
}

type Props = Record<string, unknown> & { children?: ReactNode };
/** The props of the first element that holds this one, looking inside the section's own rows. */
function control(key: string, value: unknown, node: ReactNode = view): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    const own = typeof child.type === 'function' && ['Row', 'QuietHours', 'AlertChoices'].includes(child.type.name);
    const inside = own ? (child.type as (props: Props) => ReactNode)(child.props) : child.props.children;
    const found = inside && control(key, value, inside as ReactNode);
    if (found) return found;
  }
}
const markup = () => renderToStaticMarkup(<FluidProvider>{view}</FluidProvider>);
const text = () => markup().replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const flip = (dataAttr: string, next: boolean) =>
  act(async () => (control('dataAttr', dataAttr)!.onChange as (next: boolean) => void)(next));
const press = (label: string) => act(async () => { (control('children', label)!.onClick as () => void)(); });
const setTime = (dataAttr: string, time: string) =>
  act(async () => (control('dataAttr', dataAttr)!.onSave as (next: string) => void)(time));
const isOn = (dataAttr: string) => control('dataAttr', dataAttr)?.checked;
const pick = (choice: AlertChoice) => act(async () => (control('data-alert-choice', choice)!.onClick as () => void)());
const picked = () => ALERT_CHOICES.find((choice) => control('data-alert-choice', choice)?.['aria-checked']);
/** Whether alerts come to this browser while the page is closed, as far as the page says. */
const reaches = () => text().includes('and as a notification while');
/** The browser's own alerts are turned on here, as before there was a choice. */
function signedUpBefore(key = KEY) {
  browser = { ...browser, sub: signUpOf(key), permission: 'granted' };
  signedUp.add(HERE);
}
/** The browser gets an alert with this tag. Runs the service worker itself, and gives what it was told to show. */
async function alertComes(tag: string): Promise<{ title: string; options: Record<string, unknown> }> {
  const handlers: Record<string, (event: object) => void> = {};
  const showNotification = vi.fn(async () => undefined);
  const page = { postMessage: (data: unknown) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data })) };
  new Function('self', shellFiles()['sw.js'].body)({
    addEventListener: (type: string, run: (event: object) => void) => { handlers[type] = run; },
    registration: { showNotification }, clients: { matchAll: async () => [page] },
  });
  let done!: Promise<unknown>;
  await act(async () => {
    handlers.push({ data: { json: () => ({ title: 'An alert', body: 'Made up', tag }) }, waitUntil: (work: Promise<unknown>) => { done = work; } });
    await done;
  });
  const [[title, options]] = showNotification.mock.calls as unknown as [[string, Record<string, unknown>]];
  return { title, options };
}
const sent = (url: string) => calls.filter(([, to]) => to === url).map(([, , body]) => body);
/** The browser's questions from now on, each answered when the test says so. */
function askLater() {
  const questions: ((said: string) => void)[] = [];
  Object.assign(Notification, { requestPermission: () => new Promise((resolve) => questions.push((said) => resolve(browser.permission = said))) });
  return questions;
}

describe('alerts in this browser', () => {
  it('turns on with one press and a test by itself, and turns off again, and tells the server each time', async () => {
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser.');
    expect(picked()).toBe('off');
    expect(text()).not.toContain('Send a test');

    await pick('notices');
    expect(sent('/api/push/subscribe')).toEqual([{ endpoint: HERE, keys: { p256dh: 'p', auth: 'a' }, sound: false }]);
    expect(picked()).toBe('notices');
    expect(text()).toContain(`On. A card that needs you shows here, and as a notification while ${BRAND.name} is closed or out of view.`);
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    expect(text()).toContain('A test alert is on its way.');
    // The alert of a card is no answer to the test.
    await alertComes('card-1');
    expect(text()).toContain('A test alert is on its way.');
    await alertComes(TEST_ALERT_TAG);
    expect(text()).toContain('The test alert reached this browser. If you did not see it, allow notifications from this browser');

    await press('Send a test');
    expect(sent('/api/push/test')).toHaveLength(2);
    expect(text()).toContain('A test alert is on its way.');

    const { unsubscribe } = browser.sub!;
    await pick('off');
    expect(sent('/api/push/unsubscribe')).toEqual([{ endpoint: HERE }]);
    expect(unsubscribe).toHaveBeenCalled();
    expect([picked(), reaches()]).toEqual(['off', false]);
    // What becomes of that test is said no more.
    await alertComes(TEST_ALERT_TAG);
    expect(text()).not.toContain('test alert');
  });

  it('shows an alert again when one with the same tag still stands', async () => {
    await mount();
    expect(await alertComes(TEST_ALERT_TAG)).toEqual({
      title: 'An alert', options: expect.objectContaining({ body: 'Made up', tag: TEST_ALERT_TAG, renotify: true }),
    });
  });

  it('says what it waits for: the question, the sign-up, the test', async () => {
    let signedUpNow!: () => void;
    const questions = askLater();
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await new Promise<void>((resolve) => { signedUpNow = resolve; }); return real(options); });
    vi.useFakeTimers();
    await mount();
    await pick('notices');
    expect(text()).toContain('Your browser asks you now. Choose Allow.');
    await act(async () => questions[0]('granted'));
    expect(text()).toContain('Your browser signs up for notifications. The first time can take half a minute.');
    expect(sent('/api/push/subscribe')).toEqual([]);
    await act(async () => signedUpNow());
    expect(text()).toContain('A test alert is on its way.');
    await act(async () => { vi.advanceTimersByTime(19_000); });
    expect(text()).toContain('A test alert is on its way.');
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(text()).toContain('No sign of the test alert yet. If you saw none, check the internet connection');
    expect(reaches()).toBe(true);
  });

  it.each([
    ['Edge', 'windowsEdge', 'crossed-out bell'],
    ['Chrome', 'linuxChrome', 'crossed-out bell'],
    ['Firefox', 'linuxFirefox', 'speech bubble'],
    ['Safari', 'mac', ''],
    ['Chrome on a phone', 'android', ''],
  ] as const)('shows cards in the open page alone when the question gets no answer, and says what to do in %s', async (_browser, agent, sign) => {
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    const questions = askLater();
    await mount();
    await pick('notices');
    expect(text()).toContain(`Your browser asks you now. Choose Allow. ${sign && `If you see no question, press the ${sign} beside the address. `}`);
    expect(text().includes('beside the address')).toBe(sign !== '');
    await act(async () => questions[0]('default'));
    expect(text()).toContain(`On while ${BRAND.name} is open.`);
    expect(text()).toContain(`Your browser has not allowed notifications yet, so nothing comes while ${BRAND.name} is closed.`);
    expect(text()).toContain(`Your browser asked and got no answer. ${sign ? `If you see a ${sign} beside the address, press it and allow notifications there. If not, press` : 'Press'} “Ask again” and choose Allow.`);
    expect([picked(), reaches()]).toEqual(['notices', false]);
    expect(subscribe).not.toHaveBeenCalled();
    await press('Ask again');
    await act(async () => questions[1]('granted'));
    expect(reaches()).toBe(true);
  });

  it('names the card on which a Mac asks about an app of its own, since no browser asks there', async () => {
    Object.assign(navigator, { userAgent: AGENTS.mac });
    Object.assign(window, { matchMedia: () => ({ matches: true }) });
    askLater();
    await mount();
    await pick('notices');
    expect(text()).toContain('Your Mac asks you now on a card in the top right corner of the screen. Point at it, press Options and choose Allow.');
    expect(text()).not.toContain('Your browser asks');
  });

  it('goes on by itself when the person allows it after the browser gave up asking', async () => {
    browser.answer = 'default';
    await mount();
    await pick('notices');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('got no answer');
    browser.permission = 'granted';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(reaches()).toBe(true);
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    // Once is enough, and only a press of the person's counts.
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(subscribe).toHaveBeenCalledTimes(1);
    await pick('off');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(reaches()).toBe(false);
  });

  describe('once the page with the button is gone', () => {
    /** The app around that page. It stays open, and the person opens the page and leaves it. */
    async function mountAround(first: 'page' | 'app' = 'page') {
      vi.useFakeTimers();
      vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
      let show!: (page: boolean) => void;
      function Page({ alerts }: { alerts: RenewedAlerts }) {
        view = AlertsSection({ pushStatus: snapshot().pushStatus, alerts, onSnapshot: () => undefined });
        return null;
      }
      function Around() {
        const alerts = useRenewedAlerts(KEY);
        const [there, setThere] = useState(false);
        show = setThere;
        return there ? <Page alerts={alerts} /> : null;
      }
      root = emptyRoot();
      await act(async () => root!.render(<Around />));
      if (first === 'page') await act(async () => show(true));
      return { leave: () => act(async () => show(false)) };
    }
    /** The person comes back to the window, and a while passes. */
    const back = () => act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(5_000); });

    it('counts the yes that comes then, once', async () => {
      browser.answer = 'default';
      const page = await mountAround();
      await pick('notices');
      await page.leave();
      await back();
      expect(subscribe).not.toHaveBeenCalled();
      browser.permission = 'granted';
      await back();
      await back();
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect([...signedUp]).toEqual([HERE]);
      expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    });

    it('counts it after a reload', async () => {
      browser.permission = 'granted';
      rememberWanted(true);
      await mountAround('app');
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect([subscribe.mock.calls.length, [...signedUp], alertsWanted()]).toEqual([1, [HERE], false]);
    });

    it('leaves a yes to the page with the button while that is there', async () => {
      browser.answer = 'default';
      await mountAround();
      await pick('notices');
      browser.permission = 'granted';
      await back();
      expect(subscribe).toHaveBeenCalledTimes(1);
      expect(text()).toContain('A test alert is on its way.');
    });

    it.each([
      ['switched back first', async () => { await pick('off'); }],
      ['turned alerts on and off in another window', async () => { rememberWanted(false); }],
    ])('takes no yes when the person %s', async (_what, first) => {
      browser.answer = 'default';
      const page = await mountAround();
      await pick('notices');
      await first();
      await page.leave();
      browser.permission = 'granted';
      await back();
      expect(subscribe).not.toHaveBeenCalled();
    });
  });

  it('says no longer what came of a press once another window changed it', async () => {
    subscribe.mockRejectedValueOnce(new DOMException('Registration failed - could not connect to push server', 'AbortError'));
    await mount();
    await pick('notices');
    expect(text()).toContain('That did not work.');
    browser.sub = signUpOf(KEY);
    signedUp.add(HERE);
    await act(async () => receive(snapshot()));
    expect(reaches()).toBe(true);
    expect(text()).not.toContain('That did not work.');
  });

  it('says no longer that nobody answered when the person blocks it after the browser gave up asking', async () => {
    browser.answer = 'default';
    await mount();
    await pick('notices');
    expect(text()).toContain('got no answer');
    browser.permission = 'denied';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('Your browser blocks notifications from');
    expect(text()).not.toContain('got no answer');
  });

  it('takes no yes any more once the person switched back while the browser still asked', async () => {
    const questions = askLater();
    await mount();
    await pick('notices');
    expect(picked()).toBe('notices');
    await pick('off');
    expect([picked(), text().includes('asks you now')]).toEqual(['off', false]);
    await act(async () => questions[0]('granted'));
    expect([picked(), reaches()]).toEqual(['off', false]);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('says nothing of an earlier press while the browser asks again', async () => {
    const questions = askLater();
    await mount();
    await pick('notices');
    // The browser takes its time to say what it is signed up with.
    let say!: () => void;
    const { getRegistration } = navigator.serviceWorker;
    Object.assign(navigator.serviceWorker, { getRegistration: () => new Promise((resolve) => { say = () => resolve(undefined); }) });
    await act(async () => questions[0]('default'));
    Object.assign(navigator.serviceWorker, { getRegistration });
    await pick('off');
    await pick('notices');
    await act(async () => say());
    expect(questions).toHaveLength(2);
    expect(text()).toContain('Your browser asks you now.');
    expect(text()).not.toContain('got no answer');
    expect(picked()).toBe('notices');
  });

  it('turns off when that is pressed while the browser signs up or a test is on its way', async () => {
    let goAhead!: () => void;
    const until = () => new Promise<void>((resolve) => { goAhead = resolve; });
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await until(); return real(options); });
    await mount();
    await pick('notices');
    await pick('off');
    expect(picked()).toBe('off');
    await act(async () => goAhead());
    expect([picked(), browser.sub, [...signedUp], sent('/api/push/test')]).toEqual(['off', null, [], []]);

    const server = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(server));
    answer.mockImplementation(async (url, body) => {
      if (url === '/api/push/test') await until();
      return server(url, body);
    });
    await pick('notices');
    expect(reaches()).toBe(true);
    await pick('off');
    await act(async () => goAhead());
    expect([picked(), browser.sub, [...signedUp]]).toEqual(['off', null, []]);
    expect(text()).not.toContain('test alert');
  });

  it('turns on after all when that is the last press while the browser signs up', async () => {
    let goAhead!: () => void;
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await new Promise<void>((resolve) => { goAhead = resolve; }); return real(options); });
    await mount();
    await pick('notices');
    await pick('off');
    await pick('notices');
    expect(picked()).toBe('notices');
    await act(async () => goAhead());
    expect([reaches(), browser.sub !== null, [...signedUp]]).toEqual([true, true, [HERE]]);
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
  });

  it('leaves the sign-up alone that another window made while the test was on its way', async () => {
    await mount();
    await pick('notices');
    const { unsubscribe } = browser.sub!;
    answer.mockImplementationOnce(async () => {
      browser.sub = signUpOf(KEY, `${HERE}-newer`);
      return Response.json({ sent: 0, failed: 0, refusal: null });
    });
    await press('Send a test');
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('goes on turning off when a test before it ends late', async () => {
    await mount();
    await pick('notices');
    const server = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(server));
    const goAhead: Record<string, () => void> = {};
    answer.mockImplementation(async (url, body) => {
      if (url !== '/api/push/test') await new Promise<void>((resolve) => { goAhead[url] = resolve; });
      return server(url, body);
    });
    await press('Send a test');
    await pick('off');
    await act(async () => goAhead['/api/push/status']());
    expect(picked()).toBe('off');
    expect(text()).not.toContain('test alert');
    await act(async () => goAhead['/api/push/unsubscribe']());
    expect([picked(), browser.sub]).toEqual(['off', null]);
  });

  it('leaves alerts off that were turned on and off again in another window', async () => {
    browser.answer = 'default';
    await mount();
    await pick('notices');
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    await act(async () => receive(snapshot()));
    expect(reaches()).toBe(true);
    expect(text()).not.toContain('got no answer');
    browser.sub = null;
    signedUp.clear();
    localStorage.setItem(ALERT_CHOICE_KEY, 'off');
    await act(async () => { window.dispatchEvent(Object.assign(new Event('storage'), { key: ALERT_CHOICE_KEY })); });
    await act(async () => receive(snapshot()));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(picked()).toBe('off');
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('keeps a sign-up when a proxy in front of the server answers 400', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    answer.mockImplementationOnce(async () => new Response('Bad Request', { status: 400 }));
    await expect(giveSignUp(browser.sub as unknown as PushSubscription)).rejects.toThrow('HTTP 400');
    expect(browser.sub).not.toBeNull();
  });

  /** The words a person reads after a press that failed. Nothing of the try may be left, and the open page shows cards. */
  async function failedPress(): Promise<string> {
    await mount();
    await pick('notices');
    expect([picked(), browser.sub, sent('/api/push/test')]).toEqual(['notices', null, []]);
    expect(text()).toContain(`On while ${BRAND.name} is open.`);
    expect(text()).not.toContain('stopped coming');
    return text();
  }

  it.each([
    ['mac', 'Use Safari, Chrome, Edge or Firefox for them.'],
    ['windowsEdge', 'Use Chrome, Edge or Firefox for them.'],
    ['linuxFirefox', 'Use Chrome, Chromium, Edge or Firefox for them.'],
    // Edge on a phone gives an address that leads nowhere.
    ['android', 'Use Chrome, Firefox or Samsung Internet for them.'],
  ] as const)('names the browsers that can when the server does not know the push service of one on %s', async (agent, others) => {
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    answer.mockImplementationOnce(async () => Response.json({ error: 'Dusk does not know the service.' }, { status: 400 }));
    expect(await failedPress()).toContain(`That did not work. Dusk does not know the service. ${others}`);
  });

  it('does not call it stopped on the next visit either, where an earlier version left a sign-up that no server takes', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    answer.mockImplementationOnce(async () => Response.json({ error: 'No' }, { status: 400 }));
    await expect(giveSignUp(browser.sub as unknown as PushSubscription)).rejects.toThrow('No');
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser.');
  });

  it('names no other browser when a proxy in front of the server answers 400', async () => {
    answer.mockImplementationOnce(async () => new Response('Bad Request', { status: 400 }));
    expect(await failedPress()).toContain(`That did not work. ${BRAND.name} answered with an error, HTTP 400.`);
  });

  it.each([
    ['Brave with its push service off', 'Registration failed - push service error', { brave: {} }, 'switch on “Use Google services for push messaging”, start Brave again'],
    ['a browser that has no push service', 'Registration failed - push service not available', {}, 'This browser has no service that brings notifications. Use Chrome'],
    ['a network that keeps it away', 'Registration failed - could not connect to push server', {}, 'could not reach the service that brings its notifications. Check your internet connection'],
    ['Brave on such a network', 'Registration failed - could not connect to push server', { brave: {} }, 'could not reach the service that brings its notifications. Check your internet connection'],
    ['a browser that does not trust the address', 'An SSL certificate error occurred', {}, `open ${BRAND.name} at one with a certificate that it trusts`, 'SecurityError'],
    ['a browser that keeps no data', 'Failed to register a ServiceWorker: The user denied permission to use Service Worker.', {}, "let this address keep data, in the browser's settings", 'NotSupportedError'],
  ])('says what to do in %s', async (_case, message, more, words, name = 'AbortError') => {
    Object.assign(navigator, more);
    subscribe.mockRejectedValueOnce(new DOMException(message, name));
    const said = await failedPress();
    expect(said).toContain(words);
    expect(said).not.toContain('Registration failed');
  });

  it('says what to do in a browser that keeps nothing at all, not even what the person chose', async () => {
    const no = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: no, setItem: no, removeItem: no });
    Object.assign(navigator.serviceWorker, { getRegistration: async () => no(), register: async () => no() });
    expect(await failedPress()).toContain("let this address keep data, in the browser's settings");
  });

  it('does not call it stopped after a try that failed in a browser that does not let go of its sign-up', async () => {
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => {
      const sub = await real(options);
      sub.unsubscribe.mockRejectedValue(new Error('AbortError'));
      return sub;
    });
    answer.mockImplementationOnce(async () => new Response('Bad Request', { status: 400 }));
    await mount();
    await pick('notices');
    expect(browser.sub).not.toBeNull();
    expect(text()).toContain(`Nothing comes to this browser while ${BRAND.name} is closed.`);
    expect(text()).toContain('That did not work.');
  });

  it('tries again when that is pressed after Dusk had stopped in between', async () => {
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    answer.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await failedPress()).toContain(`That did not work. ${unreachable()}`);
    answer.mockImplementation(real);
    await press('Turn on again');
    expect(reaches()).toBe(true);
  });

  describe('in a browser that does not reach its push service', () => {
    /** Each sign-up of the browser from now on, which ends when the test says so. */
    let signUps: (() => void)[];
    const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    beforeEach(async () => {
      signUps = [];
      const real = subscribe.getMockImplementation()!;
      onTestFinished(() => void subscribe.mockImplementation(real));
      subscribe.mockImplementation((options) => new Promise((resolve) => signUps.push(() => resolve(real(options)))));
      // Brave refuses at once while its service is switched off. So this one has it on.
      Object.assign(navigator, { brave: {} });
      vi.useFakeTimers();
      await mount();
      await pick('notices');
      await pass(59_000);
      expect(text()).toContain('Your browser signs up for notifications.');
      await pass(1_000);
      expect(text()).toContain('That did not work. Your browser could not reach the service that brings its notifications.');
      expect(reaches()).toBe(false);
    });

    it('gives up after a minute, and keeps nothing of a sign-up that comes later', async () => {
      await act(async () => signUps[0]());
      expect(browser.sub).toBeNull();
      expect([picked(), reaches(), sent('/api/push/subscribe')]).toEqual(['notices', false, []]);
    });

    it('keeps it when another window has turned alerts on with it by then', async () => {
      signedUp.add(HERE);
      await act(async () => signUps[0]());
      expect(browser.sub).not.toBeNull();
    });

    it('keeps it when the person has pressed again by then', async () => {
      await pick('notices');
      await act(async () => signUps[0]());
      expect(browser.sub).not.toBeNull();
      await act(async () => signUps[1]());
      expect(reaches()).toBe(true);
    });
  });

  it('is on when only the answer to the sign-up got lost', async () => {
    const real = answer.getMockImplementation()!;
    answer.mockImplementationOnce(async (url, body) => { await real(url, body); throw new TypeError('Failed to fetch'); });
    await mount();
    await pick('notices');
    expect(reaches()).toBe(true);
    expect(text()).not.toContain('Could not');
  });

  it('has it turned on again when the push service does not know this browser after all', async () => {
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    answer.mockImplementation(async (url, body) => {
      if (url !== '/api/push/test') return real(url, body);
      signedUp.clear();
      return Response.json({ sent: 0, failed: 1, refusal: null });
    });
    await mount();
    await pick('notices');
    expect([picked(), reaches(), browser.sub]).toEqual(['notices', false, null]);
    expect(text()).not.toContain('stopped coming');
    expect(text()).toContain('The test did not reach this browser. Press “Turn on again”.');
    answer.mockImplementation(real);
    await press('Turn on again');
    expect(reaches()).toBe(true);
  });

  it('counts the other browsers that get alerts', async () => {
    signedUp.add('https://fcm.googleapis.com/another');
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser. One other browser gets alerts.');
    await pick('notices');
    signedUp.add('https://fcm.googleapis.com/third');
    await act(async () => receive(snapshot()));
    expect(text()).toContain('2 other browsers get alerts too.');
  });

  it('counts nobody else while the one browser that is signed up may be this one', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    renewed = { ...renewed, renewing: true };
    await mount();
    expect(text()).toContain('Checking this browser');
    expect(text()).not.toContain('other browser');
    renewed = { ...renewed, renewing: false };
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => receive(snapshot()));
    expect(text()).toContain('Could not check whether notifications reach');
    expect(text()).not.toContain('other browser');
    browser.permission = 'denied';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('Your browser blocks notifications from');
    expect(text()).not.toContain('other browser');
  });

  it('says that it is on also when a live update makes it ask the server again', async () => {
    await mount();
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    let askAgain!: () => void;
    const askedAgain = new Promise<void>((resolve) => { askAgain = resolve; });
    // The update arrives before the first answer, and the answer to the second question takes its time.
    answer.mockImplementation(async (url, body) => {
      if (url !== '/api/push/status') return real(url, body);
      if (sent(url).length > 1) { askAgain(); return new Promise(() => {}); }
      receive(snapshot());
      await askedAgain;
      return real(url, body);
    });
    await pick('notices');
    await act(async () => askedAgain);
    expect([picked(), reaches()]).toEqual(['notices', true]);
  });

  it.each([
    ['made with another key', 'BPk-older', () => signedUp.add(EARLIER)],
    ['the server no longer has', KEY, () => {}],
  ])('says that alerts stopped for a sign-up %s, and replaces it', async (_why, key, happen) => {
    const earlier = signUpOf(key, EARLIER);
    browser = { ...browser, sub: earlier, permission: 'granted' };
    chooseAlerts('sound');
    happen();
    await mount();
    expect([picked(), reaches()]).toEqual(['sound', false]);
    expect(text()).toContain(`Notifications stopped coming to this browser while ${BRAND.name} is closed.`);
    // The one the server still counts is this browser itself.
    expect(text()).not.toContain('other browser');
    await press('Turn on again');
    expect(earlier.unsubscribe).toHaveBeenCalled();
    expect(renewed.settled).toHaveBeenCalled();
    expect([picked(), reaches()]).toEqual(['sound', true]);
    expect(text()).not.toMatch(/stopped coming|other browser/);
    expect([...signedUp]).toEqual([HERE]);
    expect(sent('/api/push/subscribe')).toEqual([expect.objectContaining({ sound: true })]);
    expect(madeWithKey(browser.sub as unknown as PushSubscription, KEY)).toBe(true);
    expect(madeWithKey(earlier as unknown as PushSubscription, KEY)).toBe(key === KEY);
    expect(madeWithKey({ options: {} } as unknown as PushSubscription, KEY)).toBe(true);
  });

  it('waits with its answer until the page has signed this browser up again', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    renewed = { ...renewed, renewing: true };
    await mount();
    expect(text()).toContain('Checking this browser');
    expect(sent('/api/push/status')).toEqual([]);
    signedUp.add(HERE);
    renewed = { ...renewed, renewing: false };
    await act(async () => receive(snapshot()));
    expect(reaches()).toBe(true);
  });

  it('stays on when the server does not hear that it is turned off', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    await mount();
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await pick('off');
    expect(browser.sub!.unsubscribe).not.toHaveBeenCalled();
    expect([picked(), reaches(), alertsTurnedOff()]).toEqual(['notices', true, false]);
    expect(text()).toContain(`Could not turn notifications off. ${unreachable()}`);

    // Heard, though the answer was lost.
    const real = answer.getMockImplementation()!;
    answer.mockImplementationOnce(async (url, body) => { await real(url, body); throw new TypeError('Failed to fetch'); });
    await pick('off');
    expect([picked(), alertsTurnedOff()]).toEqual(['off', true]);
    expect(text()).not.toContain('Could not turn notifications off.');
  });

  it('is off, and says so, when the browser does not drop its sign-up', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    browser.sub!.unsubscribe.mockRejectedValueOnce(new Error('AbortError'));
    signedUp.add(HERE);
    await mount();
    await pick('off');
    expect(browser.sub).not.toBeNull();
    expect(picked()).toBe('off');
    expect(text()).toContain('Off. Nothing appears in this browser.');
    expect(text()).not.toMatch(/stopped coming|Could not/);
    await pick('notices');
    expect([reaches(), alertsTurnedOff()]).toEqual([true, false]);
  });

  it.each<[string, () => void, string]>([
    ['the browser blocks it', () => { browser.permission = 'denied'; }, 'Your browser blocks notifications from'],
    ['the address is not secure', () => { Object.assign(window, { isSecureContext: false }); }, 'at an address that starts with https'],
    ['an iPhone opened it in Safari', () => {
      Object.assign(navigator, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)' });
      delete (window as { PushManager?: unknown }).PushManager;
    }, `add ${BRAND.name} to the Home Screen and open it from there.`],
    ['the browser has no alerts', () => { delete (window as { PushManager?: unknown }).PushManager; }, 'This browser cannot show notifications.'],
  ])('shows cards in the open page alone, and says what to do for more, when %s', async (_case, happen, words) => {
    happen();
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser.');
    expect(text()).toContain(`Only while ${BRAND.name} is open.`);
    expect(text()).toContain(words);
    await pick('sound');
    expect([picked(), subscribe.mock.calls]).toEqual(['sound', []]);
    expect(text()).toContain(`On while ${BRAND.name} is open.`);
    expect(text()).toContain(words);
    // Nothing that can be pressed here would change it.
    expect(text()).not.toMatch(/Ask again|Turn on again|Send a test/);
  });

  it('says so when the person refuses, and goes on when they allow it after all and come back', async () => {
    browser.answer = 'denied';
    await mount();
    await pick('notices');
    expect(text()).toContain('Your browser blocks notifications from');
    expect(subscribe).not.toHaveBeenCalled();

    browser.permission = 'granted';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(reaches()).toBe(true);
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
  });

  it('says so when the server cannot be asked', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    await mount();
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('Could not check whether notifications reach this browser.');
    signedUp.add(HERE);
    await press('Check again');
    expect(reaches()).toBe(true);
  });

  it.each([
    ['granted', 10_000, 'Could not check whether notifications reach this browser.'],
    ['default', 3_000, 'Off. Nothing appears in this browser.'],
  ])('says so when the browser never says what it is signed up with and its permission is "%s"', async (permission, limit, words) => {
    browser.permission = permission;
    Object.assign(navigator.serviceWorker, { getRegistration: () => new Promise(() => {}) });
    vi.useFakeTimers();
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(limit - 1); });
    expect(text()).toContain('Checking this browser');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(text()).toContain(words);
  });

  it('believes the browser more than its permission, which an iPhone gets wrong on a page that an alert opened', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'default' };
    signedUp.add(HERE);
    await mount();
    expect(reaches()).toBe(true);
    await press('Send a test');
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    await pick('off');
    expect([reaches(), [...signedUp]]).toEqual([false, []]);
    // There the yes stands in the answer alone.
    Object.assign(Notification, { requestPermission: async () => 'granted' });
    await pick('notices');
    expect([reaches(), browser.permission]).toEqual([true, 'default']);
  });

  it('asks again by itself when the server is back', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    expect(text()).toContain('Could not check whether notifications reach this browser.');
    await comeBack();
    expect(reaches()).toBe(true);
  });

  it('says who refused an alert and why, until one gets through', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    refusal = REFUSED;
    await mount();
    expect(text()).toContain('The last alert did not get through. Apple, which delivers alerts to this browser, did not take it: 403 BadJwtToken.');
    await press('Send a test');
    expect(text()).toContain('The test did not get through. Apple');
    refusal = { ...REFUSED, answer: null };
    await press('Send a test');
    expect(text()).toContain('could not reach Apple');
    refusal = null;
    await act(async () => receive(snapshot()));
    await press('Send a test');
    expect(text()).toContain('A test alert is on its way.');
    expect(text()).not.toContain('get through');
    // The next real alert is refused again.
    refusal = { ...REFUSED, at: '2026-01-01T01:00:00Z' };
    await act(async () => receive(snapshot()));
    expect(text()).toContain('The last alert did not get through.');
    expect(text()).not.toContain('test alert');
  });

  const home = { matchMedia: () => ({ matches: true }) };
  it.each<[string, keyof typeof AGENTS, object, string]>([
    ['Chrome or Edge', 'windowsEdge', {}, 'Press the icon left of the address, allow them there and come back here. A private window may never allow them'],
    ['Safari on a Mac', 'mac', { location: { hostname: 'dusk.example.com', port: '' } }, "Allow them in Safari's settings, under Websites, then come back here. A private window may never allow them, so use a normal one. Questions, approvals"],
    ['Safari on the computer itself', 'mac', { location: { hostname: '127.0.0.1', port: '8470' } }, `If you chose Allow, another page at “127.0.0.1” has alerts already. Open ${BRAND.name} at http://localhost:8470 then.`],
    ['an app that Edge installed', 'windowsEdge', home, 'Press the dots in the title bar, then “App settings”, allow them there and come back here.'],
    ['an app that Chrome installed', 'linuxChrome', home, 'Press the dots in the title bar, then “App info”, allow them there and come back here.'],
    ['an iPhone that has it on the Home Screen', 'iphone', home, `This iPhone blocks notifications from ${BRAND.name}. Allow them in its settings, under Notifications`],
  ])('says where %s allows them again', async (_browser, agent, more, words) => {
    browser.permission = 'denied';
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    Object.assign(window, more);
    await mount();
    expect(text()).toContain(words);
  });

  it('says that an iPhone is too old for alerts when Dusk on its Home Screen cannot have any', async () => {
    Object.assign(navigator, { userAgent: AGENTS.iphone });
    Object.assign(window, home);
    delete (window as { PushManager?: unknown }).PushManager;
    await mount();
    expect(text()).toContain('This iPhone is too old to show notifications. It needs version 16.4 or newer of its system.');
  });

  it.each<[keyof typeof AGENTS, object, string]>([
    ['mac', { location: { hostname: 'dusk.example.com' } }, 'allow notifications from “dusk.example.com” in System Settings, under Notifications. A Focus hides alerts too.'],
    ['macFirefox', {}, 'your Mac may ask about this browser on a card in the top right corner of the screen. Point at it, press Options and choose Allow.'],
    ['macFirefox', home, `your Mac may ask about ${BRAND.name} on a card in the top right corner of the screen.`],
    ['iphone', home, `allow notifications from ${BRAND.name} in the settings of this iPhone. A Focus hides alerts too.`],
    ['android', {}, 'allow notifications from this browser in the settings of this phone. “Do not disturb” hides alerts too.'],
  ])('says where to look when a test came on %s and nobody saw it', async (agent, more, words) => {
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    Object.assign(window, more);
    await mount();
    await pick('notices');
    await alertComes(TEST_ALERT_TAG);
    expect(text()).toContain(words);
  });
});

describe('the choice between a notification and one with a sound', () => {
  const rings = () => vi.mocked(playSound).mock.calls.length;
  const asked = () => sent('/api/push/subscribe').map((body) => (body as { sound: boolean }).sound);

  it('is heard at once, and the server hears of it without another question or test', async () => {
    const ask = vi.spyOn(Notification, 'requestPermission');
    await mount();
    await pick('sound');
    expect([picked(), rings(), asked()]).toEqual(['sound', 1, [true]]);
    await pick('notices');
    await pick('sound');
    expect([picked(), rings(), asked()]).toEqual(['sound', 2, [true, false, true]]);
    // The same once more changes nothing.
    await pick('sound');
    expect([rings(), asked()]).toEqual([2, [true, false, true]]);
    expect([ask.mock.calls.length, sent('/api/push/test')]).toEqual([1, [{ endpoint: HERE }]]);
    expect([subscribe.mock.calls.length, reaches()]).toEqual([1, true]);
  });

  it('goes back when the server does not hear of it, because the closed page would do as before', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await pick('sound');
    expect([picked(), text().includes(`Could not change it. ${unreachable()}`)]).toEqual(['notices', true]);
    await pick('sound');
    expect([picked(), text().includes('Could not change it.')]).toEqual(['sound', false]);
  });

  it('is told after the change that is on its way, and the last one stands', async () => {
    let goAhead!: () => void;
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await new Promise<void>((resolve) => { goAhead = resolve; }); return real(options); });
    await mount();
    await pick('notices');
    await pick('sound');
    await pick('notices');
    await pick('sound');
    await act(async () => goAhead());
    expect([picked(), reaches(), asked().at(-1)]).toEqual(['sound', true, true]);
  });

  /** Keeps back what the server says to a choice, until the test lets it go or fail. */
  function holdBack() {
    const held: { goAhead: () => void; fail: () => void }[] = [];
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    answer.mockImplementation(async (url, body) => {
      if (url === '/api/push/subscribe') await new Promise<void>((goAhead, fail) => held.push({ goAhead, fail: () => fail(new TypeError('Failed to fetch')) }));
      return real(url, body);
    });
    return held;
  }

  it('is what the server took last when two changes on their way fail, and not what was pressed first', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await pick('notices');
    await act(async () => held[0].fail());
    await act(async () => held[1].fail());
    expect([picked(), text().includes('Could not change it.')]).toEqual(['notices', true]);
  });

  it('sends a test that is pressed while a change is on its way, after it', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await press('Send a test');
    expect(sent('/api/push/test')).toEqual([]);
    await act(async () => held[0].goAhead());
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
  });

  it('is what was pressed last when only the first of three changes fails', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await pick('notices');
    await pick('sound');
    await act(async () => held[0].fail());
    await act(async () => held[1].goAhead());
    await act(async () => held[2]?.goAhead());
    expect([picked(), asked().at(-1)]).toEqual(['sound', true]);
  });

  it('is what the server took last when the next change comes while the page still looks after the failure of the first', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    const real = answer.getMockImplementation()!;
    let status!: () => void;
    await pick('sound');
    answer.mockImplementation(async (url, body) => {
      if (url === '/api/push/status') await new Promise<void>((resolve) => { status = resolve; });
      return real(url, body);
    });
    await act(async () => held[0].fail());
    expect(picked()).toBe('notices');
    await pick('sound');
    await act(async () => { status(); held[1].fail(); });
    await act(async () => status());
    expect(picked()).toBe('notices');
  });

  it('stays as the sign-up brought it to the server when it changed while the browser signed up, and only the next try fails', async () => {
    let goAhead!: () => void;
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await new Promise<void>((resolve) => { goAhead = resolve; }); return real(options); });
    await mount();
    await pick('notices');
    await pick('sound');
    const held = holdBack();
    await act(async () => goAhead());
    await act(async () => held[0].goAhead());
    await act(async () => held[1].fail());
    expect([picked(), asked()]).toEqual(['sound', [true, true]]);
  });

  it.each(['notices', 'off'] as const)('goes back to what it was when "%s" is pressed during a test and does not reach the server', async (next) => {
    signedUpBefore();
    chooseAlerts('sound');
    await mount();
    let tested!: () => void;
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    answer.mockImplementation(async (url, body) => {
      if (url === '/api/push/test') await new Promise<void>((resolve) => { tested = resolve; });
      if (url === '/api/push/subscribe' || url === '/api/push/unsubscribe') throw new TypeError('Failed to fetch');
      return real(url, body);
    });
    await press('Send a test');
    await pick(next);
    await act(async () => tested());
    expect([picked(), [...signedUp]]).toEqual(['sound', [HERE]]);
  });

  it('is "Off", also on the server, when that is pressed while a test waits for a change', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await press('Send a test');
    await pick('off');
    await act(async () => held[0].goAhead());
    expect([picked(), [...signedUp], sent('/api/push/test')]).toEqual(['off', [], []]);
  });

  it('sends one test when it is pressed twice while a change is on its way, also when another change follows', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await press('Send a test');
    await press('Send a test');
    await pick('notices');
    await act(async () => held[0].goAhead());
    await act(async () => held[1].goAhead());
    expect([picked(), asked().at(-1), sent('/api/push/test')]).toEqual(['notices', false, [{ endpoint: HERE }]]);
  });

  it.each([
    ['twice', []],
    ['again after another choice', ['notices']],
  ] as const)('is "Off", also on the server, when that is pressed %s and only the first try fails', async (_how, between) => {
    signedUpBefore();
    chooseAlerts('sound');
    await mount();
    const real = answer.getMockImplementation()!;
    onTestFinished(() => void answer.mockImplementation(real));
    let fail!: () => void;
    let tries = 0;
    answer.mockImplementation(async (url, body) => {
      if (url === '/api/push/unsubscribe' && ++tries === 1) await new Promise<void>((_, reject) => { fail = () => reject(new TypeError('Failed to fetch')); });
      return real(url, body);
    });
    await pick('off');
    for (const choice of between) await pick(choice);
    await pick('off');
    await act(async () => fail());
    expect([picked(), [...signedUp], alertsTurnedOff()]).toEqual(['off', [], true]);
  });

  it('says that it could not change when a test waits for a change that fails, and sends none', async () => {
    signedUpBefore();
    chooseAlerts('notices');
    await mount();
    const held = holdBack();
    await pick('sound');
    await press('Send a test');
    await act(async () => held[0].fail());
    expect([picked(), text().includes('Could not change it.'), sent('/api/push/test')]).toEqual(['notices', true, []]);
  });

  it('is "Off" in the end when that was pressed last, whatever else is on its way', async () => {
    let goAhead!: () => void;
    const real = subscribe.getMockImplementation()!;
    subscribe.mockImplementationOnce(async (options) => { await new Promise<void>((resolve) => { goAhead = resolve; }); return real(options); });
    await mount();
    await pick('notices');
    await pick('sound');
    await pick('off');
    await act(async () => goAhead());
    expect([picked(), [...signedUp], alertsTurnedOff()]).toEqual(['off', [], true]);
  });

  it('goes back from "Off" when the browser does not say what it is signed up with', async () => {
    signedUpBefore();
    await mount();
    vi.useFakeTimers();
    navigator.serviceWorker.getRegistration = () => new Promise(() => {});
    await pick('off');
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect([picked(), [...signedUp], alertsTurnedOff()]).toEqual(['notices', [HERE], false]);
    expect(text()).toContain('Could not turn notifications off.');
  });

  it('stays where the browser refuses, and a later yes there is enough', async () => {
    const permission = new EventTarget();
    Object.assign(navigator, { permissions: { query: async () => permission } });
    browser.permission = 'denied';
    await mount();
    await pick('sound');
    expect([picked(), reaches()]).toEqual(['sound', false]);
    // Chrome asks beside the address, and the page keeps the focus all the while.
    browser.permission = 'granted';
    await act(async () => { permission.dispatchEvent(new Event('change')); });
    expect([picked(), reaches(), asked()]).toEqual(['sound', true, [true]]);
  });

  it('rings for a test that the person sends, and not for the one that follows the choice', async () => {
    await mount();
    await pick('sound');
    await alertComes(TEST_ALERT_TAG);
    expect(rings()).toBe(1);
    await press('Send a test');
    await alertComes(TEST_ALERT_TAG);
    expect(rings()).toBe(2);
    await pick('notices');
    await press('Send a test');
    await alertComes(TEST_ALERT_TAG);
    expect(rings()).toBe(2);
  });

  it('can be heard first, whatever is chosen', async () => {
    await mount();
    await press('Play it');
    expect([picked(), rings(), text().includes('no sound')]).toEqual(['off', 1, false]);
    vi.mocked(playSound).mockResolvedValueOnce(false);
    await press('Play it');
    expect(text()).toContain("This browser played no sound. Let this address play sounds, in the browser's settings.");
  });

  it('says that the browser holds the sound back after the page was opened again, until the next press', async () => {
    const HELD = 'Your browser holds the sound back until you press something here.';
    const opened = async (choice: AlertChoice, { ready = false, pressed = false } = {}) => {
      if (root) await act(async () => root!.unmount());
      vi.mocked(soundReady).mockResolvedValue(ready);
      Object.assign(navigator, { userActivation: { hasBeenActive: pressed } });
      chooseAlerts(choice);
      await mount();
      return text().includes(HELD);
    };
    expect([await opened('notices'), await opened('sound', { ready: true }), await opened('sound', { pressed: true })]).toEqual([false, false, false]);
    expect(await opened('sound')).toBe(true);
    await act(async () => { window.dispatchEvent(new Event('click')); });
    expect(text()).not.toContain(HELD);
  });

  const inApp = { matchMedia: () => ({ matches: true }) };
  const closed = (what: string, where = ' in a tab') => `With sound, ${BRAND.name} rings while it is open${where}. When it is closed, ${what}.`;
  it.each<[string, keyof typeof AGENTS, object, string | null]>([
    ['Chrome on a Mac', 'macChrome', {}, closed('the notification comes without a sound')],
    ['Edge on a Mac', 'macEdge', {}, closed('the notification comes without a sound')],
    ['an app that Chrome installed on a Mac', 'macChrome', inApp, closed('the notification comes without a sound', '')],
    ['Chrome on Linux', 'linuxChrome', {}, closed('your desktop decides whether the notification has a sound')],
    ['Safari on a Mac', 'mac', {}, null],
    ['Firefox on a Mac', 'macFirefox', {}, null],
    ['Edge on Windows', 'windowsEdge', {}, null],
    ['an iPhone', 'iphone', inApp, null],
    ['Chrome on Android', 'android', {}, null],
  ])('says what %s does not do, and nothing where it does all of it', async (_browser, agent, more, words) => {
    Object.assign(navigator, { userAgent: AGENTS[agent] });
    Object.assign(window, more);
    await mount();
    const limit = () => markup().match(/data-alert-limit[^>]*>([^<]*)/)?.[1] ?? null;
    // It stands beside the choice before anything is chosen, and stays there.
    expect(limit()).toBe(words);
    await pick('sound');
    expect([reaches(), limit()]).toEqual([true, words]);
  });

  describe('for a browser that had alerts before there was a choice', () => {
    async function openApp() {
      vi.useFakeTimers();
      vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
      function Around() {
        useRenewedAlerts(KEY);
        return null;
      }
      root = emptyRoot();
      await act(async () => root!.render(<Around />));
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    }

    it('is a notification without a sound', async () => {
      signedUpBefore();
      await openApp();
      expect([chosenAlerts(), asked()]).toEqual(['notices', [false]]);
    });

    it('ends here where "Off" was chosen and the browser did not say then what it is signed up with', async () => {
      signedUpBefore();
      chooseAlerts('off');
      const { unsubscribe } = browser.sub!;
      await openApp();
      expect([[...signedUp], unsubscribe.mock.calls.length, asked()]).toEqual([[], 1, []]);
    });

    it('leaves the browser its new sign-up when the person turned them on again while the old one was ending', async () => {
      signedUpBefore();
      chooseAlerts('off');
      const { unsubscribe } = browser.sub!;
      const real = answer.getMockImplementation()!;
      answer.mockImplementationOnce(async (url, body) => { chooseAlerts('notices'); return real(url, body); });
      await openApp();
      expect([sent('/api/push/unsubscribe').length, unsubscribe.mock.calls.length]).toEqual([1, 0]);
    });

    it('is none where the person has turned them off, and stays what they chose', async () => {
      signedUpBefore();
      localStorage.setItem(TURNED_OFF_KEY, '1');
      await openApp();
      expect([chosenAlerts(), asked()]).toEqual([null, []]);
      localStorage.removeItem(TURNED_OFF_KEY);
      chooseAlerts('sound');
      await act(async () => root!.unmount());
      await openApp();
      expect([chosenAlerts(), asked()]).toEqual(['sound', [true]]);
    });
  });
});

describe('alerts on the last screen of setup', () => {
  const inSetup = (live = true) => mount((snap) => BrowserAlertsRow({ live, pushStatus: snap.pushStatus, alerts: renewed }));
  const button = () => control('data-onb-alerts-act', true);

  it('says that they are off until the one press that turns them on, in the words of Settings', async () => {
    await inSetup();
    expect(text()).toContain('Alerts in this browser Off. Nothing appears in this browser.');
    expect([picked(), button()]).toEqual(['off', undefined]);
    await pick('sound');
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    await alertComes(TEST_ALERT_TAG);
    expect([picked(), reaches()]).toEqual(['sound', true]);
    expect(text()).toContain('The test alert reached this browser.');
    expect(button()!.children).toBe('Send a test');
  });

  it.each<[string, () => void]>([
    ['a private window', () => { browser.answer = 'denied'; }],
    ['plain http', () => { Object.assign(window, { isSecureContext: false }); }],
  ])('says that it works while the page is open, and has no button that cannot work, in %s', async (_where, happen) => {
    happen();
    await inSetup();
    await pick('notices');
    expect([picked(), button()]).toEqual(['notices', undefined]);
    expect(text()).toContain(`On while ${BRAND.name} is open.`);
    expect(text()).toMatch(/Your browser blocks notifications from|Browsers allow notifications on a secure address only/);
  });

  it('keeps setup open when Escape takes the question away, and only then', async () => {
    const questions = askLater();
    await inSetup();
    const escape = () => {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(escape()).toBe(false);
    await pick('notices');
    expect(escape()).toBe(true);
    await act(async () => questions[0]('default'));
    expect(escape()).toBe(false);
    expect(button()!.children).toBe('Ask again');
  });

  it('asks again on another press, for a question that was clicked away, and signs up once', async () => {
    const questions = askLater();
    await inSetup();
    await pick('notices');
    await pick('notices');
    expect(questions).toHaveLength(2);
    // A browser can answer both at once.
    await act(async () => questions[1]('granted'));
    await act(async () => questions[0]('granted'));
    expect(text()).toContain('A test alert is on its way.');
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('changes nothing in a replay, and says where it is chosen', async () => {
    await inSetup(false);
    expect(text()).toContain('Off. Nothing appears in this browser. You choose it in Settings.');
    expect(ALERT_CHOICES.map((choice) => control('data-alert-choice', choice)!.disabled)).toEqual([true, true, true]);
    expect(button()).toBeUndefined();
  });
});

describe('what alerts the person, and when', () => {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

  it('shows the saved times and changes one thing at a time', async () => {
    await mount();
    expect(control('dataAttr', 'start')).toMatchObject({ value: '22:30' });
    expect(control('dataAttr', 'end')).toMatchObject({ value: '07:15' });
    expect(text()).toContain('Only urgent cards alert you then, without a sound.');
    expect(markup()).not.toContain('data-quiet-zone');

    await flip('alert-failures', false);
    await setTime('start', '23:05');
    expect(sent('/api/alerts')).toEqual([{ alerts: { urgentFailures: false } }, { quietHours: { start: '23:05', timezone: here } }]);
    expect([isOn('alert-asks'), isOn('alert-failures')]).toEqual([true, false]);
    expect(control('dataAttr', 'start')).toMatchObject({ value: '23:05' });
    expect(text()).toContain('Saved');

    await setTime('end', '23:05');
    expect(text()).toContain('Both times are the same, so there are no quiet hours.');
    await flip('quiet-hours', false);
    expect(text()).toContain('Off. Alerts can come at any hour.');
    expect(control('dataAttr', 'start')).toBeUndefined();
  });

  it.each([['New York', 'America/New_York'], ['Kolkata', 'Asia/Kolkata']])('counts on the clock of the person in %s who sets the hours', async (city, name) => {
    vi.stubEnv('TZ', name);
    // Some browsers name this zone Asia/Calcutta.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Nobody saved any yet, so the clock of the server counts.
    settings.quietHours = { enabled: true, start: '22:00', end: '08:00', timezone: 'UTC' };
    await mount();
    expect(text()).toContain(`UTC time Use ${city} time`);
    await setTime('end', '07:00');
    expect(settings.quietHours).toEqual({ enabled: true, start: '22:00', end: '07:00', timezone: zone });
    expect(markup()).not.toContain('data-quiet-zone');
    settings.quietHours.timezone = 'UTC';
    await act(async () => receive(snapshot()));
    await flip('quiet-hours', false);
    await flip('quiet-hours', true);
    expect(sent('/api/alerts').slice(1)).toEqual([
      { quietHours: { enabled: false, timezone: zone } }, { quietHours: { enabled: true, timezone: zone } },
    ]);
  });

  it('names the place when the times were saved elsewhere, and moves them here', async () => {
    settings.quietHours.timezone = here === 'America/Argentina/Buenos_Aires' ? 'Asia/Tokyo' : 'America/Argentina/Buenos_Aires';
    await mount();
    expect(text()).toContain(here === 'America/Argentina/Buenos_Aires' ? 'Tokyo time' : 'Buenos Aires time');
    const button = control('data-quiet-zone', true)!;
    await act(async () => (control('variant', 'tertiary', button.children)!.onClick as () => void)());
    expect(sent('/api/alerts')).toEqual([{ quietHours: { timezone: here } }]);
    expect(markup()).not.toContain('data-quiet-zone');
  });

  it.each([
    // Both show the same time in winter, and Berlin is an hour ahead in summer.
    ['Africa/Lagos', '2026-12-15T12:00:00Z', true],
    // The same in summer, and Berlin is an hour behind in winter, also seen from the first day of summer time.
    ['Africa/Johannesburg', '2026-03-30T12:00:00Z', true],
    ['Europe/Paris', '2026-12-15T12:00:00Z', false],
  ])('tells a browser in %s whose clock counts when the two only agree for now', async (zone, now, differs) => {
    vi.stubEnv('TZ', zone);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
    onTestFinished(() => clock.mockRestore());
    settings.quietHours.timezone = 'Europe/Berlin';
    await mount();
    expect(text().includes('Berlin time')).toBe(differs);
  });

  it('shows two quick choices at once and saves them in their order', async () => {
    await mount();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = answer.getMockImplementation()!;
    answer.mockImplementationOnce(async (url, body) => { await held; return real(url, body); });
    await flip('alert-asks', false);
    await flip('alert-asks', true);
    await flip('alert-failures', false);
    expect(sent('/api/alerts')).toHaveLength(1);
    // A live update from before the first save changes nothing on screen.
    await act(async () => receive(snapshot()));
    expect([isOn('alert-asks'), isOn('alert-failures')]).toEqual([true, false]);
    await act(async () => { release(); await held; });
    await vi.waitFor(() => expect(sent('/api/alerts')).toHaveLength(3));
    await act(async () => undefined);
    expect(settings.alerts).toEqual({ humanBlockingAsks: true, urgentFailures: false });
    expect([isOn('alert-asks'), isOn('alert-failures')]).toEqual([true, false]);
  });

  it('asks the server before it reports a failure, and tries again', async () => {
    await mount();
    const real = answer.getMockImplementation()!;
    // Saved, though the answer was lost.
    answer.mockImplementationOnce(async (url, body) => { await real(url, body); throw new TypeError('Failed to fetch'); });
    await flip('alert-asks', false);
    expect(isOn('alert-asks')).toBe(false);
    expect(markup()).not.toContain('data-alerts-error');
    // Not saved.
    answer.mockImplementationOnce(async () => Response.json({ error: 'Gateway error' }, { status: 502 }));
    await flip('alert-asks', true);
    expect(isOn('alert-asks')).toBe(false);
    expect(text()).toContain('Could not save. Gateway error');
    // Nobody answers. Each browser words that in its own way, so the page has the words of its line on top.
    answer.mockRejectedValueOnce(new TypeError('Load failed')).mockRejectedValueOnce(new TypeError('Load failed'));
    await flip('alert-asks', true);
    expect(text()).toContain(`Could not save. ${unreachable()}`);
    await press('Try again');
    expect(isOn('alert-asks')).toBe(true);
    expect(markup()).not.toContain('data-alerts-error');
  });

  it('says in its own row what was not saved, and loses no choice', async () => {
    await mount();
    const real = answer.getMockImplementation()!;
    answer.mockRejectedValue(new TypeError('Failed to fetch'));
    await setTime('start', '23:05');
    await setTime('end', '06:40');
    await flip('alert-failures', false);
    expect(control('dataAttr', 'start')).toMatchObject({ value: '22:30' });
    const failures = () => ['Questions, approvals and sign-ins', 'Failed runs and broken connections', 'Quiet hours']
      .map((title) => control('title', title)!.failure);
    const message = `Could not save. ${unreachable()}`;
    expect(failures()).toEqual([undefined, message, message]);

    answer.mockImplementation(real);
    calls.length = 0;
    await flip('quiet-hours', false);
    // Everything in that row, and nothing of another one.
    expect(sent('/api/alerts')).toEqual([{ quietHours: { start: '23:05', end: '06:40', enabled: false, timezone: here } }]);
    expect(failures()).toEqual([undefined, message, undefined]);
    expect(text()).toContain('Saved');
    await press('Try again');
    expect(sent('/api/alerts')[1]).toEqual({ alerts: { urgentFailures: false } });
    expect(markup()).not.toContain('data-alerts-error');
  });

  it('forgets what failed once the server holds something else there', async () => {
    await mount();
    const real = answer.getMockImplementation()!;
    answer.mockRejectedValue(new TypeError('Failed to fetch'));
    await setTime('end', '06:40');
    await flip('alert-failures', false);
    answer.mockImplementation(real);
    await act(async () => receive(snapshot()));
    expect(text().match(/Could not save/g)).toHaveLength(2);
    // The person sets another end on their phone, and the switch was saved after all.
    settings.quietHours.end = '08:00';
    settings.alerts.urgentFailures = false;
    await act(async () => receive(snapshot()));
    expect(markup()).not.toContain('data-alerts-error');
    calls.length = 0;
    await setTime('start', '23:00');
    expect(sent('/api/alerts')).toEqual([{ quietHours: { start: '23:00', timezone: here } }]);
  });

  it('names no zone that this browser does not know itself', async () => {
    const unknown = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'Etc/Unknown' } as Intl.ResolvedDateTimeFormatOptions);
    onTestFinished(() => unknown.mockRestore());
    await mount();
    await flip('quiet-hours', false);
    expect(sent('/api/alerts')).toEqual([{ quietHours: { enabled: false } }]);
  });

  it('leaves out what an older server does not send', async () => {
    const { settings: _absent, ...older } = snapshot().pushStatus;
    await mount((_snap, onSnapshot) => AlertsSection({ pushStatus: older, onSnapshot }));
    expect(text()).toContain('In this browser');
    expect(text()).not.toContain('Quiet hours');
  });
});

describe('a time field', () => {
  it('saves a typed time once, on Enter, on leaving the field or after a pause', async () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    await mount(() => TimeField({ label: 'Start', value: '22:00', onSave, dataAttr: 'start' }));
    const field = () => control('type', 'time')!;
    const typed = (value: string) => act(async () => (field().onChange as (e: unknown) => void)({ target: { value } }));
    await typed('21:00');
    await typed('');
    await act(async () => (field().onBlur as () => void)());
    expect(field().value).toBe('22:00');
    expect(onSave).not.toHaveBeenCalled();

    await typed('21:40');
    expect(field().value).toBe('21:40');
    await act(async () => (field().onKeyDown as (e: unknown) => void)({ key: 'Enter' }));
    await act(async () => (field().onBlur as () => void)());
    expect(onSave.mock.calls).toEqual([['21:40']]);

    await typed('21:45');
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(onSave.mock.calls).toEqual([['21:40'], ['21:45']]);
    vi.useRealTimers();
  });
});

describe('spoken answers', () => {
  it('says whether they work and how to set them up', () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => undefined } });
    vi.stubGlobal('MediaRecorder', class {});
    expect(renderToStaticMarkup(<VoiceSection available />)).toContain('Ready');
    const off = renderToStaticMarkup(<VoiceSection available={false} />);
    expect(off).toContain('Not set up');
    expect(off).toContain(PREPARE_DICTATION);
    // The README leads to the page that names the same one.
    expect(readFileSync(new URL('../../../../docs/features.md', import.meta.url), 'utf8')).toContain(`\n${PREPARE_DICTATION}\n`);
  });

  it('says what is missing at a plain address, where a browser gives a page no microphone', () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', { isSecureContext: false });
    const here = renderToStaticMarkup(<VoiceSection available />);
    expect(here).toContain('Not here');
    expect(here).toContain('starts with https');
  });
});
