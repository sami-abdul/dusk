import { act } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, type PhoneAddressProblem, type PhoneCodeFate, type PhoneCodeResponse } from '@dusk/shared';
import { byType, call, comeBack, findAll, mount, settle, stubWindow, unmountAll, type Mounted } from '@/components/onboarding/__tests__/harness';
import { notifyLiveSnapshot } from '@/lib/live-events';
import type { DashboardSnapshot } from '@/lib/types';
import { HomeScreenSteps, OnThisPhone } from '../HomeScreenSteps';
import { PhoneCode } from '../PhoneCode';
import { QrCode } from '../QrCode';
import { onDevice, words } from './browser';

const QR = ['1110111', '1010001', '0000000', '1111110'];
const ready = (more: Partial<NonNullable<PhoneCodeResponse['code']>> = {}): PhoneCodeResponse => ({
  code: { id: 'code-1', address: 'https://studio.example.ts.net', typed: 'ABCD-EFGH', secondsLeft: 581, qr: QR, ...more }, missing: null,
});
const missing = (problem: PhoneAddressProblem, command: string | null = null, more: object = {}): PhoneCodeResponse =>
  ({ code: null, missing: { problem, command, ...more } });

let answers: { code: PhoneCodeResponse | 'nothing'; fate: PhoneCodeFate; setUp: PhoneCodeResponse | Promise<PhoneCodeResponse> };
const http = vi.fn<typeof fetch>(async (url) => {
  const answer = url === '/api/access/code' ? answers.code : url === '/api/access/address' ? await answers.setUp : answers.fate;
  if (answer === 'nothing') throw new TypeError('Failed to fetch');
  return Response.json(answer);
});
const asked = (url: string) => http.mock.calls.filter(([to]) => to === url).length;
let win: ReturnType<typeof stubWindow>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  win = stubWindow({ location: { protocol: 'https:', href: 'https://studio.example.ts.net/' } });
  onDevice('mac');
  answers = { code: ready(), fate: { works: true, usedBy: null }, setUp: ready() };
});
afterEach(async () => {
  await unmountAll();
  http.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async () => {
  const screen = await mount(() => PhoneCode());
  await settle();
  return screen;
};
const reads = (screen: Mounted) => words(screen.markup());
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (screen: Mounted, label: string) => {
  const [, button] = [...screen.markup().matchAll(/<button[^>]*>(.*?)<\/button>/gs)].find(([, inner]) => words(inner) === label) ?? [];
  if (!button) throw new Error(`No button ${label}`);
  // The one button of these states is the last thing in them.
  const again = (byType(screen.view(), 'div').children as unknown[]).flat().reverse().find((one) => (one as { props?: { onClick?: unknown } } | null)?.props?.onClick);
  await call((again as { props: { onClick: () => void } }).props.onClick);
  await settle();
};
/** The state of Dusk as it goes to every open page after somebody signed in or out. */
const signedIn = async (id = 'audit-1') => {
  await act(async () => notifyLiveSnapshot({
    recentAudit: [{ id: `${id}-card`, targetType: 'card' }, { id, targetType: 'sign_in' }],
  } as unknown as DashboardSnapshot));
  await settle();
};
const comesBack = async () => {
  await act(async () => { for (const back of win.listeners.get('focus') ?? []) back({}); });
  await settle();
};

describe('The code for a phone', () => {
  it('shows a code to scan, the address and the letters to type', async () => {
    const screen = await open();
    const text = reads(screen);
    expect(text).toContain("Point your phone's camera at this code");
    expect(text).toContain('https://studio.example.ts.net');
    expect(text).toContain('ABCD-EFGH');
    expect(text).toContain('Works once, for 9:41');
    expect(text).toContain('The phone needs the Tailscale app');
    expect(text).not.toContain('Alerts reach');
    expect(asked('/api/access/code')).toBe(1);
  });

  it('draws the squares it was given, dark on white in both themes, with the edge a camera needs', () => {
    const svg = renderToStaticMarkup(<QrCode rows={QR} label="A code" />);
    const [, width] = /viewBox="0 0 (\d+) \1"/.exec(svg)!;
    expect(Number(width)).toBe(QR.length + 8);
    const squares = QR.map((row) => [...row].fill('0'));
    for (const [, x, y, run] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
      for (let i = 0; i < Number(run); i += 1) squares[Number(y) - 4][Number(x) - 4 + i] = '1';
    }
    expect(squares.map((row) => row.join(''))).toEqual(QR);
    expect(svg).toContain('fill="#FFFFFF"');
    expect(svg).toContain('fill="#12182A"');
  });

  it('says what a phone needs at another address', async () => {
    answers.code = ready({ address: 'http://192.168.1.20:8470' });
    const text = reads(await open());
    expect(text).toContain('Alerts reach a phone only over an address that starts with https.');
    expect(text).not.toContain('Tailscale');
  });

  it('says who signed in with it, once the live state tells of a sign-in', async () => {
    const screen = await open();
    await signedIn();
    // Another phone may have signed in with a code of its own.
    expect(reads(screen)).toContain('ABCD-EFGH');
    answers.fate = { works: false, usedBy: { device: 'iphone', browser: 'safari' } };
    await signedIn('audit-2');
    expect(reads(screen)).toContain('iPhone, Safari is signed in.');
    expect(reads(screen)).not.toContain('ABCD-EFGH');
    expect(asked('/api/access/code/code-1')).toBe(2);
    answers.code = ready({ id: 'code-2', typed: 'JKLM-NPQR' });
    await press(screen, 'Add another');
    expect(reads(screen)).toContain('JKLM-NPQR');
  });

  it('asks nothing while the rest of the inbox changes', async () => {
    await open();
    await signedIn();
    const before = http.mock.calls.length;
    await signedIn();
    await signedIn();
    expect(http.mock.calls.length).toBe(before);
  });

  it('is over at its time, and when a newer one was made', async () => {
    const screen = await open();
    await wait(580_000);
    expect(reads(screen)).toContain('ABCD-EFGH');
    await wait(1_500);
    expect(reads(screen)).toContain('This code does not work any more.');
    await press(screen, 'New code');
    expect(reads(screen)).toContain('ABCD-EFGH');
    answers.fate = { works: false, usedBy: null };
    await comesBack();
    expect(reads(screen)).toContain('This code does not work any more.');
  });

  it.each([
    ['tailscale', null, 'Install it here and on the phone'],
    ['connection', null, 'it does not answer or is signed out'],
    ['forward', 'tailscale serve --bg 8470', 'That runs this command on the computer that runs'],
    ['private', 'tailscale serve --bg 8470', 'to the whole internet'],
  ] as const)('says what is missing and offers no code: %s', async (problem, command, sentence) => {
    answers.code = missing(problem, command);
    const screen = await open();
    const text = reads(screen);
    expect(text).toContain(sentence);
    if (command) expect(text).toContain(command);
    expect(screen.markup()).not.toContain('<svg viewBox="0 0 12');
    expect(text).toContain('“Access from another machine”');
    // Whoever set it up meanwhile finds the code as they come back.
    answers.code = ready();
    await comesBack();
    expect(reads(screen)).toContain('ABCD-EFGH');
  });

  describe('when Tailscale is one command away from leading a phone here', () => {
    const command = 'tailscale serve --bg 8470';
    const page = 'https://login.tailscale.com/f/serve?node=n1CNTRL';
    const denied = missing('forward', `sudo ${command}`, { refused: 'Access denied: serve config denied' });
    const setUp = async (screen: Mounted) => {
      // The button is two components further in, and neither of them has a state.
      const inside = (view: unknown) => {
        const [part] = findAll(view, (el) => el.props.setUp !== undefined);
        return (part.type as (props: object) => React.ReactNode)(part.props);
      };
      const [button] = findAll(inside(inside(screen.view())), (el) => el.props.children === 'Set up the address');
      return button.props as { onClick: () => void; loading: boolean };
    };
    beforeEach(() => { answers.code = missing('forward', command); });

    it('runs it on a press and shows the code', async () => {
      let done = (_: PhoneCodeResponse) => {};
      answers.setUp = new Promise((resolve) => { done = resolve; });
      const screen = await open();
      await call((await setUp(screen)).onClick);
      expect((await setUp(screen)).loading).toBe(true);
      // Somebody who looks at another window meanwhile still gets the answer to the press.
      await comesBack();
      expect(asked('/api/access/code')).toBe(1);
      await act(async () => done(ready()));
      await settle();
      expect(reads(screen)).toContain('ABCD-EFGH');
      expect(asked('/api/access/address')).toBe(1);
    });

    it('leads to the page where https has to be allowed, and shows the code by itself after that', async () => {
      answers.setUp = answers.code = missing('forward', command, { allowAt: page });
      const screen = await open();
      expect(reads(screen)).toContain('Tailscale wants you to allow https first.');
      expect(screen.markup()).toContain(`href="${page}"`);
      expect(reads(screen)).not.toContain('Set up the address');
      await wait(3_000);
      expect(asked('/api/access/code')).toBe(2);
      Object.assign(document, { hidden: true });
      await wait(9_000);
      expect(asked('/api/access/code')).toBe(2);
      Object.assign(document, { hidden: false });
      answers.code = ready();
      await wait(3_000);
      expect(reads(screen)).toContain('ABCD-EFGH');
      await wait(9_000);
      expect(asked('/api/access/code')).toBe(3);
    });

    it('goes on looking after Tailscale did not answer once', async () => {
      answers.code = missing('forward', command, { allowAt: page });
      const screen = await open();
      answers.code = missing('connection');
      await wait(3_000);
      expect(reads(screen)).toContain('it does not answer or is signed out');
      answers.code = missing('forward', command, { allowAt: page });
      await wait(3_000);
      expect(screen.markup()).toContain(`href="${page}"`);
      answers.code = ready();
      await wait(3_000);
      expect(reads(screen)).toContain('ABCD-EFGH');
    });

    it('keeps that page and offers the press again when the command does not wait', async () => {
      answers.setUp = missing('forward', command, { allowAt: page });
      const screen = await open();
      await call((await setUp(screen)).onClick);
      await settle();
      await wait(6_000);
      expect(screen.markup()).toContain(`href="${page}"`);
      expect(reads(screen)).toContain('then set up the address here.');
      answers.setUp = ready();
      await call((await setUp(screen)).onClick);
      await settle();
      expect(reads(screen)).toContain('ABCD-EFGH');
    });

    it('says why Tailscale refused, what an administrator can run, and offers the press again', async () => {
      answers.setUp = denied;
      const screen = await open();
      await call((await setUp(screen)).onClick);
      await settle();
      expect(reads(screen)).toContain('Tailscale did not set the address up. It says: Access denied: serve config denied');
      expect(reads(screen)).toContain(`sudo ${command}`);
      answers.code = denied;
      await press(screen, 'Check again');
      expect(reads(screen)).toContain(`sudo ${command}`);
      answers.setUp = ready();
      await call((await setUp(screen)).onClick);
      await settle();
      expect(reads(screen)).toContain('ABCD-EFGH');
    });

    it('says why Tailscale refused after somebody allowed https, in place of the page for that', async () => {
      answers.code = missing('forward', command, { allowAt: page });
      const screen = await open();
      answers.code = denied;
      await wait(3_000);
      expect(reads(screen)).toContain('It says: Access denied: serve config denied');
      expect(reads(screen)).toContain(`sudo ${command}`);
      expect(reads(screen)).not.toContain('allow https first');
      expect(screen.markup()).not.toContain(page);
    });

    it('keeps the command for an administrator until something changed', async () => {
      answers.setUp = answers.code = denied;
      const screen = await open();
      // They look at a terminal and come back.
      await comesBack();
      expect(asked('/api/access/code')).toBe(2);
      expect(reads(screen)).toContain(`sudo ${command}`);
      // An answer that got lost says nothing new.
      answers.code = 'nothing';
      await comesBack();
      expect(reads(screen)).toContain(`sudo ${command}`);
      // Something else uses that port now, so the old command would take its place.
      answers.code = missing('forward', 'sudo tailscale serve --bg --https=8443 8470', { refused: 'Access denied: serve config denied' });
      await comesBack();
      expect(reads(screen)).toContain('--https=8443');
      expect(reads(screen)).not.toContain(command);
      answers.code = ready();
      await comesBack();
      expect(reads(screen)).toContain('ABCD-EFGH');
    });
  });

  it('sends people to a heading that the README has', () => {
    expect(readFileSync(new URL('../../../../../README.md', import.meta.url), 'utf8')).toMatch(/^#+ Access from another machine$/m);
  });

  it('says so when Dusk does not answer, and tries again', async () => {
    answers.code = 'nothing';
    const screen = await open();
    expect(reads(screen)).toContain(`${BRAND.name} does not answer. Try again in a moment.`);
    answers.code = ready();
    await press(screen, 'Check again');
    expect(reads(screen)).toContain('ABCD-EFGH');
  });

  it('asks again by itself once Dusk is back, also about a code that a restart ended', async () => {
    answers.code = 'nothing';
    const screen = await open();
    answers.code = ready();
    await comeBack();
    expect(reads(screen)).toContain('ABCD-EFGH');
    answers.fate = { works: false, usedBy: null };
    await comeBack();
    expect(reads(screen)).toContain('This code does not work any more.');
  });
});

describe('Dusk on the Home Screen', () => {
  it('names the steps on an iPhone, and alerts', () => {
    onDevice('iphone');
    const text = words(renderToStaticMarkup(<HomeScreenSteps />));
    expect(text).toContain("Press Share in the browser's bar.");
    expect(text).toContain('Press Add to Home Screen, then Add.');
    expect(text).toContain(`Open ${BRAND.name} from there and turn on alerts in Settings.`);
  });

  it('names them on Android, and promises no alerts without https', () => {
    onDevice('android');
    win.location = { protocol: 'http:', href: 'http://192.168.1.20:8470/' } as unknown as typeof win.location;
    const text = words(renderToStaticMarkup(<HomeScreenSteps />));
    expect(text).toContain("Open the browser's menu and press Add to Home screen or Install app.");
    expect(text).toContain(`Open ${BRAND.name} from there.`);
    expect(text).not.toMatch(/alerts|Share/);
  });

  it('has nothing more to say in the app that opened from there', () => {
    onDevice('iphone', { home: true });
    const text = words(renderToStaticMarkup(<OnThisPhone />));
    expect(text).toContain(`You opened ${BRAND.name} from the Home Screen of this iPhone.`);
    expect(text).not.toContain('Press Share');
  });

  /** The part under the steps, which has a state of its own. */
  const codePart = async () => {
    const steps = (HomeScreenSteps() as unknown as { props: { children: unknown[] } }).props.children;
    const part = steps[1] as { type: () => React.ReactNode } | false;
    if (!part) return null;
    const screen = await mount(() => part.type());
    await settle();
    return screen;
  };

  it('has a code for an iPhone, whose Home Screen may not know the sign-in', async () => {
    onDevice('iphone');
    const screen = (await codePart())!;
    expect(reads(screen)).toContain('If it asks for a code there, type this one: ABCD-EFGH');
    answers.fate = { works: false, usedBy: { device: 'iphone', browser: 'home' } };
    await signedIn();
    expect(reads(screen)).toBe(`${BRAND.name} on your Home Screen is signed in.`);
  });

  it('has none on Android, where both are the same browser', async () => {
    onDevice('android');
    expect(await codePart()).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });

  it('says nothing where no code can be made', async () => {
    onDevice('iphone');
    answers.code = 'nothing';
    expect(reads((await codePart())!)).toBe('');
  });
});
