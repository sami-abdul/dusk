import crypto from 'node:crypto';
import type { PageAlertAnswer, PageAlertVerdict } from '@dusk/shared/types';
import type { LivePages } from '../live-pages.js';
import type { InboxCard } from '../types.js';

/** Cards that alert this close together go to the pages as one. */
const JOIN_MS = 50;
/** How long the open pages have to answer. One on a phone that sleeps still counts as open, and never does. */
const ANSWER_MS = 2_000;
/** Cards that come this close together ring once in a browser. */
const BURST_MS = 10_000;
/** So many rings are remembered, by browser and ask. */
const RINGS = 500;
/** How long a page in T3's window waits for a browser to say that it showed a notification. */
const SHOWS_WITHIN_MS = 4_000;
/** After this long nobody asks what a browser showed. */
const SHOWN_KEPT_MS = 15_000;

const NOTHING: PageAlertVerdict = { due: [], sound: null, notified: false };

/** What a page said, and the way to tell it what comes of it. */
interface Said extends PageAlertAnswer {
  /** The computer that the page is open on, or null where nobody can say. */
  computer: string | null;
  decide: (verdict: PageAlertVerdict) => void;
}

/** What an alert tells of. With a `day` it is not the ask that is new but its day, or its time, that has come. */
export type Asked = Pick<InboxCard, 'id' | 'kind' | 'askCreatedAt'> & { day?: string };
type OpenPages = Pick<LivePages, 'size' | 'openSince' | 'send'>;

/** What the server knows once the pages answered. */
export interface Heard {
  /** The browsers that the person works in, where a page shows the cards itself. */
  inUse: ReadonlySet<string>;
  /** At least one page answered. */
  answered: boolean;
  /** The browsers whose word a page in T3's window waits for. */
  unsureOf: ReadonlySet<string>;
}

/** The cards that a page in T3's window tells of itself, unless one of these browsers shows them first. */
interface Unsure {
  browsers: ReadonlySet<string>;
  cards: Set<Asked>;
  allShown: () => void;
  /** Settles once all of them were shown. */
  done: Promise<void>;
}

interface Round {
  /** The cards of each alert that joined. Each goes out as a notification of its own. */
  alerts: (readonly Asked[])[];
  mayRing: boolean;
  heard: Promise<Heard>;
}

const ringOf = (browser: string, { id, askCreatedAt }: Asked) => `${browser} ${id} ${askCreatedAt}`;

/**
 * Tells the open pages of the cards that alert, before the system's notification goes out, and decides for all of
 * them at once: which browser the person works in, so that it needs no notification, and which one window rings.
 */
export class PageAlerts {
  private pages: OpenPages | null = null;
  /** Rounds go one after the other, so no page ever holds more than one answer open. What comes meanwhile joins the next. */
  private next: Round | null = null;
  private last: Promise<unknown> = Promise.resolve();
  /** Who hears the answers of the round that is open. */
  private open: { id: string; hears: (said: Said) => void } | null = null;
  /** When each browser rang last, and for which asks it rang. */
  private readonly rangAt = new Map<string, number>();
  private readonly rang = new Set<string>();
  /** By the alert and the browser of the page. */
  private readonly unsure = new Map<string, Unsure>();
  /** What a browser says once it showed a notification, and which cards that was for. */
  private readonly words = new Map<string, { browser: string; cards: readonly Asked[] }>();

  /**
   * `waits` says whether a card still asks what it asked, `notifies` whether a notification of these cards goes to a browser,
   * and `signedUpOn` which browsers of a computer get notifications.
   */
  constructor(
    private readonly waits: (card: Asked) => boolean,
    private readonly notifies: (browser: string, cards: readonly Asked[]) => boolean,
    private readonly signedUpOn: (computer: string) => readonly string[]
  ) {}

  /** From when the server has pages to tell. */
  follow(pages: OpenPages): void {
    this.pages = pages;
  }

