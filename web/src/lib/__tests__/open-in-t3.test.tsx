import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { SecretRequestBanner } from '@/components/inbox/SecretRequestBanner';
import { FluidProvider } from '@/lib/fluid-provider';
import { IN_THE_BROWSER, openThread, T3State, useOpenInT3 } from '@/lib/open-in-t3';
import { pages, t3State } from './t3-state';

const HERE = 't3-thread://v2/laptop/one';
const STUDIO = 't3-thread://v2/studio/two';
const HERE_ON_T3 = 'http://127.0.0.1:3773/threads/laptop/one';
const tab = (href: string) => ({ href, target: '_blank', rel: 'noopener noreferrer' });
const inATab = (href: string) => ({ link: tab(href), inBrowser: null, place: null });
const inTheApp = (href: string) => ({ link: { href }, inBrowser: null, place: null });
const nowhere = (place: string | null) => ({ link: null, inBrowser: null, place });
/** The address that another device used to open the page. */
const TAILSCALE = 'laptop.example.ts.net';

describe('Opening a thread in T3 on the computer that runs the server', () => {
  it('opens it in the app when the app is installed, and leaves the page where it is', () => {
    const t3 = t3State({ app: true });
    expect(openThread(HERE, t3, '127.0.0.1')).toEqual(inTheApp('t3code://threads/laptop/one'));
    expect(openThread(STUDIO, t3, 'localhost')).toEqual(inTheApp('t3code://threads/studio/two'));
  });

  it('offers the page of a machine beside the app when T3 here does not link to it, because the app may not know it', () => {
    const t3 = t3State({ app: true });
    const studio = t3.openIn!.machines.studio!;
    studio.linked = false;
    expect(openThread(STUDIO, t3, '127.0.0.1')).toEqual({ ...inTheApp('t3code://threads/studio/two'), inBrowser: tab('https://studio.example.ts.net/threads/studio/two') });
    studio.pages = [];
    expect(openThread(STUDIO, t3, '127.0.0.1')).toEqual(inTheApp('t3code://threads/studio/two'));
  });

  it('opens it on T3\'s own page without the app, in a tab of its own', () => {
    for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) expect(openThread(HERE, t3State(), hostname), hostname).toEqual(inATab(HERE_ON_T3));
  });

  it('opens the thread of a linked machine on the page of the T3 here, where the person is signed in', () => {
    expect(openThread(STUDIO, t3State(), '127.0.0.1')).toEqual(inATab('http://127.0.0.1:3773/linked/laptop/studio/two'));
  });

  it('opens the thread of a machine that is only connected here on that machine\'s page', () => {
    const t3 = t3State({ machines: { laptop: pages(['local', 'http://127.0.0.1:3773']), studio: pages(['tailscale', 'https://studio.example.ts.net']) } });
    expect(openThread(STUDIO, t3, '127.0.0.1')).toEqual(inATab('https://studio.example.ts.net/threads/studio/two'));
  });

  it('says where a thread is that nothing here would open', () => {
    const t3 = t3State({ machines: { laptop: pages(), studio: { ...pages(), linked: true } } });
    expect(openThread(HERE, t3, '127.0.0.1')).toEqual(nowhere('T3 on this computer'));
    expect(openThread(STUDIO, t3, '127.0.0.1')).toEqual(nowhere('T3 on Studio'));
    expect(openThread('t3-thread://v2/gone/three', t3, '127.0.0.1')).toEqual(nowhere('T3 on another computer'));
  });
});

