import { workMessagesAnswerSchema } from '@dusk/shared/schemas';
import { vi } from 'vitest';
import { CommsPeople } from '../comms/people.js';
import { Store } from '../db.js';
import type { CommsItem, CommsMessage } from '../types.js';
import type { WorkFacts } from '../workstreams/found/facts.js';
import { FoundWorkstreams } from '../workstreams/found/service.js';
import type { WorkSource } from '../workstreams/found/source.js';
import { WorkMessages } from '../workstreams/messages/service.js';
import { facts, machine, project, pull, reviews, row, source, thread } from './made-up-work.js';

/** Made-up conversations about made-up work, with the list and the log that the server makes of them. */

type Reviewed = Parameters<typeof reviews>[0][number];
/** A pull request whose review waits on somebody. */
export const waitsOn = (who: string, ...line: Parameters<typeof pull>): Reviewed => ({
  ...pull(...line), reviewers: [who], pills: [{ kind: 'blocked_on_reviewer', label: `PR open · Code review blocked on ${who}` }],
});

/** Works for two clients. Each has a tracker, and both have an ENG-12. Theo reviews for Acme, and Omar has the invoices of Northwind. */
export const clients = (): WorkFacts => {
  const [acme, invoices, rota] = [
    row('linear:linearProjects', 'Gift cards', 'Acme', [['ENG-12', 'Gift cards by mail'], ['ENG-14', 'A card for birthdays'], ['ENG-15', 'Size table']]),
    row('plane:planeProjects', 'Invoices', 'Northwind', [['NW-131', 'Retry failed invoices', { by: 'Omar Haddad' }]]), row('plane:planeProjects', 'Rota', 'Northwind', [['ENG-12', 'Shift table'], ['IOS-18', 'Dark mode']]),
  ];
  invoices.issues = invoices.issues.map((one) => ({ ...one, stateName: 'Blocked' }));
  rota.issues = rota.issues.map((one) => ({ ...one, id: `rota-${one.id}`, url: `https://example.com/northwind/${one.id}` }));
  return facts({
    machines: [machine('Studio', [project('shop', 'shop', 'acme/shop'), project('clinic', 'clinic', 'northwind/clinic')], [
      thread('shop', 'Acme: Returns', { id: 'returns', pulls: [['acme/shop', 214, 'Return policy page', 'returns/page']] }), thread('shop', 'Acme: Gift cards', { id: 'cards', issues: ['ENG-15'] }),
      thread('clinic', 'Northwind: Invoices', { id: 'invoices', issues: ['NW-131'] }), thread('clinic', 'Northwind: Rota', { id: 'rota' }),
    ])],
    board: [acme, invoices, rota, reviews([waitsOn('theo-n', 'acme/shop', 214, 'Return policy page')])],
  });
};

/** One message: who wrote it, or `You`, the text, and the minutes since 24 December, 09:00. */
export type Line = readonly [who: string, text: string, minutes?: number, more?: Partial<CommsMessage>];
export const at = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 9, minutes)).toISOString();

export class Talks {
  readonly from: ReturnType<typeof source>;
  store: Store;
  found!: FoundWorkstreams;
  messages!: WorkMessages;
  /** How often open windows were told of something. */
  told = 0;
  readonly hidden = new Set<string>();
  private count = 0;

  constructor(life: Partial<WorkFacts> = clients(), more: Partial<WorkSource> = {}) {
    this.store = new Store(':memory:');
    this.from = source(life, more);
  }

  static async start(life?: Partial<WorkFacts>, more?: Partial<WorkSource>): Promise<Talks> {
    const talks = new Talks(life, more);
    talks.open();
    await talks.look();
    return talks;
  }

  /** The server starts on what is stored. */
  open(): void {
    const { store, from } = this;
    const { workspaces } = from.facts();
    this.found = new FoundWorkstreams({
      store, config: { workspaces }, machines: () => [], source: from, warn: (err) => { throw err; },
      tools: { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined },
    });
    this.messages = new WorkMessages({
      store, found: this.found, people: new CommsPeople(store, { operatorNames: ['Dana Reyes'], workspaces }), device: () => 'Studio', hiddenGroups: () => this.hidden,
      workspaceOf: () => workspaces[0].id, changed: () => this.told++, wrote: () => undefined, warn: (err) => { throw err; },
    });
  }