  /** Whether a page was open when this was asked, and still is. To one that came later it is no news. */
  hears({ askCreatedAt }: Asked): boolean {
    return this.pages?.openSince(Date.parse(askCreatedAt)) ?? false;
  }

  /** Whether a browser may ring now for these cards. A yes counts as a ring. */
  takesTurn(browser: string, cards: readonly Asked[]): boolean {
    const now = performance.now();
    if (now - (this.rangAt.get(browser) ?? -BURST_MS) < BURST_MS) return false;
    const rings = cards.map((card) => ringOf(browser, card));
    if (rings.every((ring) => this.rang.has(ring))) return false;
    this.rangAt.set(browser, now);
    for (const ring of rings) this.rang.add(ring);
    for (const oldest of [...this.rang].slice(0, -RINGS)) this.rang.delete(oldest);
    return true;
  }

  /** Nothing rang there after all. */
  givesTurnBack(browser: string, cards: readonly Asked[]): void {
    this.rangAt.delete(browser);
    for (const card of cards) this.rang.delete(ringOf(browser, card));
  }

  /** Tells every open page of these cards. Once all have answered or the time is up, each of them hears what it does. */
  tell(cards: readonly Asked[], mayRing: boolean): Promise<Heard> {
    if (!this.pages?.size) return Promise.resolve({ inUse: new Set(), answered: false, unsureOf: new Set() });
    if (!this.next) {
      const round: Round = { alerts: [], mayRing, heard: this.last.then(() => this.run(round)) };
      this.next = round;
      this.last = round.heard.catch(() => {});
    }
    this.next.alerts.push(cards);
    return this.next.heard;
  }

  /** A page's answer. A round that is over asks nothing of it. */
  answer(answer: PageAlertAnswer, computer: string | null = null): Promise<PageAlertVerdict> {
    if (this.open?.id !== answer.id) return Promise.resolve(NOTHING);
    return new Promise((decide) => this.open!.hears({ ...answer, computer, decide }));
  }

  /** The word that this browser gives once it showed a notification of these cards. Nobody can guess it, and it says nothing else. */
  wordFor(browser: string, cards: readonly Asked[]): string {
    const word = crypto.randomUUID();
    this.words.set(word, { browser, cards });
    setTimeout(() => this.words.delete(word), SHOWN_KEPT_MS).unref();
    return word;
  }

  /** A browser showed a notification. A word that nobody knows, or that comes too late, changes nothing. */
  shown(word: string): void {
    const said = this.words.get(word);
    if (!said) return;
    this.words.delete(word);
    for (const { browsers, cards, allShown } of this.unsure.values()) {
      if (!browsers.has(said.browser)) continue;
      for (const card of said.cards) cards.delete(card);
      if (cards.size === 0) allShown();
    }
  }

  /** The cards of an alert that no browser on the computer of this page showed in time, or null for an alert that nobody knows any more. */
  async unshown(id: string, browser: string): Promise<string[] | null> {
    const unsure = this.unsure.get(`${id} ${browser}`);
    if (!unsure) return null;
    let late: NodeJS.Timeout | undefined;
    await Promise.race([unsure.done, new Promise((over) => { late = setTimeout(over, SHOWS_WITHIN_MS); })]);
    clearTimeout(late);
    return [...unsure.cards].map((card) => card.id);
  }

  private awaitWord({ id, browser }: Said, browsers: readonly string[], cards: readonly Asked[]): void {
    const key = `${id} ${browser}`;
    let allShown = () => {};
    const done = new Promise<void>((all) => { allShown = all; });
    this.unsure.set(key, { browsers: new Set(browsers), cards: new Set(cards), allShown, done });
    setTimeout(() => this.unsure.delete(key), SHOWN_KEPT_MS).unref();
  }

  /** The browsers that a page speaks for: its own, and in T3's window also those of the same computer that get notifications. */
  private browsersOf({ browser, inT3, computer }: Said): string[] {
    return inT3 && computer !== null ? [browser, ...this.signedUpOn(computer)] : [browser];
  }