describe('Opening a thread in T3 from another computer', () => {
  it('uses an address of T3 on the network over which the page was opened', () => {
    const t3 = t3State({ app: true });
    for (const hostname of [TAILSCALE, '100.101.102.103']) expect(openThread(HERE, t3, hostname), hostname).toEqual(inATab('https://laptop.example.ts.net/threads/laptop/one'));
    for (const hostname of ['192.168.1.20', '10.0.0.4', '172.20.0.4', 'laptop.local']) expect(openThread(HERE, t3, hostname), hostname).toEqual(inATab('http://192.168.1.20:3773/threads/laptop/one'));
    expect(openThread(STUDIO, t3, TAILSCALE)).toEqual(inATab('https://laptop.example.ts.net/linked/laptop/studio/two'));
  });

  it('takes a name without a dot for one of the local network, but not where Tailscale is in use, which gives such names too', () => {
    const t3 = t3State({ machines: { laptop: pages(['local', 'http://127.0.0.1:3773'], ['lan', 'http://192.168.1.20:3773']) } });
    expect(openThread(HERE, t3, 'laptop')).toEqual(inATab('http://192.168.1.20:3773/threads/laptop/one'));
    expect(openThread(HERE, t3State(), 'laptop')).toEqual(inATab('https://app.t3.codes/threads/laptop/one'));
  });

  it('takes the address the page was opened at when the computer has several of one kind', () => {
    const t3 = t3State({ machines: { laptop: pages(['lan', 'http://10.0.0.5:3773'], ['lan', 'http://192.168.1.20:3773']) } });
    for (const hostname of ['10.0.0.5', '192.168.1.20']) expect(openThread(HERE, t3, hostname), hostname).toEqual(inATab(`http://${hostname}:3773/threads/laptop/one`));
  });

  it('opens the thread of a linked machine at that machine when only it can be reached', () => {
    const t3 = t3State({ machines: { laptop: pages(['local', 'http://127.0.0.1:3773']), studio: { ...pages(['tailscale', 'https://studio.example.ts.net']), linked: true } } });
    expect(openThread(STUDIO, t3, TAILSCALE)).toEqual(inATab('https://studio.example.ts.net/threads/studio/two'));
  });

  it('leads to T3 on the web without such an address, and never to 127.0.0.1', () => {
    const t3 = t3State({ machines: { laptop: pages(['local', 'http://127.0.0.1:3773']) } });
    for (const hostname of [TAILSCALE, '192.168.1.20', '172.32.0.4', '100.128.0.4', '203.0.113.7', 'dusk.example.com', '[fd7a:115c:a1e0::4]']) {
      expect(openThread(HERE, t3, hostname), hostname).toEqual(inATab('https://app.t3.codes/threads/laptop/one'));
      expect(openThread(STUDIO, t3, hostname), hostname).toEqual(inATab('https://app.t3.codes/threads/studio/two'));
    }
  });
});

describe('Opening a thread in T3 on a phone', () => {
  const PHONES = ['iphone', 'ipad', 'android'] as const;

  it('leads to T3\'s app through T3 on the web, the only address the app takes', () => {
    const t3 = t3State({ app: true, machines: { laptop: pages(['local', 'http://127.0.0.1:3773']) } });
    for (const device of PHONES) expect(openThread(HERE, t3, TAILSCALE, device), device).toEqual(inATab('https://app.t3.codes/threads/laptop/one'));
  });

  it('offers T3\'s own page beside it, for a person who has T3 in the browser there', () => {
    for (const device of PHONES) {
      expect(openThread(HERE, t3State(), TAILSCALE, device), device)
        .toEqual({ ...inATab('https://app.t3.codes/threads/laptop/one'), inBrowser: tab('https://laptop.example.ts.net/threads/laptop/one') });
      expect(openThread(STUDIO, t3State(), '192.168.1.20', device), device)
        .toEqual({ ...inATab('https://app.t3.codes/threads/studio/two'), inBrowser: tab('http://192.168.1.20:3773/linked/laptop/studio/two') });
    }
  });

  it('has the one way that the person chose for a machine', () => {
    const t3 = t3State();
    t3.openIn!.machines.studio!.linkOut = 'web';
    expect(openThread(STUDIO, t3, TAILSCALE, 'iphone')).toEqual(inATab('https://app.t3.codes/threads/studio/two'));
  });

  it('has none while nobody knows who T3 here is', () => {
    const t3 = t3State({ here: 'local', machines: { local: pages(['tailscale', 'https://laptop.example.ts.net']) } });
    expect(openThread('t3-thread://v2/local/one', t3, TAILSCALE, 'android')).toEqual(nowhere(`T3 on the computer that runs ${BRAND.name}`));
  });
});

