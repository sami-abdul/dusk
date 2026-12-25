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

const NOTHING: PageAlertVerdict = { due: [], sound: null, notified: false };

/** What a page said, and the way to tell it what comes of it. */
interface Said extends PageAlertAnswer {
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

  /** `waits` says whether a card still asks what it asked, `notifies` whether a notification of these cards goes to a browser. */
  constructor(
    private readonly waits: (card: Asked) => boolean,
    private readonly notifies: (browser: string, cards: readonly Asked[]) => boolean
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
    if (!this.pages?.size) return Promise.resolve({ inUse: new Set(), answered: false });
    if (!this.next) {
      const round: Round = { alerts: [], mayRing, heard: this.last.then(() => this.run(round)) };
      this.next = round;
      this.last = round.heard.catch(() => {});
    }
    this.next.alerts.push(cards);
    return this.next.heard;
  }

  /** A page's answer. A round that is over asks nothing of it. */
  answer(answer: PageAlertAnswer): Promise<PageAlertVerdict> {
    if (this.open?.id !== answer.id) return Promise.resolve(NOTHING);
    return new Promise((decide) => this.open!.hears({ ...answer, decide }));
  }

  private async run(round: Round): Promise<Heard> {
    await new Promise((joined) => setTimeout(joined, JOIN_MS));
    this.next = null;
    const said = await this.ask(round.alerts.flat());
    const verdicts = new Map<Said, PageAlertVerdict>();
    try {
      const alerts = round.alerts.map((cards) => cards.filter(this.waits)).filter(({ length }) => length > 0);
      const due = alerts.flat();
      if (due.length > 0) {
        for (const page of said) {
          const notified = alerts.every((cards) => this.notifies(page.browser, cards));
          verdicts.set(page, { due: due.map(({ id }) => id), sound: null, notified });
        }
        if (round.mayRing) this.ring(said, due, verdicts);
      }
    } finally {
      for (const page of said) page.decide(verdicts.get(page) ?? NOTHING);
    }
    return { inUse: new Set(said.filter(({ inUse }) => inUse).map(({ browser }) => browser)), answered: said.length > 0 };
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
   * have the card before their eyes.
   */
  private ring(said: readonly Said[], due: readonly Asked[], verdicts: Map<Said, PageAlertVerdict>): void {
    const say = (page: Said, sound: PageAlertVerdict['sound']) => verdicts.set(page, { ...verdicts.get(page)!, sound });
    for (const browser of new Set(said.map((page) => page.browser))) {
      const pages = said.filter((page) => page.browser === browser);
      const player = pages.find(({ inUse, sound }) => inUse && sound !== 'blocked') ?? pages.find(({ sound }) => sound === 'ready');
      if (player?.sound === 'ready') {
        if (this.takesTurn(browser, due)) say(player, 'play');
      } else if (!player) {
        for (const page of pages) if (page.sound === 'blocked') say(page, 'missed');
      }
    }
  }
}