  stop(): void {
    this.messages.stop();
    this.found.stop();
  }

  /** The machines and the trackers say something else, and the list is found again. */
  async look(news?: Partial<WorkFacts>): Promise<void> {
    if (news) this.from.now(news);
    this.found.find();
    await vi.waitFor(() => { if (this.found.answer().finding.state !== 'done') throw new Error(this.found.answer().finding.state); });
    await this.messages.caughtUp();
  }

  group(name: string): string {
    return this.found.answer().groups.find((one) => one.name === name)!.id;
  }

  workstream(name: string): string {
    const row = this.found.answer().workstreams.find((one) => one.name === name);
    if (!row) throw new Error(`Nothing is called "${name}" among ${this.found.answer().workstreams.map((one) => one.name).join(', ')}`);
    return row.id;
  }

  /** What stands in a workstream, the newest first: under what, on which side, the text, how sure it is and why. */
  async said(name: string): Promise<string[]> {
    await this.messages.caughtUp();
    return this.shown(name).map(({ about, direction, person, text, link, why }) => `${about.split('/').at(-1)} | ${direction === 'out' ? `to ${person}` : person}: ${text} | ${link}: ${why}`);
  }

  shown(name: string) {
    return this.answer(name).messages;
  }

  /** What stands over the messages: what it is called, the parts of it, and whom it waits on. */
  async heads(name: string): Promise<string[]> {
    await this.messages.caughtUp();
    return this.answer(name).matters.map(({ title, ref, abouts, waits }) => [title, ref, abouts.map((about) => about.split('/').at(-1)).join(' '), ...waits.map(({ on, kind }) => `${on}: ${kind}`)].join(' | '));
  }

  private answer(name: string) {
    return workMessagesAnswerSchema.strict().parse(this.messages.answer(this.workstream(name)));
  }

  /** Stores a conversation as a reader of its channel does. */
  chat(contact: string, lines: readonly Line[], more: Partial<CommsItem> & { group?: string } = {}): CommsItem {
    const { group, ...patch } = more;
    const id = patch.id ?? `comm_${contact.toLowerCase().replace(/\W+/g, '_')}`;
    const messages = lines.map(([who, text, minutes = ++this.count, one]): CommsMessage => ({ id: `${id}_${minutes}`, sender: who === 'You' ? 'Dana Reyes' : who, isOperator: who === 'You', sentAt: at(minutes), text, ...one }));
    const last = messages.at(-1)!;
    const item: CommsItem = {
      id, workspace: this.from.facts().workspaces[0].id, channel: 'Slack', direction: last.isOperator ? 'waiting_external' : 'inbound', state: 'waiting', waitReason: 'operator_replied', contact, subject: contact,
      conversationKey: contact.startsWith('#') ? `C${id}` : `D${id}`, preview: last.text, fullText: last.text, messages, sourceFile: `${id}.md`, threadId: null, threadLink: null,
      lastInboundAt: null, lastActivityAt: last.sentAt, createdAt: messages[0].sentAt!, updatedAt: last.sentAt!, ...patch,
    };
    this.store.upsertCommsItem(item);
    if (group) this.store.db.prepare('UPDATE comms_items SET group_id = ? WHERE id = ?').run(this.group(group), id);
    return item;
  }

  /** The draft that a thread wrote. */
  draft(contact: string, text: string, threadId: string | null, more: Partial<CommsItem> & { minutes?: number } = {}): CommsItem {
    const { minutes = ++this.count, ...patch } = more;
    const item: CommsItem = {
      id: `draft_${++this.count}`, workspace: this.from.facts().workspaces[0].id, channel: 'Slack', direction: 'outbound_draft', state: 'pending_review', contact, subject: `Draft reply for ${contact}`,
      preview: text, fullText: text, sourceFile: null, threadId, threadLink: threadId && `t3-thread://v2/Studio/${threadId}`, createdAt: at(minutes), updatedAt: at(minutes), ...patch,
    };
    this.store.upsertCommsItem(item);
    return item;
  }
}