  private async run(round: Round): Promise<Heard> {
    await new Promise((joined) => setTimeout(joined, JOIN_MS));
    this.next = null;
    const said = await this.ask(round.alerts.flat());
    const verdicts = new Map<Said, PageAlertVerdict>();
    const unsureOf = new Set<string>();
    try {
      const alerts = round.alerts.map((cards) => cards.filter(this.waits)).filter(({ length }) => length > 0);
      const due = alerts.flat();
      if (due.length > 0) {
        for (const page of said) {
          const browsers = this.browsersOf(page);
          const isBeside = this.isToldBeside(page, said);
          const notified = isBeside || alerts.every((cards) => browsers.some((browser) => this.notifies(browser, cards)));
          const unsure = Boolean(page.inT3) && notified && !isBeside && !page.inUse;
          verdicts.set(page, { due: due.map(({ id }) => id), sound: null, notified, ...(unsure && { unsure }) });
          if (!unsure) continue;
          this.awaitWord(page, browsers, due);
          for (const browser of browsers) unsureOf.add(browser);
        }
        if (round.mayRing) this.ring(said, due, verdicts);
      }
    } finally {
      for (const page of said) page.decide(verdicts.get(page) ?? NOTHING);
    }
    return { inUse: new Set(said.filter(({ inUse }) => inUse).flatMap((page) => this.browsersOf(page))), answered: said.length > 0, unsureOf };
  }

  /**
   * Whether the person works in another page on the same computer as this one in T3's window, in a browser or in a second
   * window of T3. The page there shows the cards. Two windows of T3 share a name, also where nobody can say which computer it is.
   */
  private isToldBeside(page: Said, said: readonly Said[]): boolean {
    return Boolean(page.inT3) && said.some((other) => other !== page && other.inUse
      && (other.browser === page.browser || (page.computer !== null && other.computer === page.computer)));
  }

  private async ask(cards: readonly Asked[]): Promise<Said[]> {
    const pages = this.pages!.size;
    const said: Said[] = [];
    if (pages === 0) return said;
    await new Promise<void>((done) => {
      const late = setTimeout(done, ANSWER_MS);
      const id = crypto.randomUUID();
      this.open = {
        id,
        hears: (one) => {
          said.push(one);
          if (said.length < pages) return;
          clearTimeout(late);
          done();
        },
      };
      const days = Object.fromEntries(cards.flatMap((card) => (card.day ? [[card.id, card.day]] : [])));
      this.pages!.send('alert', { id, cardIds: cards.map((card) => card.id), ...(Object.keys(days).length > 0 ? { days } : {}) });
    });
    this.open = null;
    return said;
  }

  /**
   * One window of each browser rings: the one the person works in, or else the first that can. None does where they
   * have the card before their eyes. T3's window counts as one of the browser on its computer, so only one of them rings.
   */
  private ring(said: readonly Said[], due: readonly Asked[], verdicts: Map<Said, PageAlertVerdict>): void {
    const say = (page: Said, sound: PageAlertVerdict['sound']) => verdicts.set(page, { ...verdicts.get(page)!, sound });
    const browserOf = (page: Said) => {
      const beside = page.inT3 && page.computer !== null && said.find((other) => !other.inT3 && other.computer === page.computer);
      return beside ? beside.browser : this.browsersOf(page).at(-1)!;
    };
    for (const browser of new Set(said.map(browserOf))) {
      const pages = said.filter((page) => browserOf(page) === browser);
      const player = pages.find(({ inUse, sound }) => inUse && sound !== 'blocked') ?? pages.find(({ sound }) => sound === 'ready');
      if (player?.sound === 'ready') {
        if (this.takesTurn(browser, due)) say(player, 'play');
      } else if (!player) {
        for (const page of pages) if (page.sound === 'blocked') say(page, 'missed');
      }
    }
  }
}
