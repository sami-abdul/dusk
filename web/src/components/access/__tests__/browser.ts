import { vi } from 'vitest';

/** The tests run without a browser. This is as much of one as signing in and forgetting need. */

export class FakeStorage implements Storage {
  [name: string]: unknown;
  readonly #kept = new Map<string, string>();
  constructor(kept: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(kept)) this.setItem(key, value);
  }
  get length() { return this.#kept.size; }
  key(index: number) { return [...this.#kept.keys()][index] ?? null; }
  getItem(key: string) { return this.#kept.get(key) ?? null; }
  setItem(key: string, value: string) { this.#kept.set(key, String(value)); }
  removeItem(key: string) { this.#kept.delete(key); }
  clear() { this.#kept.clear(); }
  /** What is in it, by name. */
  all() { return Object.fromEntries(this.#kept); }
}

export const AGENTS = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  macEdge: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
  macFirefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:143.0) Gecko/20100101 Firefox/143.0',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
} as const;

/** The device the page is open on. `home` opens it from the Home Screen. */
export function onDevice(agent: keyof typeof AGENTS, { touchPoints = 0, home = false, ...more }: { touchPoints?: number; home?: boolean } & Record<string, unknown> = {}) {
  const navigator = { userAgent: AGENTS[agent], maxTouchPoints: touchPoints, standalone: home, ...more };
  vi.stubGlobal('navigator', navigator);
  return navigator;
}

/** What a person reads in it. */
export const words = (html: string) =>
  html.replace(/<style[^>]*>.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').replace(/ ([.,:])/g, '$1').trim();
