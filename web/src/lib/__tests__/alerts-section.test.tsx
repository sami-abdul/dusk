import { readFileSync } from 'node:fs';
import { act, Children, isValidElement, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { BRAND, mergeAlertSettings, type AlertRefusal, type AlertSettings } from '@dusk/shared';
import { comeBack } from '@/components/onboarding/__tests__/harness';
import { AlertsSection, TimeField } from '@/components/settings/AlertsSection';
import { PREPARE_DICTATION, VoiceSection } from '@/components/settings/VoiceSection';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { alertsTurnedOff, madeWithKey } from '@/lib/browser-push';
import { FluidProvider } from '@/lib/fluid-provider';
import { unreachable } from '@/lib/reach';
import type { DashboardSnapshot } from '@/lib/types';

const KEY = 'BPk-7_x9';
const keyBytes = (key: string) => Uint8Array.from(Buffer.from(key, 'base64url')).buffer;
const HERE = 'https://web.push.apple.com/this-browser';
const EARLIER = 'https://web.push.apple.com/this-browser-before';
const REFUSED: AlertRefusal = { service: 'Apple', answer: '403 BadJwtToken', at: '2026-01-01T00:00:00Z' };

/** What the server holds. Requests change it, as they do there. */
let settings: AlertSettings;
let signedUp: Set<string>;
let refusal: AlertRefusal | null;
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
  vi.stubGlobal('navigator', {
    userAgent: 'Test', platform: 'Test', maxTouchPoints: 0,
    serviceWorker: { getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration) },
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
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// As in contexts.test.tsx: React owns state and effects on a root with no host children, and the
// returned elements are kept to press and to render.
async function mount(render = (snap: DashboardSnapshot, onSnapshot: (next: DashboardSnapshot) => void): ReactNode =>
  AlertsSection({ pushStatus: snap.pushStatus, alerts: renewed, onSnapshot })) {
  function App() {
    const [snap, setSnapshot] = useState(snapshot);
    receive = setSnapshot;
    view = render(snap, setSnapshot);
    return null;
  }
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root!.render(<App />));
}

type Props = Record<string, unknown> & { children?: ReactNode };
/** The props of the first element that holds this one, looking inside the section's own rows. */
function control(key: string, value: unknown, node: ReactNode = view): Props | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    if (child.props[key] === value) return child.props;
    const own = typeof child.type === 'function' && ['Row', 'QuietHours'].includes(child.type.name);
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
const sent = (url: string) => calls.filter(([, to]) => to === url).map(([, , body]) => body);

describe('alerts in this browser', () => {
  it('turns on, sends a test and turns off again, and tells the server each time', async () => {
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser.');
    expect(isOn('browser-alerts')).toBe(false);
    expect(text()).not.toContain('Send a test');

    await flip('browser-alerts', true);
    expect(sent('/api/push/subscribe')).toEqual([{ endpoint: HERE, keys: { p256dh: 'p', auth: 'a' } }]);
    expect(isOn('browser-alerts')).toBe(true);
    expect(text()).toContain('On. An alert appears when a card needs you');

    await press('Send a test');
    expect(sent('/api/push/test')).toEqual([{ endpoint: HERE }]);
    expect(text()).toContain('Test sent.');

    const { unsubscribe } = browser.sub!;
    await flip('browser-alerts', false);
    expect(sent('/api/push/unsubscribe')).toEqual([{ endpoint: HERE }]);
    expect(unsubscribe).toHaveBeenCalled();
    expect(isOn('browser-alerts')).toBe(false);
    expect(text()).not.toContain('Test sent.');
  });

  it('counts the other browsers that get alerts', async () => {
    signedUp.add('https://fcm.googleapis.com/another');
    await mount();
    expect(text()).toContain('Off. Nothing appears in this browser. One other browser gets alerts.');
    await flip('browser-alerts', true);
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
    expect(text()).toContain('Could not check whether alerts are on');
    expect(text()).not.toContain('other browser');
    browser.permission = 'denied';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('Your browser blocks notifications from');
    expect(text()).not.toContain('other browser');
  });

  it('shows the switch where it was put, also when a live update makes it ask the server again', async () => {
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
    await flip('browser-alerts', true);
    await act(async () => askedAgain);
    expect([isOn('browser-alerts'), control('dataAttr', 'browser-alerts')!.busy]).toEqual([true, false]);
    expect(text()).toContain('On. An alert appears when a card needs you');
  });

  it.each([
    ['made with another key', 'BPk-older', () => signedUp.add(EARLIER)],
    ['the server no longer has', KEY, () => {}],
  ])('says that alerts stopped for a sign-up %s, and replaces it', async (_why, key, happen) => {
    const earlier = signUpOf(key, EARLIER);
    browser = { ...browser, sub: earlier, permission: 'granted' };
    happen();
    await mount();
    expect(isOn('browser-alerts')).toBe(false);
    expect(text()).toContain('Alerts stopped coming to this browser. Turn them on again.');
    // The one the server still counts is this browser itself.
    expect(text()).not.toContain('other browser');
    await flip('browser-alerts', true);
    expect(earlier.unsubscribe).toHaveBeenCalled();
    expect(renewed.settled).toHaveBeenCalled();
    expect(isOn('browser-alerts')).toBe(true);
    expect(text()).not.toMatch(/Alerts stopped|other browser/);
    expect([...signedUp]).toEqual([HERE]);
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
    expect(isOn('browser-alerts')).toBe(true);
  });

  it('stays on when the server does not hear that it is turned off', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    await mount();
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await flip('browser-alerts', false);
    expect(browser.sub!.unsubscribe).not.toHaveBeenCalled();
    expect([isOn('browser-alerts'), alertsTurnedOff()]).toEqual([true, false]);
    expect(text()).toContain(`Could not turn alerts off. ${unreachable()}`);

    // Heard, though the answer was lost.
    const real = answer.getMockImplementation()!;
    answer.mockImplementationOnce(async (url, body) => { await real(url, body); throw new TypeError('Failed to fetch'); });
    await flip('browser-alerts', false);
    expect([isOn('browser-alerts'), alertsTurnedOff()]).toEqual([false, true]);
    expect(text()).not.toContain('Could not turn alerts off.');
  });

  it('is off, and says so, when the browser does not drop its sign-up', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    browser.sub!.unsubscribe.mockRejectedValueOnce(new Error('AbortError'));
    signedUp.add(HERE);
    await mount();
    await flip('browser-alerts', false);
    expect(browser.sub).not.toBeNull();
    expect(isOn('browser-alerts')).toBe(false);
    expect(text()).toContain('Off. Nothing appears in this browser.');
    expect(text()).not.toMatch(/Alerts stopped|Could not/);
    await flip('browser-alerts', true);
    expect([isOn('browser-alerts'), alertsTurnedOff()]).toEqual([true, false]);
  });

  it.each<[string, () => void, string]>([
    ['the browser blocks it', () => { browser.permission = 'denied'; }, 'Your browser blocks notifications from'],
    ['the address is not secure', () => { Object.assign(window, { isSecureContext: false }); }, 'at an address that starts with https'],
    ['an iPhone opened it in Safari', () => {
      Object.assign(navigator, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)' });
      delete (window as { PushManager?: unknown }).PushManager;
    }, 'Home Screen first'],
    ['the browser has no alerts', () => { delete (window as { PushManager?: unknown }).PushManager; }, 'This browser cannot show alerts.'],
  ])('says what to do when %s', async (_case, happen, words) => {
    happen();
    await mount();
    expect(text()).toContain(words);
    expect(control('dataAttr', 'browser-alerts')).toMatchObject({ checked: false, disabled: true });
  });

  it('says so when the person refuses, and when the server cannot be asked', async () => {
    browser.answer = 'denied';
    await mount();
    await flip('browser-alerts', true);
    expect(text()).toContain('Your browser blocks notifications from');
    expect(subscribe).not.toHaveBeenCalled();

    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(text()).toContain('Could not check whether alerts are on in this browser.');
    signedUp.add(HERE);
    await press('Check again');
    expect(isOn('browser-alerts')).toBe(true);
  });

  it('asks again by itself when the server is back', async () => {
    browser = { ...browser, sub: signUpOf(KEY), permission: 'granted' };
    signedUp.add(HERE);
    answer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await mount();
    expect(text()).toContain('Could not check whether alerts are on in this browser.');
    await comeBack();
    expect(isOn('browser-alerts')).toBe(true);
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
    expect(text()).toContain('Test sent.');
    expect(text()).not.toContain('get through');
    // The next real alert is refused again.
    refusal = { ...REFUSED, at: '2026-01-01T01:00:00Z' };
    await act(async () => receive(snapshot()));
    expect(text()).toContain('The last alert did not get through.');
    expect(text()).not.toContain('Test sent.');
  });
});

describe('what alerts the person, and when', () => {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

  it('shows the saved times and changes one thing at a time', async () => {
    await mount();
    expect(control('dataAttr', 'start')).toMatchObject({ value: '22:30' });
    expect(control('dataAttr', 'end')).toMatchObject({ value: '07:15' });
    expect(text()).toContain('Only urgent cards alert you then.');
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