describe('The link to a thread', () => {
  it('follows the person who chose T3 on the web for a machine, on every device', () => {
    const t3 = t3State({ app: true });
    t3.openIn!.machines.studio!.linkOut = 'web';
    for (const hostname of ['127.0.0.1', TAILSCALE]) {
      expect(openThread(STUDIO, t3, hostname), hostname).toEqual(inATab('https://app.t3.codes/threads/studio/two'));
      expect(openThread(HERE, t3, hostname).link!.href, hostname).not.toContain('app.t3.codes');
    }
  });

  it('takes a card from before T3 here had said who it is for one of this computer', () => {
    expect(openThread('t3-thread://v2/local/one', t3State(), '127.0.0.1')).toEqual(inATab(HERE_ON_T3));
  });

  it('leads nowhere while nobody knows who T3 here is', () => {
    const t3 = t3State({ app: true, here: 'local', machines: { local: pages() } });
    expect(openThread('t3-thread://v2/local/one', t3, '127.0.0.1')).toEqual(nowhere('T3 on this computer'));
    expect(openThread('t3-thread://v2/local/one', t3, TAILSCALE)).toEqual(nowhere(`T3 on the computer that runs ${BRAND.name}`));
  });

  it('writes the IDs as T3 does', () => {
    expect(openThread('t3-thread://v2/laptop/mcp:a.b/c (1)', t3State(), '127.0.0.1').link!.href)
      .toBe('http://127.0.0.1:3773/threads/laptop/mcp%3Aa%2Eb%2Fc%20%281%29');
  });

  it('opens a link of something else as it is, and nothing that is no address', () => {
    expect(openThread(' https://github.com/northwind/shop/pull/7 ', t3State(), '127.0.0.1')).toEqual(inATab('https://github.com/northwind/shop/pull/7'));
    for (const link of [null, undefined, '', ' ', 'javascript:alert(1)', 'data:text/html,x', 'https://', 't3-thread://v2/laptop', '/etc/hosts']) {
      expect(openThread(link, t3State(), '127.0.0.1'), String(link)).toEqual(nowhere(null));
    }
  });

  it('is not there before the server has said how threads open', () => {
    const { openIn, ...before } = t3State();
    expect(openIn).toBeDefined();
    for (const t3 of [undefined, before]) expect(openThread(HERE, t3, '127.0.0.1')).toEqual(nowhere(null));
  });
});

describe('Every button that opens a thread', () => {
  const show = (node: ReactNode, t3 = t3State()) =>
    renderToStaticMarkup(<T3State.Provider value={t3}><FluidProvider>{node}</FluidProvider></T3State.Provider>);

  it('asks the same function', () => {
    const Thread = () => <a {...useOpenInT3()(HERE).link}>Open</a>;
    expect(show(<Thread />)).toContain(`<a href="${openThread(HERE, t3State()).link!.href}" target="_blank" rel="noopener noreferrer">Open</a>`);
    for (const t3Url of [undefined, null, '', 'about:blank']) {
      const banner = show(<SecretRequestBanner request={{ kind: 'approval_request', title: 'Wants to run a command', t3Url }} threadLink={HERE} />);
      expect(banner, String(t3Url)).toMatch(/<a[^>]*data-open-t3-approval[^>]*>/);
      expect(banner, String(t3Url)).toContain(`href="${openThread(HERE, t3State()).link!.href}"`);
    }
  });

  it('stands beside one for T3\'s own page wherever a card asks for something in T3 whose app may not know the machine', () => {
    vi.stubGlobal('window', { location: { hostname: '127.0.0.1' } });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const t3 = t3State({ app: true });
    t3.openIn!.machines.studio!.linked = false;
    const { link, inBrowser } = openThread(STUDIO, t3);
    const asked = { id: 'q', question: 'Which one?', options: [{ value: 'a', label: 'A' }] };
    for (const request of [
      { kind: 'approval_request' as const, title: 'Wants to run a command' }, { kind: 'secret_request' as const, title: 'Sign in to Northwind' },
      { kind: 'user_input_request' as const, title: 'Pick one', questions: [asked] },
      { kind: 'user_input_request' as const, title: 'Pick one', questions: [asked], requestId: 'r1', questionsHash: 'h1' },
    ]) {
      const banner = show(<SecretRequestBanner request={request} threadLink={STUDIO} />, t3);
      expect(banner, request.kind).toContain(`href="${link!.href}"`);
      expect(banner, request.kind).toMatch(new RegExp(`<a href="${inBrowser!.href}"[^>]*>(?:(?!</a>).)*${IN_THE_BROWSER}`));
    }
  });

  it('leaves no link in the page\'s own code that only this function may write', () => {
    const src = path.resolve(import.meta.dirname, '../..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.test\./.test(file) && !file.endsWith('open-in-t3.ts'));
    expect(files.length).toBeGreaterThan(200);
    const own = files.filter((file) => /t3-thread:|t3code:|\/\/app\.t3\.codes/.test(readFileSync(path.join(src, file), 'utf8')));
    expect(own).toEqual([]);
  });
});
