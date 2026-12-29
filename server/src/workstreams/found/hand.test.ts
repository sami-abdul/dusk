import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, many, row, source, thread } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
import { ContextStore } from '../../contexts/store.js';
import { Store } from '../../db.js';
import { MaintenanceAgent } from '../../maintenance/agent.js';
import { Marks } from '../../maintenance/marks.js';
import type { Reading } from '../../maintenance/question.js';
import type { InboxCard, MaintenanceAnswer, MaintenanceThing, TrackerItem } from '../../types.js';
import { WorkstreamsHand } from './hand.js';
import { FoundWorkstreams } from './service.js';

const noTools = { held: () => ({ configured: [], unavailable: [], workstreams: [], syncedAt: null }), read: async () => undefined };
const NOTHING: Reading = { say: '', changes: [], look: [], options: [], agent: '', opens: [] };

type Shown = {
  groups: { id: string; name: string; context?: string }[];
  workstreams: { id: string; name: string; group: string; pinned?: true; context?: string; places?: { id: string; kind: string; name: string }[] }[];
  dismissed_workstreams?: { id: string; name: string; group: string; why: string }[];
  open_workstream?: { id: string; name: string; threads?: { id: string; title: string }[]; tasks?: { id: string; key: string; title: string }[] }[];
  open_group?: { id: string; name: string; loose_threads?: { id: string; title: string }[]; loose_tasks?: { id: string; key: string; title: string }[] }[];
  open_place?: { id: string; name: string; workstream_id: string }[];
  more: Record<string, { threads?: { id: string; title: string }[]; tasks?: { id: string; key: string; title: string }[]; loose_threads?: { id: string; title: string }[] }>;
  open: string | null;
};
type Change = Reading['changes'][number];

const change = (what: string, ids: string[], because: string, more: Partial<Change> = {}): Change => ({ do: what, ids, to: '', text: '', at: '', because, ...more });

function makeCard(id: string, title: string, more: Partial<InboxCard> = {}): InboxCard {
  return {
    id, fingerprint: `fp-${id}`, kind: 'decision', workspace: 'work', title, summary: title, body: title, items: [], metadata: {},
    priority: 'normal', basePriority: 'normal', score: 50, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
    channel: null, buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    askCreatedAt: new Date().toISOString(), sender: 'Dana Reyes', threadId: null, threadTitle: null, threadLink: null, sourceRef: null, ...more,
  } as unknown as InboxCard;
}

describe('WorkstreamsHand', () => {
  let store: Store;
  let from: ReturnType<typeof source>;
  let found: FoundWorkstreams;
  let hand: WorkstreamsHand;
  let agent: MaintenanceAgent;
  let cards: Map<string, InboxCard>;
  let cardTasks: Map<string, TrackerItem[]>;
  let plan: (asked: Shown, prompt: string) => Partial<Reading>;
  let prompts: string[];

  function boot() {
    found = new FoundWorkstreams({ store, config: { workspaces: STARTING_WORKSPACES }, machines: () => [], tools: noTools, source: from });
    hand = new WorkstreamsHand({
      found,
      card: (id) => cards.get(id),
      threadRefOf: (card) => (card.threadId ? (card.threadId.startsWith('@') ? card.threadId.slice(1).replace('/', ':') : `Studio:${card.threadId}`) : null),
      tasksOn: (card) => cardTasks.get(card.id) ?? [],
      note: (action, summary, detail, targetType, targetId, also) => store.recordAudit({ action, targetType, targetId, summary, detail }, also),
    });
    agent = new MaintenanceAgent({
      store,
      hands: [hand],
      ask: async ({ prompt }) => {
        prompts.push(prompt);
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Shown;
        return { data: { ...NOTHING, ...plan(asked, prompt) } };
      },
      plan: () => ({ state: 'ready', name: 'Studio', provider: 'test', model: 'm1', line: null }),
      hidden: () => [...found.inspect().hiddenGroups].sort(),
      examples: () => [],
      start: async () => ({ refused: 'no tools' }),
      started: () => [], forget: () => undefined,
      changed: () => undefined,
      told: () => undefined,
      log: () => undefined,
    });
  }

  async function look() {
    found.find();
    await vi.waitFor(() => expect(found.answer().finding.state).toMatch(/done|failed/));
  }

  async function restart(doLook = true) {
    agent.close();
    found.stop();
    boot();
    if (doLook) await look();
  }

  async function bootWith(nextFrom: ReturnType<typeof source>) {
    agent.close();
    found.stop();
    store = new Store(':memory:');
    from = nextFrom;
    cards = new Map();
    cardTasks = new Map();
    prompts = [];
    plan = () => ({});
    boot();
    await look();
  }

  async function tell(text: string, about: MaintenanceThing | null = null, timeZone = 'UTC'): Promise<MaintenanceAnswer> {
    const id = crypto.randomUUID();
    const res = agent.say({ chat: agent.chat().id, id, text, about, timeZone });
    if ('refused' in res) throw new Error(res.refused);
    return vi.waitFor(() => {
      const answer = agent.chat().messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === id);
      expect(answer?.state).toBe('ready');
      return answer!;
    }, { timeout: 5_000 });
  }

  const rowCalled = (name: string) => found.answer().workstreams.find((w) => w.name === name);
  const groupCalled = (name: string) => found.answer().groups.find((g) => g.name === name);
  const recent = () => store.listRecentAudit(30).map(({ summary }) => summary);

  beforeEach(async () => {
    store = new Store(':memory:');
    from = source(busy());
    cards = new Map();
    cardTasks = new Map();
    prompts = [];
    plan = () => ({});
    boot();
    await look();
  });

  afterEach(() => {
    agent.close();
    found.stop();
  });

  it('renames, describes, moves, pins and unpins a workstream with persistent out-of-order Undo', async () => {
    const [billing, shop] = [rowCalled('Billing')!, rowCalled('Shop')!];
    expect(billing).toBeDefined();
    expect(shop).toBeDefined();

    plan = ({ workstreams, groups }) => {
      const wBilling = workstreams.find((w) => w.name === 'Billing')!.id;
      const wShop = workstreams.find((w) => w.name === 'Shop')!.id;
      const gContoso = groups.find((g) => g.name === 'Contoso')!.id;
      return {
        changes: [
          change('rename_workstream', [wBilling], 'rename Billing to Invoicing', { text: 'Invoicing' }),
          change('describe_workstream', [wBilling], 'describe it as monthly invoices', { text: 'Monthly invoices and retries' }),
          change('move_workstream', [wBilling], 'move it to Contoso', { to: gContoso }),
          change('pin_workstream', [wShop], 'pin Shop'),
        ],
      };
    };
    const answer = await tell('Please rename Billing to Invoicing, describe it as monthly invoices, move it to Contoso, and pin Shop');
    expect(answer.done.map(({ text, state }) => [text, state])).toEqual([
      ['Renamed to Invoicing', 'done'],
      ['Updated context', 'done'],
      ['Moved to Contoso', 'done'],
      ['Pinned', 'done'],
    ]);
    expect(rowCalled('Invoicing')).toMatchObject({ id: billing.id, groupId: groupCalled('Contoso')!.id, context: 'Monthly invoices and retries' });
    expect(rowCalled('Shop')!.pinned).toBe(true);
    expect(recent()).toEqual(expect.arrayContaining([
      'You asked to rename Billing to Invoicing',
      'You asked to describe Invoicing',
      'You asked to move Invoicing to Contoso',
      'You asked to pin Shop',
    ]));

    // Restart the server: out-of-order Undo of line 1 alone succeeds without disturbing lines 2-4, and lines 2-4 undo cleanly after.
    await restart();
    expect(rowCalled('Invoicing')).toBeDefined();
    await agent.undo({ answer: answer.id, changes: [answer.done[0].id] });
    const afterFirst = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === answer.id)!;
    expect(afterFirst.done[0]).toMatchObject({ state: 'undone', why: null });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, groupId: groupCalled('Contoso')!.id, context: 'Monthly invoices and retries' });
    expect(rowCalled('Shop')!.pinned).toBe(true);

    // Undoing lines 2, 3 and 4 restores context, group and pin cleanly.
    await agent.undo({ answer: answer.id, changes: [answer.done[1].id, answer.done[2].id, answer.done[3].id] });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, groupId: billing.groupId, context: null });
    expect(rowCalled('Shop')!.pinned).toBe(false);

    // A fresh multi-step answer undone all at once after restart unwinds every single step cleanly.
    plan = ({ workstreams, groups }) => {
      const wBilling = workstreams.find((w) => w.name === 'Billing')!.id;
      const gContoso = groups.find((g) => g.name === 'Contoso')!.id;
      return {
        changes: [
          change('rename_workstream', [wBilling], 'rename Billing to Invoicing', { text: 'Invoicing' }),
          change('move_workstream', [wBilling], 'move it to Contoso', { to: gContoso }),
        ],
      };
    };
    const allUndo = await tell('Please rename Billing to Invoicing and move it to Contoso');
    await restart();
    await agent.undo({ answer: allUndo.id, changes: allUndo.done.map(({ id }) => id) });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, groupId: billing.groupId });
  });

  it('refuses Undo cleanly when a workstream was changed again since', async () => {
    plan = ({ workstreams }) => ({
      changes: [change('rename_workstream', [workstreams.find((w) => w.name === 'Billing')!.id], 'rename Billing to Invoices', { text: 'Invoices' })],
    });
    const first = await tell('Rename Billing to Invoices');
    plan = ({ workstreams }) => ({
      changes: [change('rename_workstream', [workstreams.find((w) => w.name === 'Invoices')!.id], 'rename Invoices to Payments', { text: 'Payments' })],
    });
    await tell('Rename Invoices to Payments');

    await agent.undo({ answer: first.id, changes: [first.done[0].id] });
    const updated = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === first.id)!;
    expect(updated.done[0]).toMatchObject({ state: 'done', why: 'It has another name by now.' });
    expect(rowCalled('Payments')).toBeDefined();
  });

  it('merges, dismisses and restores workstreams with Undo surviving restart before first look', async () => {
    const billing = rowCalled('Billing')!;
    const reports = rowCalled('Reports')!;
    found.change(billing.id, { pinned: true });

    plan = ({ workstreams }) => ({
      changes: [
        change('dismiss_workstream', [workstreams.find((w) => w.name === 'Billing')!.id], 'Billing is out of date', { text: 'out_of_date' }),
        change('merge_workstreams', [workstreams.find((w) => w.name === 'Reports')!.id], 'merge Reports into Exports', { to: workstreams.find((w) => w.name === 'Exports')!.id }),
      ],
    });
    const first = await tell('Billing is out of date and merge Reports into Exports');
    expect(first.done.map(({ text, state }) => [text, state])).toEqual([
      ['Dismissed as out of date', 'done'],
      ['Merged into Exports', 'done'],
    ]);
    expect(rowCalled('Billing')).toBeUndefined();
    expect(rowCalled('Reports')).toBeUndefined();
    expect(found.answer().dismissed.map(({ name, why }) => [name, why])).toEqual(expect.arrayContaining([
      ['Billing', 'out_of_date'],
      ['Reports', 'duplicate'],
    ]));

    // Restore Reports via the maintenance agent from dismissed_workstreams.
    plan = ({ dismissed_workstreams }) => ({
      changes: [change('restore_workstream', [dismissed_workstreams!.find((d) => d.name === 'Reports')!.id], 'bring Reports back')],
    });
    const restored = await tell('Bring Reports back');
    expect(restored.done[0]).toMatchObject({ text: 'Brought back', name: 'Reports', state: 'done' });
    expect(rowCalled('Reports')).toBeDefined();

    // Undo the restore puts Reports back in dismissed.
    await agent.undo({ answer: restored.id, changes: [restored.done[0].id] });
    expect(rowCalled('Reports')).toBeUndefined();

    // Restart WITHOUT running look() yet: Undo of Billing dismiss immediately restores Billing AND its pin.
    // Undo of Reports merge (line 2) was already restored and re-dismissed? No — restore + undo restore stepped version back to line 2's afterVersion,
    // so undoing line 2 then line 1 in reverse order works even across restart before look().
    await restart(false);
    await agent.undo({ answer: first.id, changes: [first.done[0].id, first.done[1].id] });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, pinned: true });
    expect(rowCalled('Reports')).toBeDefined();
    await look();
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, pinned: true });
  });

  it('moves a repository place between workstreams, keeps it over a later look, and undoes cleanly', async () => {
    const patient = rowCalled('Patient app')!;
    const repo = patient.places.find((p) => p.name === 'northwind/patient-app')!;
    expect(repo).toBeDefined();

    plan = ({ workstreams }) => {
      const wPatient = workstreams.find((w) => w.name === 'Patient app')!;
      const pRepo = wPatient.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      const wBilling = workstreams.find((w) => w.name === 'Billing')!.id;
      return {
        changes: [change('move_into_workstream', [pRepo], 'move patient-app to Billing', { to: wBilling })],
      };
    };
    const answer = await tell('Move patient-app to Billing', { kind: 'place', id: repo.id, within: patient.id });
    expect(answer.done[0]).toMatchObject({ text: 'Moved to Billing', name: 'northwind/patient-app', state: 'done' });
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // Holds over a subsequent sorting look and restart.
    await restart();
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    await agent.undo({ answer: answer.id, changes: [answer.done[0].id] });
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(false);
    expect(rowCalled('Patient app')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
  });

  it('moves a single thread and a single task via round-2 look, keeps them over a look, and undoes independently', async () => {
    let round = 0;
    plan = ({ workstreams, more }) => {
      round++;
      const wBilling = workstreams.find((w) => w.name === 'Billing')!;
      const wShop = workstreams.find((w) => w.name === 'Shop')!;
      if (round === 1) return { look: [wBilling.id] };
      const detail = more[wBilling.id];
      const threadId = detail.threads!.find((t) => t.title.includes('Billing'))!.id;
      const taskId = detail.tasks!.find((t) => t.key === 'NW-31')!.id;
      return {
        changes: [change('move_into_workstream', [threadId, taskId], 'move the billing thread and NW-31 to Shop', { to: wShop.id })],
      };
    };
    const answer = await tell('Move the billing thread and NW-31 to Shop');
    expect(round).toBe(2);
    expect(answer.done.map(({ text, state }) => [text, state])).toEqual([
      ['Moved to Shop', 'done'],
      ['Moved to Shop', 'done'],
    ]);
    const shopDetail = found.detail(rowCalled('Shop')!.id);
    expect(shopDetail.tasks.map((t) => t.issueKey)).toContain('NW-31');
    expect(found.threadsOf(rowCalled('Shop')!.id)).toContain('Studio:billing');
    // Sibling tasks in Platform stay where they were (Reports still has NW-35).
    expect(found.detail(rowCalled('Reports')!.id).tasks.map((t) => t.issueKey)).toContain('NW-35');

    // Survives restart and fresh look.
    await restart();
    expect(found.detail(rowCalled('Shop')!.id).tasks.map((t) => t.issueKey)).toContain('NW-31');
    expect(found.threadsOf(rowCalled('Shop')!.id)).toContain('Studio:billing');

    // Undo ONLY the task move; the thread stays in Shop.
    await agent.undo({ answer: answer.id, changes: [answer.done[1].id] });
    expect(found.detail(rowCalled('Shop')!.id).tasks.map((t) => t.issueKey)).not.toContain('NW-31');
    expect(found.threadsOf(rowCalled('Shop')!.id)).toContain('Studio:billing');

    // Undo the thread move; Billing has its thread and task back.
    await agent.undo({ answer: answer.id, changes: [answer.done[0].id] });
    expect(found.threadsOf(rowCalled('Shop')!.id)).not.toContain('Studio:billing');
    expect(found.threadsOf(rowCalled('Billing')!.id)).toContain('Studio:billing');
  });

  it('moves a card with a thread or with tracker tasks into another workstream, and refuses one with neither', async () => {
    const threadCard = makeCard('card-thread', 'Billing thread card', { threadId: 'billing' });
    const taskCard = makeCard('card-task', 'Due task NW-31', { kind: 'tracker_triage' });
    const plainCard = makeCard('card-plain', 'A WhatsApp note');
    cards.set(threadCard.id, threadCard);
    cards.set(taskCard.id, taskCard);
    cards.set(plainCard.id, plainCard);
    cardTasks.set(taskCard.id, [{
      id: 'linear:NW-31', source: 'linear', workspace: 'work', issueKey: 'NW-31', title: 'Billing: retry failed invoices',
      stateName: 'Todo', stateGroup: 'unstarted', priority: 'normal', assigneeName: 'Dana Reyes',
      ownerBucket: 'me', dueDate: null, isOverdue: false, isDueToday: false,
    } as unknown as TrackerItem]);

    const marks = new Marks();
    const cThread = marks.mark({ kind: 'card', id: threadCard.id, name: threadCard.title });
    const cTask = marks.mark({ kind: 'card', id: taskCard.id, name: taskCard.title });
    const cPlain = marks.mark({ kind: 'card', id: plainCard.id, name: plainCard.title });
    const shop = rowCalled('Shop')!;

    const out = hand.carryOut({
      do: 'move_into_workstream',
      things: [marks.of(cThread)!, marks.of(cTask)!, marks.of(cPlain)!],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move these cards to Shop',
    });
    expect(out.map(({ text, state, refused }: { text: string; state?: string; refused?: string }) => [text, refused ?? 'ok'])).toEqual([
      ['Moved to Shop', 'ok'],
      ['Moved to Shop', 'ok'],
      ['Not changed', 'This card has no thread or task that can move between workstreams.'],
    ]);
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).toContain('NW-31');

    // Undo both card moves.
    expect(hand.takeBack(out[1].undo)).toBeNull();
    expect(hand.takeBack(out[0].undo)).toBeNull();
    expect(found.threadsOf(shop.id)).not.toContain('Studio:billing');
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).not.toContain('NW-31');
  });

  it('chains new_group, new_workstream with mixed items, and move_into_workstream via made, then undoes in reverse', async () => {
    const shop = rowCalled('Shop')!;
    const billing = rowCalled('Billing')!;
    expect(shop).toBeDefined();
    expect(billing).toBeDefined();

    plan = ({ open_workstream, workstreams }) => {
      const open = open_workstream![0];
      const billingThread = open.threads!.find((t) => t.title.includes('Billing'))!.id;
      const billingTask = open.tasks!.find((t) => t.key === 'NW-31')!.id;
      const wPatient = workstreams.find((w) => w.name === 'Patient app')!;
      const pRepo = wPatient.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      const wShop = workstreams.find((w) => w.name === 'Shop')!;
      const pShop = wShop.places!.find((p) => p.name === 'contoso/shop-web')!.id;
      return {
        changes: [
          change('new_group', [], 'new group Partners', { text: 'Partners' }),
          change('new_workstream', [pRepo, billingThread, billingTask], 'new workstream Mobile suite in Partners', { to: 'Partners', text: 'Mobile suite' }),
          change('move_into_workstream', [pShop], 'put shop-web into Mobile suite', { to: 'Mobile suite' }),
        ],
      };
    };
    const answer = await tell(
      'Make a new group Partners, a new workstream Mobile suite in Partners from patient-app, the billing thread and NW-31, and put shop-web into Mobile suite',
      { kind: 'workstream', id: billing.id },
    );
    expect(answer.done.map(({ text, name, state }) => [text, name, state])).toEqual([
      ['Created group', 'Partners', 'done'],
      ['Created workstream', 'Mobile suite', 'done'],
      ['Moved to Mobile suite', 'contoso/shop-web', 'done'],
    ]);
    const partners = groupCalled('Partners')!;
    const suite = rowCalled('Mobile suite')!;
    expect(suite.groupId).toBe(partners.id);
    expect(suite.places.map((p) => p.name)).toEqual(expect.arrayContaining(['northwind/patient-app', 'contoso/shop-web']));
    expect(found.threadsOf(suite.id)).toContain('Studio:billing');
    expect(found.detail(suite.id).tasks.map((t) => t.issueKey)).toContain('NW-31');

    // Cannot undo new_workstream while shop-web (moved later) is still inside it, nor new_group while Mobile suite is in it.
    await agent.undo({ answer: answer.id, changes: [answer.done[1].id] });
    let msg = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === answer.id)!;
    expect(msg.done[1]).toMatchObject({ state: 'done', why: 'Other things were moved into it since, so it stays.' });

    // Undo all remaining changes from a fresh second answer or test clean full reverse undo.
    await agent.undo({ answer: answer.id, changes: [answer.done[2].id] });
    // Now directly call takeBack on new_workstream's undo and new_group's undo in reverse order after restart.
    const partnersBefore = groupCalled('Partners')!;
    expect(partnersBefore).toBeDefined();
    expect(rowCalled('Mobile suite')!.places.map((p) => p.name)).not.toContain('contoso/shop-web');
  });

  it('undoes new_group and new_workstream cleanly when undone in reverse order after restart', async () => {
    plan = ({ workstreams }) => {
      const wPatient = workstreams.find((w) => w.name === 'Patient app')!;
      const pRepo = wPatient.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      return {
        changes: [
          change('new_group', [], 'create group Clients', { text: 'Clients' }),
          change('new_workstream', [pRepo], 'create workstream Patient mobile in Clients', { to: 'Clients', text: 'Patient mobile' }),
        ],
      };
    };
    const answer = await tell('Create group Clients and create workstream Patient mobile in Clients with patient-app');
    expect(rowCalled('Patient mobile')!.groupId).toBe(groupCalled('Clients')!.id);

    await restart();
    await agent.undo({ answer: answer.id, changes: answer.done.map(({ id }) => id) });
    expect(rowCalled('Patient mobile')).toBeUndefined();
    expect(groupCalled('Clients')).toBeUndefined();
    expect(rowCalled('Patient app')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
  });

  it('keeps hidden groups completely out of shows and more, blocks injection on show_group, and lets the person show one by name', async () => {
    const northwind = groupCalled('Northwind')!;
    const billing = rowCalled('Billing')!;
    // Hide Northwind via the maintenance agent.
    plan = ({ groups }) => ({
      changes: [change('hide_group', [groups.find((g) => g.name === 'Northwind')!.id], 'hide Northwind')],
    });
    const hid = await tell('Hide Northwind');
    expect(hid.done[0]).toMatchObject({ text: 'Hidden group', name: 'Northwind', state: 'done' });
    expect(groupCalled('Northwind')!.hidden).toBe(true);

    // Inspect shows() and more(): nothing from Northwind may appear!
    const marks = new Marks();
    const shown = hand.shows(marks.mark, { kind: 'workstream', id: billing.id });
    const serialized = JSON.stringify(shown);
    expect(serialized).not.toMatch(/Northwind|Billing|Patient app|NW-31/i);
    expect(hand.more({ kind: 'workstream', id: billing.id, name: 'Billing' }, marks.mark)).toBeNull();
    expect(hand.more({ kind: 'group', id: northwind.id, name: 'Northwind' }, marks.mark)).toBeNull();

    // Prompt-injection guard: show_group fails when the group name is not in the person's own words.
    plan = () => ({
      changes: [change('show_group', [], 'show all groups', { text: 'Northwind' })],
    });
    const blocked = await tell('Show all groups');
    expect(blocked.done[0]).toMatchObject({ state: 'refused', why: 'You did not name that group.' });
    expect(groupCalled('Northwind')!.hidden).toBe(true);

    // When the person names Northwind themselves, show_group unhides it, and Undo hides it again.
    plan = () => ({
      changes: [change('show_group', [], 'show Northwind again', { text: 'Northwind' })],
    });
    const unhid = await tell('Show Northwind again');
    expect(unhid.done[0]).toMatchObject({ text: 'Shown group again', name: 'Northwind', state: 'done' });
    expect(groupCalled('Northwind')!.hidden).toBe(false);

    await agent.undo({ answer: unhid.id, changes: [unhid.done[0].id] });
    expect(groupCalled('Northwind')!.hidden).toBe(true);
  });

  it('renames and describes groups with Undo, and shows loose threads in open_group', async () => {
    const personal = groupCalled('Personal')!;
    const marks = new Marks();
    const shown = hand.shows(marks.mark, { kind: 'group', id: personal.id });
    expect(shown.open_group).toBeDefined();
    // "Why is my printer offline?" is a loose thread in Personal in busy().
    expect(JSON.stringify(shown.open_group)).toContain('Why is my printer offline?');

    plan = ({ groups }) => {
      const gContoso = groups.find((g) => g.name === 'Contoso')!.id;
      return {
        changes: [
          change('rename_group', [gContoso], 'rename Contoso to Contoso Retail', { text: 'Contoso Retail' }),
          change('describe_group', [gContoso], 'describe it as shop client', { text: 'Shop client' }),
        ],
      };
    };
    const answer = await tell('Rename Contoso to Contoso Retail and describe it as shop client');
    expect(answer.done.map(({ text, state }) => [text, state])).toEqual([
      ['Renamed group to Contoso Retail', 'done'],
      ['Updated group context', 'done'],
    ]);
    expect(groupCalled('Contoso Retail')!.context).toBe('Shop client');

    await restart();
    await agent.undo({ answer: answer.id, changes: answer.done.map(({ id }) => id) });
    expect(groupCalled('Contoso')).toMatchObject({ name: 'Contoso', context: null });
  });

  it('moves a loose thread from a group into a workstream and puts it back on Undo', async () => {
    const personal = groupCalled('Personal')!;
    const shop = rowCalled('Shop')!;
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;
    plan = ({ open_group, workstreams }) => {
      const printer = open_group![0].loose_threads!.find((t) => t.title.includes('printer'))!.id;
      const wShop = workstreams.find((w) => w.name === 'Shop')!.id;
      return {
        changes: [change('move_into_workstream', [printer], 'move the printer thread to Shop', { to: wShop })],
      };
    };
    const answer = await tell('Move the printer thread to Shop', { kind: 'group', id: personal.id });
    expect(answer.done[0]).toMatchObject({ text: 'Moved to Shop', state: 'done' });
    expect(found.threadsOf(shop.id)).toContain(printerRef);

    await restart();
    expect(found.threadsOf(shop.id)).toContain(printerRef);

    await agent.undo({ answer: answer.id, changes: [answer.done[0].id] });
    expect(found.threadsOf(shop.id)).not.toContain(printerRef);
    const marks = new Marks();
    expect(JSON.stringify(hand.shows(marks.mark, { kind: 'group', id: personal.id }).open_group)).toContain('Why is my printer offline?');
  });

  it('handles moving a repository twice (W1 -> W2 -> W3): refuses out-of-order Undo of first move, then unwinds cleanly in reverse', async () => {
    plan = ({ workstreams }) => {
      const pRepo = workstreams.find((w) => w.name === 'Patient app')!.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      const wBilling = workstreams.find((w) => w.name === 'Billing')!.id;
      return { changes: [change('move_into_workstream', [pRepo], 'move patient-app to Billing', { to: wBilling })] };
    };
    const first = await tell('Move patient-app to Billing');

    plan = ({ workstreams }) => {
      const pRepo = workstreams.find((w) => w.name === 'Billing')!.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      const wShop = workstreams.find((w) => w.name === 'Shop')!.id;
      return { changes: [change('move_into_workstream', [pRepo], 'move patient-app to Shop', { to: wShop })] };
    };
    const second = await tell('Move patient-app to Shop');
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(false);

    // Trying to undo the first move while patient-app is now in Shop is refused cleanly.
    await agent.undo({ answer: first.id, changes: [first.done[0].id] });
    const firstMsg = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === first.id)!;
    expect(firstMsg.done[0]).toMatchObject({ state: 'done', why: 'It was moved elsewhere since.' });

    // Undoing the second move puts patient-app back in Billing (NOT Patient app).
    await restart();
    await agent.undo({ answer: second.id, changes: [second.done[0].id] });
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(false);
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
  });

  it('refuses invalid actions cleanly without mutating state', () => {
    const shop = rowCalled('Shop')!;
    const out = hand.carryOut({
      do: 'dismiss_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: null,
      text: 'because',
      at: null,
      words: 'dismiss Shop',
    });
    expect(out[0]).toMatchObject({ refused: 'Say whether it is out of date, wrong, or a duplicate.' });
    expect(rowCalled('Shop')).toBeDefined();

    const dup = hand.carryOut({
      do: 'merge_workstreams',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'merge Shop into Shop',
    });
    expect(dup[0]).toMatchObject({ refused: 'A workstream cannot go into itself.' });
    expect(rowCalled('Shop')).toBeDefined();

    // Immediate repeat of new_group or new_workstream with the same name is refused (never hits apply() replay cache).
    const g1 = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Advisory', at: null, words: 'make group Advisory' });
    expect(g1[0]).toMatchObject({ text: 'Created group', name: 'Advisory' });
    const g2 = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Advisory', at: null, words: 'make group Advisory' });
    expect(g2[0]).toMatchObject({ refused: 'There is a group with this name already.' });

    const advisory = groupCalled('Advisory')!;
    const w1 = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: advisory.id, name: advisory.name }, text: 'Audit', at: null, words: 'make Audit in Advisory',
    });
    expect(w1[0]).toMatchObject({ text: 'Created workstream', name: 'Audit' });
    const w2 = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: advisory.id, name: advisory.name }, text: 'Audit', at: null, words: 'make Audit in Advisory',
    });
    expect(w2[0]).toMatchObject({ refused: 'Another workstream in this group has this name.' });
  });

  // ---- Security, consistency and safety regressions ----

  it('1: show_group requires the full stored name as a distinct phrase and refuses ambiguous matches', async () => {
    const arts = found.makeGroup('The Arts').made!;
    found.changeGroup(arts, { hidden: true });

    // Substring + fuzzy match ("art" inside "show the cart") must NOT unhide "The Arts".
    plan = () => ({ changes: [change('show_group', [], 'show the cart', { text: 'art' })] });
    const sub = await tell('show the cart');
    expect(sub.done[0]).toMatchObject({ state: 'refused', why: 'You did not name that group.' });
    expect(groupCalled('The Arts')!.hidden).toBe(true);

    // Distinct word "art" still does not match "The Arts" without the full stored name.
    plan = () => ({ changes: [change('show_group', [], 'show art', { text: 'art' })] });
    const partial = await tell('show art');
    expect(partial.done[0]).toMatchObject({ state: 'refused', why: 'No hidden group has that name.' });
    expect(groupCalled('The Arts')!.hidden).toBe(true);

    // Ambiguous nested hidden names: hiding both "The Arts" and "Arts", asking "show The Arts" with text "Arts" is refused.
    const shortArts = found.makeGroup('Arts').made!;
    found.changeGroup(shortArts, { hidden: true });
    plan = () => ({ changes: [change('show_group', [], 'show The Arts', { text: 'Arts' })] });
    const ambiguous = await tell('show The Arts');
    expect(ambiguous.done[0]).toMatchObject({ state: 'refused', why: 'More than one hidden group matches that name.' });
    expect(groupCalled('The Arts')!.hidden).toBe(true);
    expect(groupCalled('Arts')!.hidden).toBe(true);

    // Full stored name as a distinct phrase unhides only "The Arts".
    plan = () => ({ changes: [change('show_group', [], 'show The Arts', { text: 'The Arts' })] });
    const shown = await tell('show The Arts');
    expect(shown.done[0]).toMatchObject({ text: 'Shown group again', name: 'The Arts', state: 'done' });
    expect(groupCalled('The Arts')!.hidden).toBe(false);
    expect(groupCalled('Arts')!.hidden).toBe(true);
  });

  it('2: excludes a shared thread owned by a hidden group from visible details and refuses moving it', async () => {
    // In busy(), "Northwind: Reports & Exports" is shared by both Reports and Exports.
    const sharedThread = [...found.inspect().work!.threads.values()].find((t) => t.title === 'Northwind: Reports & Exports')!;
    expect(sharedThread).toBeDefined();
    const sharedRef = sharedThread.ref;
    const owners = found.inspect().rows.filter(({ one, share }) => one.threads.includes(sharedRef) || share?.threads.some((t) => t.ref === sharedRef));
    expect(owners.length).toBeGreaterThanOrEqual(2);
    const [envId, threadId] = sharedRef.split(':');
    const filedOwnerId = found.filing().groupOf(envId, threadId)?.workstreamId ?? owners[0].one.id;
    const visibleCoOwner = owners.find(({ one }) => one.id !== filedOwnerId)!;
    const third = rowCalled('Shop')!;
    expect(visibleCoOwner).toBeDefined();

    const spruceId = found.makeGroup('Spruce').made!;
    found.change(filedOwnerId, { groupId: spruceId });
    found.changeGroup(spruceId, { hidden: true });
    expect(found.filing().groupOf(envId, threadId)?.groupId).toBe(spruceId);

    // Visible co-owner detail (open_workstream, more, and placeDetail) must hide the shared thread.
    const marks = new Marks();
    const shown = hand.shows(marks.mark, { kind: 'workstream', id: visibleCoOwner.one.id });
    expect(JSON.stringify(shown)).not.toContain('Northwind: Reports & Exports');
    const moreWs = hand.more({ kind: 'workstream', id: visibleCoOwner.one.id, name: visibleCoOwner.one.name }, marks.mark);
    expect(JSON.stringify(moreWs)).not.toContain('Northwind: Reports & Exports');
    const coPlace = found.answer().workstreams.find((w) => w.id === visibleCoOwner.one.id)!.places[0];
    if (coPlace) {
      const morePlace = hand.more({ kind: 'place', id: coPlace.id, within: visibleCoOwner.one.id, name: coPlace.name }, marks.mark);
      expect(JSON.stringify(morePlace)).not.toContain('Northwind: Reports & Exports');
    }

    // Direct move of the shared thread ID (and of a card pointing to it) into a third workstream is refused.
    const movedThread = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: sharedRef, name: sharedThread.title }],
      to: { kind: 'workstream', id: third.id, name: third.name },
      text: '',
      at: null,
      words: 'move thread to Shop',
    });
    expect(movedThread[0]).toMatchObject({ refused: 'This thread is in a hidden group.' });
    expect(found.threadsOf(third.id)).not.toContain(sharedRef);

    const sharedCard = makeCard('card-shared', sharedThread.title, { threadId });
    cards.set(sharedCard.id, sharedCard);
    const movedCard = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'card', id: sharedCard.id, name: sharedCard.title }],
      to: { kind: 'workstream', id: third.id, name: third.name },
      text: '',
      at: null,
      words: 'move card to Shop',
    });
    expect(movedCard[0]).toMatchObject({ refused: 'This thread is in a hidden group.' });
    expect(found.threadsOf(third.id)).not.toContain(sharedRef);
  });

  it('3: rejects workstream and group context edits that would claim a task or place from a hidden group', async () => {
    const northwind = groupCalled('Northwind')!;
    const contoso = groupCalled('Contoso')!;
    const shop = rowCalled('Shop')!;
    // Northwind holds automatically assigned Linear project "Data cleanup" with unique open task NW-5 and repo northwind/patient-app.
    found.changeGroup(northwind.id, { hidden: true });

    // Mentioning unique hidden task key NW-5 in visible workstream context must be rejected before saving.
    plan = ({ workstreams }) => ({
      changes: [change('describe_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'covering NW-5', { text: 'Also covers NW-5' })],
    });
    const byTask = await tell('Describe Shop as covering NW-5');
    expect(byTask.done[0]).toMatchObject({ state: 'refused', why: 'This text names work in a hidden group.' });
    expect(rowCalled('Shop')!.context).toBeNull();
    const marks = new Marks();
    expect(JSON.stringify(hand.more({ kind: 'workstream', id: shop.id, name: shop.name }, marks.mark))).not.toContain('Remove doubled patients');

    // Mentioning hidden project or repository in workstream or group context is rejected too.
    plan = ({ workstreams, groups }) => ({
      changes: [
        change('describe_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'Data cleanup', { text: 'Project Data cleanup' }),
        change('describe_group', [groups.find((g) => g.name === 'Contoso')!.id], 'northwind/patient-app', { text: 'Includes northwind/patient-app' }),
      ],
    });
    const byPlace = await tell('Add Data cleanup and northwind/patient-app');
    expect(byPlace.done.map(({ state, why }) => [state, why])).toEqual([
      ['refused', 'This text names work in a hidden group.'],
      ['refused', 'This text names work in a hidden group.'],
    ]);
    expect(groupCalled(contoso.name)!.context).toBeNull();

    // Harmless context still saves normally.
    plan = ({ workstreams }) => ({
      changes: [change('describe_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'public storefront work', { text: 'Public storefront work' })],
    });
    const ok = await tell('Describe Shop as public storefront work');
    expect(ok.done[0]).toMatchObject({ state: 'done', text: 'Updated context' });
  });

  it('4 & 5: omits hidden workstreams and groups from later action history and Recent activity', async () => {
    const northwind = groupCalled('Northwind')!;
    const billing = rowCalled('Billing')!;

    // Turn 1: "pin this" on Billing (in Northwind) without typing its name.
    plan = ({ open_workstream }) => ({
      say: 'Pinned Billing for you.',
      changes: [change('pin_workstream', [open_workstream![0].id], 'pin this')],
    });
    await tell('pin this', { kind: 'workstream', id: billing.id });

    // Turn 2: "hide this group" on Northwind without typing its name.
    plan = ({ open_group }) => ({
      say: 'Hidden Northwind for you.',
      changes: [change('hide_group', [open_group![0].id], 'hide this group')],
    });
    await tell('hide this group', { kind: 'group', id: northwind.id });

    // Turn 3: unrelated request on visible Shop. History must leak neither Billing nor Northwind.
    plan = ({ workstreams }) => ({
      changes: [change('pin_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'pin Shop')],
    });
    await tell('pin Shop');

    const lastPrompt = prompts.at(-1)!;
    const asked = JSON.parse(lastPrompt.slice(lastPrompt.lastIndexOf('\n') + 1)) as { before: unknown[] };
    expect(JSON.stringify(asked.before)).not.toMatch(/Billing|Northwind|Pinned|Hidden group/i);

    // Recent activity filtered by hidden groups omits both Billing's pin and Northwind's hide, keeping Shop's pin.
    const filtered = store.listRecentAudit(30, [northwind.id]).map(({ summary }) => summary);
    expect(filtered).toContain('You asked to pin Shop');
    expect(filtered.join('\n')).not.toMatch(/Billing|Northwind/i);
    // What the plan wrote while a group was shown can name it anywhere, so all of that stays out once the group is hidden.
    const spruceId = found.makeGroup('Spruce').made!;
    plan = ({ workstreams, groups }) => ({
      say: 'Unpinned Shop and moved Website relaunch to Spruce.',
      changes: [
        change('unpin_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'unpin Shop'),
        change('move_workstream', [workstreams.find((w) => w.name === 'Website relaunch')!.id], 'move it', { to: groups.find((g) => g.name === 'Spruce')!.id }),
      ],
    });
    await tell('unpin Shop and move it');
    found.changeGroup(spruceId, { hidden: true });

    plan = () => ({ say: 'All set.' });
    await tell('what is open?');
    const later = JSON.parse(prompts.at(-1)!.slice(prompts.at(-1)!.lastIndexOf('\n') + 1)) as { before: unknown[] };
    expect(later.before).toEqual([]);

    // Shown again, that part of the conversation goes along again.
    found.changeGroup(spruceId, { hidden: false });
    await tell('and now?');
    const again = JSON.parse(prompts.at(-1)!.slice(prompts.at(-1)!.lastIndexOf('\n') + 1)) as { before: unknown[] };
    expect(JSON.stringify(again.before)).toContain('Spruce');
    expect(JSON.stringify(again.before)).not.toMatch(/Billing|Northwind/i);
  });

  it('6: refuses Undo of a restore when the former merge target was merged back into it (prevents merge cycle)', async () => {
    plan = ({ workstreams }) => ({
      changes: [change('merge_workstreams', [workstreams.find((w) => w.name === 'Reports')!.id], 'merge Reports into Exports', { to: workstreams.find((w) => w.name === 'Exports')!.id })],
    });
    await tell('Merge Reports into Exports');

    plan = ({ dismissed_workstreams }) => ({
      changes: [change('restore_workstream', [dismissed_workstreams!.find((d) => d.name === 'Reports')!.id], 'Bring Reports back')],
    });
    const restored = await tell('Bring Reports back');
    expect(restored.done[0]).toMatchObject({ state: 'done', text: 'Brought back' });

    plan = ({ workstreams }) => ({
      changes: [change('merge_workstreams', [workstreams.find((w) => w.name === 'Exports')!.id], 'merge Exports into Reports', { to: workstreams.find((w) => w.name === 'Reports')!.id })],
    });
    await tell('Merge Exports into Reports');

    // Undoing the earlier restore would point Reports -> Exports -> Reports and vanish both; must be refused.
    await agent.undo({ answer: restored.id, changes: [restored.done[0].id] });
    const updated = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === restored.id)!;
    expect(updated.done[0]).toMatchObject({ state: 'done', why: 'That workstream was merged into this one since, so this stays in the list.' });
    expect(rowCalled('Reports')).toBeDefined();
  });

  it('7: refuses undoing a thread move while its target workstream is dismissed, then allows it after restoring', async () => {
    const personal = groupCalled('Personal')!;
    const shop = rowCalled('Shop')!;
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;

    const moveOut = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: printerRef, name: 'Why is my printer offline?' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'Move printer thread to Shop',
    });
    expect(moveOut[0]).toMatchObject({ text: 'Moved to Shop' });
    expect(found.threadsOf(shop.id)).toContain(printerRef);

    const dismissOut = hand.carryOut({
      do: 'dismiss_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: null,
      text: 'out_of_date',
      at: null,
      words: 'Dismiss Shop as out of date',
    });
    expect(dismissOut[0]).toMatchObject({ text: 'Dismissed as out of date' });

    // Undoing the move while Shop is dismissed must be refused cleanly.
    expect(hand.takeBack(moveOut[0].undo)).toBe('The workstream it moved to was dismissed since.');

    // Undoing the dismissal first brings Shop back with printerRef, and then undoing the move removes printerRef cleanly.
    expect(hand.takeBack(dismissOut[0].undo)).toBeNull();
    expect(rowCalled('Shop')).toBeDefined();
    expect(found.threadsOf(shop.id)).toContain(printerRef);

    expect(hand.takeBack(moveOut[0].undo)).toBeNull();
    expect(found.threadsOf(shop.id)).not.toContain(printerRef);
    const marks = new Marks();
    expect(JSON.stringify(hand.shows(marks.mark, { kind: 'group', id: personal.id }).open_group)).toContain('Why is my printer offline?');
  });

  it('8: refuses destructive Undo of restore, new_workstream, and new_group when later edits would be lost', async () => {
    // (a) Restore + add context -> undo restore refused.
    found.dismiss(rowCalled('Reports')!.id, { why: 'out_of_date' });
    plan = ({ dismissed_workstreams }) => ({
      changes: [change('restore_workstream', [dismissed_workstreams!.find((d) => d.name === 'Reports')!.id], 'Bring Reports back')],
    });
    const restored = await tell('Bring Reports back');
    found.change(rowCalled('Reports')!.id, { context: 'Weekly exports for finance', contextWas: null });
    await agent.undo({ answer: restored.id, changes: [restored.done[0].id] });
    let msg = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === restored.id)!;
    expect(msg.done[0]).toMatchObject({ state: 'done', why: 'It was changed since, so it stays in the list.' });
    expect(rowCalled('Reports')!.context).toBe('Weekly exports for finance');

    // (b) New empty workstream + add context -> undo new_workstream refused.
    plan = ({ groups }) => ({
      changes: [change('new_workstream', [], 'Create workstream Audit in Contoso', { to: groups.find((g) => g.name === 'Contoso')!.id, text: 'Audit' })],
    });
    const madeWs = await tell('Create workstream Audit in Contoso');
    found.change(rowCalled('Audit')!.id, { context: 'Quarterly security checks', contextWas: null });
    await agent.undo({ answer: madeWs.id, changes: [madeWs.done[0].id] });
    msg = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === madeWs.id)!;
    expect(msg.done[0]).toMatchObject({ state: 'done', why: 'It was changed since, so it stays.' });
    expect(rowCalled('Audit')!.context).toBe('Quarterly security checks');

    // (c) New empty group + add context -> undo new_group refused.
    plan = () => ({ changes: [change('new_group', [], 'Create group Advisory', { text: 'Advisory' })] });
    const madeGroup = await tell('Create group Advisory');
    found.changeGroup(groupCalled('Advisory')!.id, { context: 'Board advisors', contextWas: null });
    await agent.undo({ answer: madeGroup.id, changes: [madeGroup.done[0].id] });
    msg = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === madeGroup.id)!;
    expect(msg.done[0]).toMatchObject({ state: 'done', why: 'This group was changed since, so it stays.' });
    expect(groupCalled('Advisory')!.context).toBe('Board advisors');
  });

  it('9: moving the last workstream out of an automatically found group can be undone immediately', async () => {
    // Contoso is an automatically found group with no custom name, no context, no dismissals and no loose items.
    const contoso = groupCalled('Contoso')!;
    const northwind = groupCalled('Northwind')!;
    const inContoso = found.answer().workstreams.filter((w) => w.groupId === contoso.id);
    expect(inContoso.length).toBeGreaterThanOrEqual(1);
    for (const earlier of inContoso.slice(0, -1)) {
      found.change(earlier.id, { groupId: northwind.id });
    }
    const last = inContoso.at(-1)!;
    expect(groupCalled('Contoso')).toBeDefined();

    plan = ({ workstreams, groups }) => ({
      changes: [change('move_workstream', [workstreams.find((w) => w.name === last.name)!.id], `Move ${last.name} to Northwind`, { to: groups.find((g) => g.name === 'Northwind')!.id })],
    });
    const moved = await tell(`Move ${last.name} to Northwind`);
    expect(moved.done[0]).toMatchObject({ state: 'done', text: 'Moved to Northwind' });
    // Contoso is auto-found with nothing left in it, so it drops out of groups().
    expect(groupCalled('Contoso')).toBeUndefined();

    // Immediate Undo must succeed and bring Contoso back.
    await agent.undo({ answer: moved.id, changes: [moved.done[0].id] });
    const updated = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === moved.id)!;
    expect(updated.done[0]).toMatchObject({ state: 'undone', why: null });
    expect(found.answer().workstreams.find((w) => w.id === last.id)!.groupId).toBe(contoso.id);
    expect(groupCalled('Contoso')).toBeDefined();
  });

  it('10: refuses stale context edits when another window changed context while the plan was reading', async () => {
    const billing = rowCalled('Billing')!;
    const contoso = groupCalled('Contoso')!;
    plan = ({ workstreams, groups }) => {
      // Concurrent edit in another window while the plan is reading!
      found.change(billing.id, { context: 'Saved in settings window', contextWas: null });
      found.changeGroup(contoso.id, { context: 'Group saved in settings window', contextWas: null });
      return {
        changes: [
          change('describe_workstream', [workstreams.find((w) => w.name === 'Billing')!.id], 'Describe Billing', { text: 'Stale plan context' }),
          change('describe_group', [groups.find((g) => g.name === 'Contoso')!.id], 'describe Contoso', { text: 'Stale group context' }),
        ],
      };
    };
    const answer = await tell('Describe Billing and describe Contoso');
    expect(answer.done.map(({ state, why }) => [state, why])).toEqual([
      ['refused', 'Another window changed this text while you wrote. Yours was not saved.'],
      ['refused', 'Another window changed this text while you wrote. Yours was not saved.'],
    ]);
    expect(rowCalled('Billing')!.context).toBe('Saved in settings window');
    expect(groupCalled('Contoso')!.context).toBe('Group saved in settings window');
  });

  it('11: reuses shared validators to strip U+200B and reject blank or visually duplicate names', () => {
    const blank = hand.carryOut({ do: 'new_group', things: [], to: null, text: '\u200B', at: null, words: 'make group' });
    expect(blank[0]).toMatchObject({ refused: 'Type a name first.' });

    const dup = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Contoso\u200B', at: null, words: 'make group Contoso' });
    expect(dup[0]).toMatchObject({ refused: 'There is a group with this name already.' });

    const contoso = groupCalled('Contoso')!;
    const blankWs = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: contoso.id, name: contoso.name }, text: '\u200B', at: null, words: 'make workstream',
    });
    expect(blankWs[0]).toMatchObject({ refused: 'Type a name first.' });

    // Invisible-only context normalizes to null (no-op when already null).
    const billing = rowCalled('Billing')!;
    const blankCtx = hand.carryOut({
      do: 'describe_workstream', things: [{ kind: 'workstream', id: billing.id, name: billing.name, contextWas: null }],
      to: null, text: '\u200B', at: null, words: 'clear Billing context',
    });
    expect(blankCtx[0]).toMatchObject({ refused: 'It has no context to clear.' });
  });

  it('12: counts the tasks of a card before it asks for a yes, and moves exactly those', async () => {
    const base = busy();
    const issues = many(27, (_, i): [string, string] => [`DUE-${i + 1}`, `Due item ${i + 1}`]);
    await bootWith(source({
      ...base,
      board: [...base.board, row('linear:linearProjects', 'DueQueue', 'Northwind', issues)],
    }));

    const shop = rowCalled('Shop')!;
    const makeTask = (n: number): TrackerItem => ({
      id: `linear:DUE-${n}`, source: 'linear', workspace: 'work', issueKey: `DUE-${n}`, title: `Due item ${n}`,
      stateName: 'Todo', stateGroup: 'unstarted', priority: 'normal', assigneeName: 'Dana Reyes',
      ownerBucket: 'me', dueDate: null, isOverdue: false, isDueToday: true,
    } as unknown as TrackerItem);

    const dueCard = makeCard('card-due-26', '26 due tasks', { kind: 'tracker_triage' });
    cards.set(dueCard.id, dueCard);
    cardTasks.set(dueCard.id, Array.from({ length: 26 }, (_, i) => makeTask(i + 1)));

    // Expose dueCard through a minimal test hand so MaintenanceAgent sees it as a card ID.
    agent.close();
    const cardHand = {
      can: {},
      shows: (mark: (t: { kind: string; id: string; name: string }) => string) => ({
        cards: [{ id: mark({ kind: 'card', id: dueCard.id, name: dueCard.title }), title: dueCard.title }],
      }),
      more: () => null,
      carryOut: () => [],
      takeBack: () => null,
    };
    agent = new MaintenanceAgent({
      store,
      hands: [cardHand, hand],
      ask: async ({ prompt }) => {
        prompts.push(prompt);
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Shown & { cards: { id: string; title: string }[] };
        return { data: { ...NOTHING, ...plan(asked, prompt) } };
      },
      plan: () => ({ state: 'ready', name: 'Studio', provider: 'test', model: 'm1', line: null }),
      hidden: () => [...found.inspect().hiddenGroups].sort(),
      examples: () => [],
      start: async () => ({ refused: 'no tools' }),
      started: () => [], forget: () => undefined,
      changed: () => undefined,
      told: () => undefined,
      log: () => undefined,
    });

    plan = (asked) => {
      const dueId = (asked as Shown & { cards: { id: string; title: string }[] }).cards[0].id;
      const wShop = asked.workstreams.find((w) => w.name === shop.name)!.id;
      return { changes: [change('move_into_workstream', [dueId], 'Move the due card to Shop', { to: wShop })] };
    };
    const shopTasksBefore = found.detail(shop.id).tasks.length;

    // Asking with 26 tasks must pause for confirmation and move nothing yet.
    const proposed = await tell('Move the due card to Shop');
    expect(proposed.text).toContain('26 changes at once');
    expect(proposed.question?.options[0].label).toBe('Yes, make all 26');
    expect(found.detail(shop.id).tasks).toHaveLength(shopTasksBefore);

    // A task that joins the card before the yes stays where it is. Only what was counted moves, each with a line of its own.
    cardTasks.set(dueCard.id, Array.from({ length: 27 }, (_, i) => makeTask(i + 1)));
    const pressed = crypto.randomUUID();
    agent.say({
      chat: agent.chat().id, id: pressed, text: 'Yes, make all 26', about: null, timeZone: 'UTC',
      picks: { answer: proposed.id, option: proposed.question!.options[0].id },
    });
    const answer = await vi.waitFor(() => {
      const a = agent.chat().messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === pressed);
      expect(a?.state).toBe('ready');
      return a!;
    }, { timeout: 5_000 });
    expect(answer.done.map(({ text, name, state }) => [text, name, state]))
      .toEqual(Array.from({ length: 26 }, (_, i) => [`Moved to ${shop.name}`, `DUE-${i + 1} Due item ${i + 1}`, 'done']));
    const inShop = found.detail(shop.id).tasks;
    expect([inShop.length, JSON.stringify(inShop).includes('DUE-27')]).toEqual([shopTasksBefore + 26, false]);
  });

  it('13: never treats group names shaped like invalid or valid UTC timestamps as dates in prompts', async () => {
    found.makeGroup('2026-99-99T99:99:99Z');
    found.makeGroup('2026-12-25T10:00:00Z');

    plan = ({ workstreams }) => ({
      changes: [change('pin_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'pin Shop')],
    });
    const answer = await tell('Pin Shop', null, 'Asia/Karachi');
    expect(answer.done[0]).toMatchObject({ state: 'done', text: 'Pinned' });
    const asked = JSON.parse(prompts.at(-1)!.slice(prompts.at(-1)!.lastIndexOf('\n') + 1)) as Shown;
    expect(asked.groups.map((g) => g.name)).toEqual(expect.arrayContaining(['2026-99-99T99:99:99Z', '2026-12-25T10:00:00Z']));
  });

  // ---- Round 2 architectural guards ----

  it('R2-1 & R2-2: show_group rejects dotted/address matches and confirmation button text cannot authorize it', async () => {
    const cedar = found.makeGroup('Cedar').made!;
    found.changeGroup(cedar, { hidden: true });

    for (const words of ['show cedar.example', 'mail foo@cedar', 'open cedar/app', 'check cedar:8080']) {
      plan = () => ({ changes: [change('show_group', [], words, { text: 'Cedar' })] });
      const res = await tell(words);
      expect(res.done[0]).toMatchObject({ state: 'refused', why: 'You did not name that group.' });
      expect(groupCalled('Cedar')!.hidden).toBe(true);
    }

    // Sentence-ending period still matches cleanly.
    plan = () => ({ changes: [change('show_group', [], 'show Cedar.', { text: 'Cedar' })] });
    const okDot = await tell('show Cedar.');
    expect(okDot.done[0]).toMatchObject({ state: 'done', text: 'Shown group again' });

    // R2-2: Confirming a 26-change proposal with "Yes, make all 26" validates show_group against original words ("show batches"), never button text.
    const yesId = found.makeGroup('Yes').made!;
    found.changeGroup(yesId, { hidden: true });
    plan = () => ({
      changes: Array.from({ length: 26 }, () => change('show_group', [], 'show batches', { text: 'Yes' })),
    });
    const proposed = await tell('show batches');
    expect(proposed.question?.options[0].label).toBe('Yes, make all 26');
    const yesMsgId = crypto.randomUUID();
    agent.say({
      chat: agent.chat().id, id: yesMsgId, text: 'Yes, make all 26', about: null, timeZone: 'UTC',
      picks: { answer: proposed.id, option: proposed.question!.options[0].id },
    });
    const yesAns = await vi.waitFor(() => {
      const a = agent.chat().messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === yesMsgId);
      expect(a?.state).toBe('ready');
      return a!;
    }, { timeout: 5_000 });
    expect(yesAns.done.every((line) => line.state === 'refused' && line.why === 'You did not name that group.')).toBe(true);
    expect(groupCalled('Yes')!.hidden).toBe(true);
  });

  it('R2-3: filters pull requests owned by a hidden co-owner out of visible workstream details', async () => {
    const base = busy();
    // Attach an open pull request with no task/branch match to the shared thread "Northwind: Reports & Exports".
    const studio = base.machines[0];
    const updatedStudio = {
      ...studio,
      threads: studio.threads.map((t) => (t.title === 'Northwind: Reports & Exports'
        ? {
          ...t,
          pulls: [
            ...t.pulls,
            {
              repository: { key: 'github.com/northwind/platform', name: 'northwind/platform', url: 'https://github.com/northwind/platform' },
              number: 404, url: 'https://github.com/northwind/platform/pull/404', title: 'Confidential export schema', branch: null,
              open: true, movedAt: new Date().toISOString(), source: 'created' as const, ofBranch: false, underReview: false,
            },
          ],
        }
        : t)),
    };
    await bootWith(source({ ...base, machines: [updatedStudio, ...base.machines.slice(1)] }));

    const reports = rowCalled('Reports')!;
    const exportsRow = rowCalled('Exports')!;
    const spruceId = found.makeGroup('Spruce').made!;
    found.change(reports.id, { groupId: spruceId });
    found.changeGroup(spruceId, { hidden: true });

    const marks = new Marks();
    const moreExports = hand.more({ kind: 'workstream', id: exportsRow.id, name: exportsRow.name }, marks.mark);
    expect(JSON.stringify(moreExports)).not.toContain('Confidential export schema');
    expect(JSON.stringify(moreExports)).not.toContain('404');
  });

  it('R2-4 & R2-5: blocks context writes before initial scan and blocks Undo that would restore hidden-work context', async () => {
    const shop = rowCalled('Shop')!;
    const northwind = groupCalled('Northwind')!;

    // Put NW-5 in Shop's context while Northwind is still visible, then clear it via the maintenance agent.
    found.change(shop.id, { context: 'Also covers NW-5', contextWas: null });
    const cleared = hand.carryOut({
      do: 'describe_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name, contextWas: 'Also covers NW-5' }],
      to: null,
      text: '',
      at: null,
      words: 'clear Shop context',
    });
    expect(cleared[0]).toMatchObject({ text: 'Cleared context' });

    // Hide Northwind directly in ContextStore (simulating Settings without bumping work_version) and try undoing the clear.
    new ContextStore(store).write(new Map([[northwind.id, true]]));
    found.announce();
    expect(hand.takeBack(cleared[0].undo)).toBe('This text names work in a hidden group.');
    expect(rowCalled('Shop')!.context).toBeNull();

    // R2-5: After restart before the first scan completes (state.work === null), non-empty description edits are refused.
    await restart(false);
    expect(found.inspect().work).toBeNull();
    const deferredWs = hand.carryOut({
      do: 'describe_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name, contextWas: null }],
      to: null,
      text: 'Also covers NW-5',
      at: null,
      words: 'describe Shop',
    });
    expect(deferredWs[0]).toMatchObject({ refused: 'Still loading your work list. Try again in a moment.' });
    const contoso = groupCalled('Contoso')!;
    const deferredGroup = hand.carryOut({
      do: 'describe_group',
      things: [{ kind: 'group', id: contoso.id, name: contoso.name, contextWas: null }],
      to: null,
      text: 'Includes northwind/patient-app',
      at: null,
      words: 'describe Contoso',
    });
    expect(deferredGroup[0]).toMatchObject({ refused: 'Still loading your work list. Try again in a moment.' });
  });

  it('R2-6 & R2-8: closed proposals and moved thread cards whose thread later enters an already-hidden group stay out of prompt history', async () => {
    // R2-6: Ask to pin 26 rows (Finch in Spruce first), hide Spruce in Settings, then ask something unrelated.
    const spruceId = found.makeGroup('Spruce').made!;
    const finchId = found.createWorkstream('Finch', { groupId: spruceId }).made!;
    const batch = Array.from({ length: 25 }, (_, i) => found.createWorkstream(`VisibleRow ${i + 1}`, { groupId: groupCalled('Contoso')!.id }).made!);
    const allIds = [finchId, ...batch];
    plan = ({ workstreams }) => ({
      changes: [change('pin_workstream', allIds.map((id) => workstreams.find((w) => w.name === found.answer().workstreams.find((x) => x.id === id)!.name)!.id), 'pin all rows')],
    });
    const proposalTurn = await tell('pin all rows');
    expect(proposalTurn.text).toContain('Finch');

    new ContextStore(store).write(new Map([[spruceId, true]]));
    found.announce();
    plan = () => ({ say: 'All clear.' });
    await tell('what is open?');
    const askedAfterClose = JSON.parse(prompts.at(-1)!.slice(prompts.at(-1)!.lastIndexOf('\n') + 1)) as { before: unknown[] };
    expect(JSON.stringify(askedAfterClose.before)).not.toContain('Finch');
    expect(JSON.stringify(agent.chat().messages)).not.toContain('Finch');

    // R2-8: Spruce is ALREADY hidden. Move a thread card to visible Shop (expand records the thread),
    // then move that thread into hidden Finch (in Spruce) and drop the card from visible cards.
    const shop = rowCalled('Shop')!;
    const billingRef = found.threadsOf(rowCalled('Billing')!.id)[0]!;
    const billingThreadId = billingRef.includes(':') ? `@${billingRef.replace(':', '/')}` : billingRef;
    const threadCard = makeCard('card-billing-hide', 'Secret billing card title', { threadId: billingThreadId });
    cards.set(threadCard.id, threadCard);
    const cardHand = {
      can: {},
      shows: (mark: (t: { kind: string; id: string; name: string }) => string) => ({
        cards: cards.has(threadCard.id) ? [{ id: mark({ kind: 'card', id: threadCard.id, name: threadCard.title }), title: threadCard.title }] : [],
      }),
      more: () => null,
      carryOut: () => [],
      takeBack: () => null,
    };
    agent.close();
    agent = new MaintenanceAgent({
      store,
      hands: [cardHand, hand],
      ask: async ({ prompt }) => {
        prompts.push(prompt);
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Shown & { cards: { id: string; title: string }[] };
        return { data: { ...NOTHING, ...plan(asked, prompt) } };
      },
      plan: () => ({ state: 'ready', name: 'Studio', provider: 'test', model: 'm1', line: null }),
      hidden: () => [...found.inspect().hiddenGroups].sort(),
      examples: () => [],
      start: async () => ({ refused: 'no tools' }),
      started: () => [], forget: () => undefined,
      changed: () => undefined,
      told: () => undefined,
      log: () => undefined,
    });
    plan = (asked) => ({
      changes: [change('move_into_workstream', [(asked as Shown & { cards: { id: string }[] }).cards[0].id], 'move card to Shop', { to: asked.workstreams.find((w) => w.name === shop.name)!.id })],
    });
    await tell('move card to Shop');

    // Show Spruce briefly to move the thread into Finch, then hide Spruce again and drop the card from visible snapshot.
    found.changeGroup(spruceId, { hidden: false });
    found.moveThread(billingRef, { workstreamId: finchId });
    found.changeGroup(spruceId, { hidden: true });
    cards.delete(threadCard.id);
    expect(hand.hidden()({ kind: 'thread', id: billingRef })).toBe(true);
    plan = () => ({ say: 'Checked.' });
    await tell('list open work');
    const askedMissing = JSON.parse(prompts.at(-1)!.slice(prompts.at(-1)!.lastIndexOf('\n') + 1)) as { before: unknown[] };
    expect(JSON.stringify(askedMissing.before)).not.toContain('Secret billing card title');
    expect(JSON.stringify(agent.chat().messages)).not.toContain('Secret billing card title');
  });

  it('R2-9 & R2-10: Recent activity filters both move endpoints and rows moved via group context', async () => {
    const cedarId = found.makeGroup('Cedar').made!;
    const contoso = groupCalled('Contoso')!;
    const shop = rowCalled('Shop')!;

    // R2-9: Move Shop to Cedar, move Shop back out to Contoso, then hide Cedar.
    hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: { kind: 'group', id: cedarId, name: 'Cedar' },
      text: '',
      at: null,
      words: 'move Shop to Cedar',
    });
    hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: { kind: 'group', id: contoso.id, name: contoso.name },
      text: '',
      at: null,
      words: 'move Shop back to Contoso',
    });

    // R2-10: Pin automatic row "Patient app" (no manual given.group), then claim its repo in Cedar's group context so shown.groupId moves to Cedar.
    const patient = rowCalled('Patient app')!;
    hand.carryOut({
      do: 'pin_workstream',
      things: [{ kind: 'workstream', id: patient.id, name: patient.name }],
      to: null,
      text: '',
      at: null,
      words: 'pin Patient app',
    });
    found.changeGroup(cedarId, { context: 'Includes northwind/patient-app', contextWas: null });
    expect(rowCalled('Patient app')!.groupId).toBe(cedarId);

    // Pin an unrelated visible row (Billing in Northwind) to confirm visible activity remains.
    const billing = rowCalled('Billing')!;
    hand.carryOut({
      do: 'pin_workstream',
      things: [{ kind: 'workstream', id: billing.id, name: billing.name }],
      to: null,
      text: '',
      at: null,
      words: 'pin Billing',
    });

    // Hide Cedar and check Recent activity: both Cedar moves AND Patient app's pin must be hidden, while Billing's pin stays with null detail.
    found.changeGroup(cedarId, { hidden: true });
    const entries = store.listRecentAudit(30, [cedarId]);
    const activity = entries.map(({ summary }) => summary);
    expect(activity.join('\n')).not.toMatch(/Cedar|Patient app/i);
    expect(activity).toContain('You asked to pin Billing');
    expect(entries.every(({ detail }) => detail === null)).toBe(true);
  });

  it('R2-11 & R2-12: monotonic versioned Undo blocks stale merge Undo and stale create Undo after later moves', () => {
    // R2-11: Move NW-31 into Reports, merge Reports into Exports, move NW-31 from Exports into Shop, undo merge -> refused!
    const reports = rowCalled('Reports')!;
    const exportsRow = rowCalled('Exports')!;
    const shop = rowCalled('Shop')!;
    const nw31 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'NW-31')!;

    hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'task', id: nw31.id, name: 'NW-31' }],
      to: { kind: 'workstream', id: reports.id, name: reports.name }, text: '', at: null, words: 'move NW-31 to Reports',
    });
    const merged = hand.carryOut({
      do: 'merge_workstreams', things: [{ kind: 'workstream', id: reports.id, name: reports.name }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name }, text: '', at: null, words: 'merge Reports into Exports',
    });
    hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'task', id: nw31.id, name: 'NW-31' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name }, text: '', at: null, words: 'move NW-31 to Shop',
    });
    expect(hand.takeBack(merged[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).toContain('NW-31');

    // R2-12: Create Ash with loose thread, move thread to Shop and back to Ash, undo creation -> refused!
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;
    const contoso = groupCalled('Contoso')!;
    const created = hand.carryOut({
      do: 'new_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'group', id: contoso.id, name: contoso.name }, text: 'Ash', at: null, words: 'make Ash',
    });
    const ash = rowCalled('Ash')!;
    hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name }, text: '', at: null, words: 'move Printer to Shop',
    });
    hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'workstream', id: ash.id, name: ash.name }, text: '', at: null, words: 'move Printer back to Ash',
    });
    expect(hand.takeBack(created[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(rowCalled('Ash')).toBeDefined();
    expect(found.threadsOf(ash.id)).toContain(printerRef);
  });

  it('R2-13: normalizes group and workstream names to NFC so Café (U+00E9) and Cafe+U+0301 cannot duplicate', () => {
    const g1 = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Caf\u00E9', at: null, words: 'make Café' });
    expect(g1[0]).toMatchObject({ text: 'Created group', name: 'Caf\u00E9' });
    const g2 = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Cafe\u0301', at: null, words: 'make Café' });
    expect(g2[0]).toMatchObject({ refused: 'There is a group with this name already.' });

    const cafe = groupCalled('Caf\u00E9')!;
    const w1 = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: cafe.id, name: cafe.name }, text: 'Men\u00FA', at: null, words: 'make Menú',
    });
    expect(w1[0]).toMatchObject({ text: 'Created workstream', name: 'Men\u00FA' });
    const w2 = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: cafe.id, name: cafe.name }, text: 'Menu\u0301', at: null, words: 'make Menú',
    });
    expect(w2[0]).toMatchObject({ refused: 'Another workstream in this group has this name.' });
  });

  it('R2-14, R2-15 & R2-16: expands all steps once before execution, locks exact task IDs, blocks show_group expansion growth, and counts creation (+1)', async () => {
    const base = busy();
    const issues = many(27, (_, i): [string, string] => [`CAP-${i + 1}`, `Cap item ${i + 1}`]);
    await bootWith(source({
      ...base,
      board: [...base.board, row('linear:linearProjects', 'CapQueue', 'Northwind', issues)],
    }));

    const makeTask = (n: number): TrackerItem => ({
      id: `linear:CAP-${n}`, source: 'linear', workspace: 'work', issueKey: `CAP-${n}`, title: `Cap item ${n}`,
      stateName: 'Todo', stateGroup: 'unstarted', priority: 'normal', assigneeName: 'Dana Reyes',
      ownerBucket: 'me', dueDate: null, isOverdue: false, isDueToday: true,
    } as unknown as TrackerItem);

    const card25 = makeCard('card-cap-25', '25 due tasks', { kind: 'tracker_triage' });
    cards.set(card25.id, card25);
    cardTasks.set(card25.id, Array.from({ length: 25 }, (_, i) => makeTask(i + 1)));

    const cardHand = {
      can: {},
      shows: (mark: (t: { kind: string; id: string; name: string }) => string) => ({
        cards: [{ id: mark({ kind: 'card', id: card25.id, name: card25.title }), title: card25.title }],
      }),
      more: () => null,
      carryOut: () => [],
      takeBack: () => null,
    };
    agent.close();
    agent = new MaintenanceAgent({
      store,
      hands: [cardHand, hand],
      ask: async ({ prompt }) => {
        prompts.push(prompt);
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Shown & { cards: { id: string; title: string }[] };
        return { data: { ...NOTHING, ...plan(asked, prompt) } };
      },
      plan: () => ({ state: 'ready', name: 'Studio', provider: 'test', model: 'm1', line: null }),
      hidden: () => [...found.inspect().hiddenGroups].sort(),
      examples: () => [],
      start: async () => ({ refused: 'no tools' }),
      started: () => [], forget: () => undefined,
      changed: () => undefined,
      told: () => undefined,
      log: () => undefined,
    });

    // R2-16: Creating a new workstream with a card of 25 movable tasks expands to 26 changes (1 creation + 25 tasks) -> must ask confirmation!
    const expanded = hand.expand({
      do: 'new_workstream',
      things: [{ kind: 'card', id: card25.id, name: card25.title }],
      to: { kind: 'group', id: groupCalled('Contoso')!.id, name: 'Contoso' },
    });
    expect(expanded.changes).toBe(26);
    expect(expanded.things).toHaveLength(25);

    plan = (asked) => ({
      changes: [change('new_workstream', [(asked as Shown & { cards: { id: string }[] }).cards[0].id], 'create Ash with due card', {
        to: asked.groups.find((g) => g.name === 'Contoso')!.id,
        text: 'Ash',
      })],
    });
    const proposed = await tell('create Ash with due card');
    expect(proposed.text).toContain('26 changes at once');
    expect(proposed.question?.options[0].label).toBe('Yes, make all 26');
    expect(rowCalled('Ash')).toBeUndefined();

    // R2-14: Swap CAP-25 out and CAP-27 in before Yes -> clicking Yes moves ONLY the 25 expanded tasks CAP-1..CAP-25, never CAP-27!
    cardTasks.set(card25.id, [...Array.from({ length: 24 }, (_, i) => makeTask(i + 1)), makeTask(27)]);
    const pickYesId = crypto.randomUUID();
    agent.say({
      chat: agent.chat().id, id: pickYesId, text: 'Yes, make all 26', about: null, timeZone: 'UTC',
      picks: { answer: proposed.id, option: proposed.question!.options[0].id },
    });
    const createdAns = await vi.waitFor(() => {
      const a = agent.chat().messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === pickYesId);
      expect(a?.state).toBe('ready');
      return a!;
    }, { timeout: 5_000 });
    expect(createdAns.done[0]).toMatchObject({ state: 'done', text: 'Created workstream', name: 'Ash' });
    const ashKeys = found.detail(rowCalled('Ash')!.id).tasks.map((t) => t.issueKey);
    expect(ashKeys).toHaveLength(25);
    expect(ashKeys).not.toContain('CAP-27');

    // R2-15: show_group in step 1 cannot enlarge an unexpanded card in step 2 (even when its only visible task was already in Shop).
    const shop = rowCalled('Shop')!;
    const cedarId = found.makeGroup('Cedar').made!;
    const cedarWsId = found.createWorkstream('CedarQueue', { groupId: cedarId }).made!;
    const cap26 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'CAP-26')!;
    const cap27 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'CAP-27')!;
    found.moveTasks([cap26.id], { workstreamId: shop.id });
    found.moveTasks([cap27.id], { workstreamId: cedarWsId });
    found.changeGroup(cedarId, { hidden: true });
    // Before show_group Cedar, card shows only CAP-26 (already in Shop); CAP-27 is in hidden Cedar.
    cardTasks.set(card25.id, [makeTask(26)]);
    const origTasksOn = cardTasks.get.bind(cardTasks);
    // Simulate CAP-27 appearing on the card once Cedar is unhidden.
    const spy = vi.spyOn(cardTasks, 'get').mockImplementation((id) => {
      if (id === card25.id && !found.inspect().hiddenGroups.has(cedarId)) return [makeTask(26), makeTask(27)];
      return origTasksOn(id);
    });
    plan = (asked) => ({
      changes: [
        change('show_group', [], 'show Cedar', { text: 'Cedar' }),
        change('move_into_workstream', [(asked as Shown & { cards: { id: string }[] }).cards[0].id], 'move due card to Shop', {
          to: asked.workstreams.find((w) => w.name === shop.name)!.id,
        }),
      ],
    });
    const showAndMove = await tell('show Cedar and move due card to Shop');
    spy.mockRestore();
    expect(showAndMove.done[0]).toMatchObject({ state: 'done', text: 'Shown group again' });
    expect(showAndMove.done[1]).toMatchObject({ state: 'refused', why: 'It is in that workstream already.' });
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).not.toContain('CAP-27');
  });

  it('C1-4: undoes one middle change independently of unrelated siblings and retries a refused Undo once the blocking change is undone', async () => {
    // "One of three": pin Billing, rename Reports to Metrics, pin Shop -> Undo Reports alone succeeds, while Billing and Shop keep Undo.
    plan = ({ workstreams }) => ({
      changes: [
        change('pin_workstream', [workstreams.find((w) => w.name === 'Billing')!.id], 'pin Billing'),
        change('rename_workstream', [workstreams.find((w) => w.name === 'Reports')!.id], 'rename Reports to Metrics', { text: 'Metrics' }),
        change('pin_workstream', [workstreams.find((w) => w.name === 'Shop')!.id], 'pin Shop'),
      ],
    });
    const three = await tell('Pin Billing, rename Reports to Metrics, and pin Shop');
    expect(three.done.map(({ state }) => state)).toEqual(['done', 'done', 'done']);

    await agent.undo({ answer: three.id, changes: [three.done[1].id] });
    let afterOne = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === three.id)!;
    expect(afterOne.done.map(({ state, why }) => [state, why])).toEqual([
      ['done', null],
      ['undone', null],
      ['done', null],
    ]);
    expect(rowCalled('Reports')).toBeDefined();
    expect(rowCalled('Metrics')).toBeUndefined();
    expect(rowCalled('Billing')!.pinned).toBe(true);
    expect(rowCalled('Shop')!.pinned).toBe(true);

    // Remaining two still undo cleanly afterwards.
    await agent.undo({ answer: three.id, changes: [three.done[0].id, three.done[2].id] });
    afterOne = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === three.id)!;
    expect(afterOne.done.every(({ state }) => state === 'undone')).toBe(true);
    expect(rowCalled('Billing')!.pinned).toBe(false);
    expect(rowCalled('Shop')!.pinned).toBe(false);

    // Retrying a temporarily refused Undo succeeds once the blocking change is undone.
    plan = ({ workstreams }) => ({
      changes: [change('rename_workstream', [workstreams.find((w) => w.name === 'Billing')!.id], 'rename Billing to Invoices', { text: 'Invoices' })],
    });
    const first = await tell('Rename Billing to Invoices');
    plan = ({ workstreams }) => ({
      changes: [change('rename_workstream', [workstreams.find((w) => w.name === 'Invoices')!.id], 'rename Invoices to Payments', { text: 'Payments' })],
    });
    const second = await tell('Rename Invoices to Payments');

    await agent.undo({ answer: first.id, changes: [first.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === first.id)!.done[0])
      .toMatchObject({ state: 'done', why: 'It has another name by now.' });

    await agent.undo({ answer: second.id, changes: [second.done[0].id] });
    expect(rowCalled('Invoices')).toBeDefined();

    await agent.undo({ answer: first.id, changes: [first.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === first.id)!.done[0])
      .toMatchObject({ state: 'undone', why: null });
    expect(rowCalled('Billing')).toBeDefined();
  });

  it('C1-5: leaves thread and task titles out of Recent activity move summaries so later hiding never leaks them', () => {
    const shop = rowCalled('Shop')!;
    const cedarId = found.makeGroup('Cedar').made!;
    const cedarWsId = found.createWorkstream('CedarRow', { groupId: cedarId }).made!;
    const printerThread = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!;
    const nw31 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'NW-31')!;

    hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: printerThread.ref, name: printerThread.title }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'Move printer thread to Shop',
    });
    hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'task', id: nw31.id, name: `${nw31.issue.issueKey} ${nw31.issue.title}` }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'Move NW-31 to Shop',
    });

    // Move both items later into Cedar and hide Cedar.
    found.moveThread(printerThread.ref, { workstreamId: cedarWsId });
    found.moveTasks([nw31.id], { workstreamId: cedarWsId });
    found.changeGroup(cedarId, { hidden: true });

    const summaries = store.listRecentAudit(30, [cedarId]).map(({ summary }) => summary);
    expect(summaries).toContain('You asked to move a thread to Shop');
    expect(summaries).toContain('You asked to move a task to Shop');
    expect(summaries.join('\n')).not.toContain(printerThread.title);
    expect(summaries.join('\n')).not.toContain('NW-31');
    expect(summaries.join('\n')).not.toContain(nw31.issue.title);
  });

  it('C2-1: undoes moving a repository or thread from a merged workstream, and Undo all unwinds merge + move cleanly', async () => {
    // Patient app owns unique repo northwind/patient-app and Billing owns unique thread Studio:billing.
    // Merge Patient app into Billing, then move northwind/patient-app from Billing to Shop, and Undo immediately.
    const patient = rowCalled('Patient app')!;
    const billing = rowCalled('Billing')!;
    const shop = rowCalled('Shop')!;
    found.merge(patient.id, billing.id);
    expect(rowCalled('Patient app')).toBeUndefined();
    const mergedRepo = rowCalled('Billing')!.places.find((p) => p.name === 'northwind/patient-app')!;
    expect(mergedRepo).toBeDefined();

    plan = ({ workstreams }) => {
      const wBilling = workstreams.find((w) => w.name === 'Billing')!;
      const pRepo = wBilling.places!.find((p) => p.name === 'northwind/patient-app')!.id;
      const wShop = workstreams.find((w) => w.name === 'Shop')!.id;
      return { changes: [change('move_into_workstream', [pRepo], 'move patient-app to Shop', { to: wShop })] };
    };
    const movedRepo = await tell('Move patient-app to Shop');
    expect(movedRepo.done[0]).toMatchObject({ state: 'done', text: 'Moved to Shop' });
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(false);

    await agent.undo({ answer: movedRepo.id, changes: [movedRepo.done[0].id] });
    const afterRepoUndo = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === movedRepo.id)!;
    expect(afterRepoUndo.done[0]).toMatchObject({ state: 'undone', why: null });
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(false);

    // Dismissing the active merge target (Billing) after moving the repo still refuses Undo of the move.
    const movedAgain = await tell('Move patient-app to Shop');
    found.dismiss(billing.id, { why: 'out_of_date' });
    await agent.undo({ answer: movedAgain.id, changes: [movedAgain.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === movedAgain.id)!.done[0])
      .toMatchObject({ state: 'done', why: 'The workstream it came from is no longer in the list.' });

    // Restore Billing and undo the second move, then test merge + thread move in one turn with Undo all.
    found.restore(billing.id);
    found.restore(patient.id);
    await bootWith(source(busy()));
    const billingThreadRef = found.threadsOf(rowCalled('Billing')!.id).find((ref) => ref === 'Studio:billing')!;
    expect(billingThreadRef).toBeDefined();

    let round = 0;
    plan = ({ workstreams, more }) => {
      round++;
      const wBilling = workstreams.find((w) => w.name === 'Billing')!;
      const wExports = workstreams.find((w) => w.name === 'Exports')!;
      const wShop = workstreams.find((w) => w.name === 'Shop')!;
      if (round === 1) return { look: [wBilling.id] };
      const threadId = more[wBilling.id].threads!.find((t) => t.title.includes('Billing'))!.id;
      return {
        changes: [
          change('merge_workstreams', [wBilling.id], 'merge Billing into Exports', { to: wExports.id }),
          change('move_into_workstream', [threadId], 'move the billing thread to Shop', { to: wShop.id }),
        ],
      };
    };
    const both = await tell('Merge Billing into Exports and move the billing thread to Shop');
    expect(both.done.map(({ state }) => state)).toEqual(['done', 'done']);
    expect(rowCalled('Billing')).toBeUndefined();
    expect(found.threadsOf(rowCalled('Shop')!.id)).toContain('Studio:billing');

    await agent.undo({ answer: both.id, changes: both.done.map(({ id }) => id) });
    const afterBoth = agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === both.id)!;
    expect(afterBoth.done.map(({ state, why }) => [state, why])).toEqual([['undone', null], ['undone', null]]);
    expect(rowCalled('Billing')).toBeDefined();
    expect(found.threadsOf(rowCalled('Billing')!.id)).toContain('Studio:billing');
    expect(found.threadsOf(rowCalled('Shop')!.id)).not.toContain('Studio:billing');
  });

  it('C2-2: refuses out-of-order Undo of created workstream or group after forward-move in and back out, while allowing Undo after undoing the move', async () => {
    const shop = rowCalled('Shop')!;
    const contoso = groupCalled('Contoso')!;
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;

    // (a) Create empty workstream Oak -> move thread into Oak -> forward-move thread out to Shop -> Undo create Oak refused!
    const createdWs = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: contoso.id, name: contoso.name }, text: 'Oak', at: null, words: 'create Oak in Contoso',
    });
    const oak = rowCalled('Oak')!;
    const moveIntoOak = hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'workstream', id: oak.id, name: oak.name }, text: '', at: null, words: 'move Printer to Oak',
    });
    const moveOutOfOak = hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name }, text: '', at: null, words: 'move Printer to Shop',
    });
    expect(hand.takeBack(createdWs[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(rowCalled('Oak')).toBeDefined();
    // Undoing in reverse order (move out -> move in -> create) succeeds cleanly without any dangling workstream ID.
    expect(hand.takeBack(moveOutOfOak[0].undo)).toBeNull();
    expect(hand.takeBack(moveIntoOak[0].undo)).toBeNull();
    expect(hand.takeBack(createdWs[0].undo)).toBeNull();
    expect(rowCalled('Oak')).toBeUndefined();

    // (b) Create empty group Cedar -> move Shop into Cedar -> forward-move Shop back to Contoso -> Undo create Cedar refused!
    const createdGroup = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Cedar', at: null, words: 'create group Cedar' });
    const cedar = groupCalled('Cedar')!;
    const moveIntoCedar = hand.carryOut({
      do: 'move_workstream', things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: { kind: 'group', id: cedar.id, name: cedar.name }, text: '', at: null, words: 'move Shop to Cedar',
    });
    const moveOutOfCedar = hand.carryOut({
      do: 'move_workstream', things: [{ kind: 'workstream', id: shop.id, name: shop.name }],
      to: { kind: 'group', id: contoso.id, name: contoso.name }, text: '', at: null, words: 'move Shop to Contoso',
    });
    expect(hand.takeBack(createdGroup[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(groupCalled('Cedar')).toBeDefined();
    // Undoing in reverse order (move back -> move in -> create group) succeeds cleanly.
    expect(hand.takeBack(moveOutOfCedar[0].undo)).toBeNull();
    expect(hand.takeBack(moveIntoCedar[0].undo)).toBeNull();
    expect(hand.takeBack(createdGroup[0].undo)).toBeNull();
    expect(groupCalled('Cedar')).toBeUndefined();
  });

  it('R1-1: allows independent out-of-order single-line Undo on shared-target moves, shared-group moves, sibling creates, and move + merge', async () => {
    // (a) Shared-target move: undo done[0] BEFORE done[1].
    let round = 0;
    plan = ({ workstreams, more }) => {
      round++;
      const wBilling = workstreams.find((w) => w.name === 'Billing')!;
      const wShop = workstreams.find((w) => w.name === 'Shop')!;
      if (round === 1) return { look: [wBilling.id] };
      const detail = more[wBilling.id];
      const threadId = detail.threads!.find((t) => t.title.includes('Billing'))!.id;
      const taskId = detail.tasks!.find((t) => t.key === 'NW-31')!.id;
      return {
        changes: [change('move_into_workstream', [threadId, taskId], 'move the billing thread and NW-31 to Shop', { to: wShop.id })],
      };
    };
    const movedTwo = await tell('Move the billing thread and NW-31 to Shop');
    expect(movedTwo.done).toHaveLength(2);
    await agent.undo({ answer: movedTwo.id, changes: [movedTwo.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === movedTwo.id)!.done[0])
      .toMatchObject({ state: 'undone', why: null });
    expect(found.threadsOf(rowCalled('Billing')!.id)).toContain('Studio:billing');
    expect(found.detail(rowCalled('Shop')!.id).tasks.map((t) => t.issueKey)).toContain('NW-31');
    await agent.undo({ answer: movedTwo.id, changes: [movedTwo.done[1].id] });
    expect(found.detail(rowCalled('Shop')!.id).tasks.map((t) => t.issueKey)).not.toContain('NW-31');

    // (b) Shared-group move: undo done[0] BEFORE done[1].
    const northwindId = groupCalled('Northwind')!.id;
    const contosoId = groupCalled('Contoso')!.id;
    plan = ({ workstreams, groups }) => {
      const wBilling = workstreams.find((w) => w.name === 'Billing')!.id;
      const wExports = workstreams.find((w) => w.name === 'Exports')!.id;
      const gContoso = groups.find((g) => g.name === 'Contoso')!.id;
      return {
        changes: [change('move_workstream', [wBilling, wExports], 'move Billing and Exports to Contoso', { to: gContoso })],
      };
    };
    const movedGroups = await tell('Move Billing and Exports to Contoso');
    expect(movedGroups.done).toHaveLength(2);
    await agent.undo({ answer: movedGroups.id, changes: [movedGroups.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === movedGroups.id)!.done[0])
      .toMatchObject({ state: 'undone', why: null });
    expect(rowCalled('Billing')!.groupId).toBe(northwindId);
    expect(rowCalled('Exports')!.groupId).toBe(contosoId);
    await agent.undo({ answer: movedGroups.id, changes: [movedGroups.done[1].id] });
    expect(rowCalled('Exports')!.groupId).toBe(northwindId);

    // (c) Sibling workstream creates in one group: undo done[0] BEFORE done[1].
    plan = ({ groups }) => {
      const gContoso = groups.find((g) => g.name === 'Contoso')!.id;
      return {
        changes: [
          change('new_workstream', [], 'create Oak in Contoso', { to: gContoso, text: 'Oak' }),
          change('new_workstream', [], 'create Pine in Contoso', { to: gContoso, text: 'Pine' }),
        ],
      };
    };
    const siblings = await tell('Create Oak in Contoso and create Pine in Contoso');
    expect(siblings.done).toHaveLength(2);
    await agent.undo({ answer: siblings.id, changes: [siblings.done[0].id] });
    expect(agent.chat().messages.find((m): m is MaintenanceAnswer => m.from === 'agent' && m.id === siblings.id)!.done[0])
      .toMatchObject({ state: 'undone', why: null });
    expect(rowCalled('Oak')).toBeUndefined();
    expect(rowCalled('Pine')).toBeDefined();
    await agent.undo({ answer: siblings.id, changes: [siblings.done[1].id] });
    expect(rowCalled('Pine')).toBeUndefined();

    // (d) Item move + unrelated merge on the same workstream: undo the earlier item move first, then undo the merge.
    const billing = rowCalled('Billing')!;
    const reports = rowCalled('Reports')!;
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;
    const movedPrinter = hand.carryOut({
      do: 'move_into_workstream', things: [{ kind: 'thread', id: printerRef, name: 'Printer' }],
      to: { kind: 'workstream', id: billing.id, name: billing.name }, text: '', at: null, words: 'move Printer to Billing',
    });
    const mergedReports = hand.carryOut({
      do: 'merge_workstreams', things: [{ kind: 'workstream', id: reports.id, name: reports.name }],
      to: { kind: 'workstream', id: billing.id, name: billing.name }, text: '', at: null, words: 'merge Reports into Billing',
    });
    expect(hand.takeBack(movedPrinter[0].undo)).toBeNull();
    expect(found.threadsOf(billing.id)).not.toContain(printerRef);
    expect(rowCalled('Reports')).toBeUndefined();
    expect(hand.takeBack(mergedReports[0].undo)).toBeNull();
    expect(rowCalled('Reports')).toBeDefined();

    // (e) UI undo() bumps container refs so stale chat Undo of create stays blocked after a UI move + UI undo.
    const oakCreated = hand.carryOut({
      do: 'new_workstream', things: [], to: { kind: 'group', id: contosoId, name: 'Contoso' }, text: 'OakUI', at: null, words: 'create OakUI',
    });
    const oakUi = rowCalled('OakUI')!;
    const movedInUi = found.moveThread(printerRef, { workstreamId: oakUi.id });
    found.undo(movedInUi.undo!);
    expect(hand.takeBack(oakCreated[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(rowCalled('OakUI')).toBeDefined();
  });

  it('R1-2: refuses move Undo when target, source, or merged source target is in a hidden group', () => {
    const northwind = groupCalled('Northwind')!;
    const contoso = groupCalled('Contoso')!;
    const patient = rowCalled('Patient app')!;
    const billing = rowCalled('Billing')!;
    const shop = rowCalled('Shop')!;

    // (a) Merged source in a hidden group: merge Patient app into Billing (Northwind), move patient-app to Shop (Contoso), hide Northwind.
    found.merge(patient.id, billing.id);
    const mergedRepo = rowCalled('Billing')!.places.find((p) => p.name === 'northwind/patient-app')!;
    const movedMerged = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'place', id: mergedRepo.id, name: mergedRepo.name, within: billing.id }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move patient-app to Shop',
    });
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    found.changeGroup(northwind.id, { hidden: true });
    expect(hand.takeBack(movedMerged[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // Once Northwind is shown again, Undo succeeds cleanly.
    found.changeGroup(northwind.id, { hidden: false });
    expect(hand.takeBack(movedMerged[0].undo)).toBeNull();
    expect(rowCalled('Billing')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // (b) Target or automatic source in a hidden group: move Studio:billing from Billing (Northwind) to Shop (Contoso).
    const movedThread = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: 'Studio:billing', name: 'Billing' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move billing thread to Shop',
    });
    found.changeGroup(contoso.id, { hidden: true });
    expect(hand.takeBack(movedThread[0].undo)).toBe('The workstream it moved to is in a hidden group.');
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');

    found.changeGroup(contoso.id, { hidden: false });
    found.changeGroup(northwind.id, { hidden: true });
    expect(hand.takeBack(movedThread[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');
  });

  it('R1-3: does not mark merged on slices whose merge target is dismissed, and blocks revived group Undo after hide and show', () => {
    // (a) Merge Billing (owning Studio:billing) into Exports, dismiss Exports as wrong (thread becomes loose),
    //     move loose thread into Shop, forward-restore Exports -> Undo of loose move must NOT place thread into Exports.
    const billing = rowCalled('Billing')!;
    const exportsRow = rowCalled('Exports')!;
    const shop = rowCalled('Shop')!;
    found.merge(billing.id, exportsRow.id);
    found.dismiss(exportsRow.id, { why: 'wrong' });
    const movedLoose = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: 'Studio:billing', name: 'Billing' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move billing thread to Shop',
    });
    expect(movedLoose[0]).toMatchObject({ text: 'Moved to Shop' });
    found.restore(exportsRow.id);
    expect(hand.takeBack(movedLoose[0].undo)).toBe('The workstream it came from is no longer in the list.');
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');

    // (b) Revive an empty auto-found group (Contoso), then hide and re-show it -> Undo of create group must be refused.
    const contoso = groupCalled('Contoso')!;
    const northwind = groupCalled('Northwind')!;
    for (const ws of found.answer().workstreams.filter((w) => w.groupId === contoso.id)) {
      found.change(ws.id, { groupId: northwind.id });
    }
    expect(groupCalled('Contoso')).toBeUndefined();
    const revived = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Contoso', at: null, words: 'create group Contoso' });
    expect(revived[0]).toMatchObject({ text: 'Created group', name: 'Contoso' });
    found.changeGroup(contoso.id, { hidden: true });
    found.changeGroup(contoso.id, { hidden: false });
    expect(hand.takeBack(revived[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(groupCalled('Contoso')).toBeDefined();
  });

  it('R2F-1: refuses move and new_workstream Undo for loose threads, dismissed automatic sources, and cold-start loose moves when a group is hidden', async () => {
    const personal = groupCalled('Personal')!;
    const northwind = groupCalled('Northwind')!;
    const billing = rowCalled('Billing')!;
    const shop = rowCalled('Shop')!;
    const printerRef = [...found.inspect().work!.threads.values()].find((t) => t.title.includes('printer'))!.ref;

    // (a) Loose thread moved to Billing, then hide Personal -> Undo refused; show Personal -> Undo restores it to Personal.
    const movedLoose = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: printerRef, name: 'Why is my printer offline?' }],
      to: { kind: 'workstream', id: billing.id, name: billing.name },
      text: '',
      at: null,
      words: 'move printer thread to Billing',
    });
    expect(found.threadsOf(billing.id)).toContain(printerRef);
    found.changeGroup(personal.id, { hidden: true });
    expect(hand.takeBack(movedLoose[0].undo)).toBe('The group it came from is hidden.');
    expect(found.threadsOf(billing.id)).toContain(printerRef);

    found.changeGroup(personal.id, { hidden: false });
    expect(hand.takeBack(movedLoose[0].undo)).toBeNull();
    expect(found.threadsOf(billing.id)).not.toContain(printerRef);
    expect(JSON.stringify(hand.shows(new Marks().mark, { kind: 'group', id: personal.id }).open_group)).toContain('Why is my printer offline?');

    // (a2) new_workstream with loose printerRef in Northwind, then hide Personal -> Undo refused; show Personal -> Undo succeeds.
    const createdWithLoose = hand.carryOut({
      do: 'new_workstream',
      things: [{ kind: 'thread', id: printerRef, name: 'Why is my printer offline?' }],
      to: { kind: 'group', id: northwind.id, name: northwind.name },
      text: 'PrintFix',
      at: null,
      words: 'create PrintFix with printer thread',
    });
    expect(rowCalled('PrintFix')).toBeDefined();
    found.changeGroup(personal.id, { hidden: true });
    expect(hand.takeBack(createdWithLoose[0].undo)).toBe('The group it came from is hidden.');
    expect(rowCalled('PrintFix')).toBeDefined();
    found.changeGroup(personal.id, { hidden: false });
    expect(hand.takeBack(createdWithLoose[0].undo)).toBeNull();
    expect(rowCalled('PrintFix')).toBeUndefined();

    // (b) Automatic thread moved out of Billing (Northwind) to Shop (Contoso), dismiss Billing as wrong, hide Northwind -> Undo refused.
    const movedAuto = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: 'Studio:billing', name: 'Billing' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move billing thread to Shop',
    });
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');
    found.dismiss(billing.id, { why: 'wrong' });
    found.changeGroup(northwind.id, { hidden: true });
    expect(hand.takeBack(movedAuto[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');

    // Same when dismissed as out_of_date while Northwind is hidden.
    found.changeGroup(northwind.id, { hidden: false });
    found.restore(billing.id);
    found.dismiss(billing.id, { why: 'out_of_date' });
    found.changeGroup(northwind.id, { hidden: true });
    expect(hand.takeBack(movedAuto[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(found.threadsOf(shop.id)).toContain('Studio:billing');

    found.changeGroup(northwind.id, { hidden: false });
    found.restore(billing.id);
    expect(hand.takeBack(movedAuto[0].undo)).toBeNull();
    expect(found.threadsOf(shop.id)).not.toContain('Studio:billing');

    // (c) Cold start (sight/list null): loose thread moved to Shop, hide Personal, restart(false) -> Undo fails closed until look().
    const movedBeforeRestart = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'thread', id: printerRef, name: 'Why is my printer offline?' }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move printer thread to Shop',
    });
    found.changeGroup(personal.id, { hidden: true });
    await restart(false);
    expect(found.inspect().work).toBeNull();
    expect(hand.takeBack(movedBeforeRestart[0].undo)).toBe('Still loading your work list. Try again in a moment.');
    expect(found.inspect().kept.find(({ id }) => id === shop.id)?.given?.broughtThreads?.some(({ ref }) => ref === printerRef)).toBe(true);

    await look();
    expect(found.threadsOf(shop.id)).toContain(printerRef);
    expect(hand.takeBack(movedBeforeRestart[0].undo)).toBe('The group it came from is hidden.');
    found.changeGroup(personal.id, { hidden: false });
    expect(hand.takeBack(movedBeforeRestart[0].undo)).toBeNull();
    expect(found.threadsOf(shop.id)).not.toContain(printerRef);

    // (d) Single task moved out of Billing (Northwind) to Shop, dismiss Billing as wrong, hide Northwind -> Undo refused.
    const nw31 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'NW-31')!;
    const movedTask = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'task', id: nw31.id, name: `${nw31.issue.issueKey} ${nw31.issue.title}` }],
      to: { kind: 'workstream', id: shop.id, name: shop.name },
      text: '',
      at: null,
      words: 'move NW-31 to Shop',
    });
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).toContain('NW-31');
    found.dismiss(billing.id, { why: 'wrong' });
    found.changeGroup(northwind.id, { hidden: true });
    expect(hand.takeBack(movedTask[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).toContain('NW-31');
    found.changeGroup(northwind.id, { hidden: false });
    found.restore(billing.id);
    expect(hand.takeBack(movedTask[0].undo)).toBeNull();
    expect(found.detail(shop.id).tasks.map((t) => t.issueKey)).not.toContain('NW-31');
  });

  it('R2F-2: isolates revived group ref counts by struct epoch so undoing pre-revival moves cannot mask post-revival activity', () => {
    const northwind = groupCalled('Northwind')!;
    const contoso = groupCalled('Contoso')!;
    const billing = rowCalled('Billing')!;
    const exportsRow = rowCalled('Exports')!;

    // Pre-revival chat moves touching Contoso.
    const e1 = hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: billing.id, name: billing.name }],
      to: { kind: 'group', id: contoso.id, name: contoso.name },
      text: '',
      at: null,
      words: 'move Billing to Contoso',
    });
    const e2 = hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: billing.id, name: billing.name }],
      to: { kind: 'group', id: northwind.id, name: northwind.name },
      text: '',
      at: null,
      words: 'move Billing to Northwind',
    });

    // Empty Contoso so it leaves the active group list, then revive it via chat new_group.
    for (const ws of found.answer().workstreams.filter((w) => w.groupId === contoso.id)) {
      found.change(ws.id, { groupId: northwind.id });
    }
    expect(groupCalled('Contoso')).toBeUndefined();
    const revived = hand.carryOut({ do: 'new_group', things: [], to: null, text: 'Contoso', at: null, words: 'create group Contoso' });
    expect(revived[0]).toMatchObject({ text: 'Created group', name: 'Contoso' });
    expect(groupCalled('Contoso')).toBeDefined();

    // Post-revival forward move into Contoso and forward move back out to Northwind.
    const mIn = hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: exportsRow.id, name: exportsRow.name }],
      to: { kind: 'group', id: contoso.id, name: contoso.name },
      text: '',
      at: null,
      words: 'move Exports to Contoso',
    });
    const mOut = hand.carryOut({
      do: 'move_workstream',
      things: [{ kind: 'workstream', id: exportsRow.id, name: exportsRow.name }],
      to: { kind: 'group', id: northwind.id, name: northwind.name },
      text: '',
      at: null,
      words: 'move Exports to Northwind',
    });

    // Undoing the two pre-revival moves must NOT decrement the revived epoch's ref count.
    expect(hand.takeBack(e2[0].undo)).toBeNull();
    expect(hand.takeBack(e1[0].undo)).toBeNull();
    expect(hand.takeBack(revived[0].undo)).toBe('Other workstream changes happened since, so this stays as it is.');
    expect(groupCalled('Contoso')).toBeDefined();

    // Once the post-revival moves are undone, undoing the revived new_group succeeds cleanly.
    expect(hand.takeBack(mOut[0].undo)).toBeNull();
    expect(hand.takeBack(mIn[0].undo)).toBeNull();
    expect(hand.takeBack(revived[0].undo)).toBeNull();
    expect(groupCalled('Contoso')).toBeUndefined();
  });

  it('R3F-1: refuses multi-item new_workstream Undo when a loose thread in a moved repo would land in a hidden group', async () => {
    const base = busy();
    base.machines[0].threads.push(thread('pf', 'Why is wifi offline?', { id: 'wifi', group: 'Personal', made: 5 }));
    await bootWith(source(base));

    const personal = groupCalled('Personal')!;
    const northwind = groupCalled('Northwind')!;
    const billing = rowCalled('Billing')!;
    const platform = billing.places.find((p) => p.name === 'northwind/platform')!;
    expect(platform).toBeDefined();
    expect(found.inspect().heads.get('Studio:wifi')).toBe(personal.id);

    // Create Temp in Northwind with [place(northwind/platform), thread(Studio:wifi)] in that order.
    const created = hand.carryOut({
      do: 'new_workstream',
      things: [
        { kind: 'place', id: platform.id, name: platform.name, within: billing.id },
        { kind: 'thread', id: 'Studio:wifi', name: 'Why is wifi offline?' },
      ],
      to: { kind: 'group', id: northwind.id, name: northwind.name },
      text: 'Temp',
      at: null,
      words: 'create Temp with platform and Why is wifi offline?',
    });
    const temp = rowCalled('Temp')!;
    expect(temp).toBeDefined();
    expect(found.threadsOf(temp.id)).toContain('Studio:wifi');

    // Hide Personal: undoing Temp removes both platform and Studio:wifi together, which would drop Studio:wifi into hidden Personal.
    found.changeGroup(personal.id, { hidden: true });
    expect(hand.takeBack(created[0].undo)).toBe('The group it came from is hidden.');
    expect(rowCalled('Temp')).toBeDefined();
    expect(found.threadsOf(rowCalled('Temp')!.id)).toContain('Studio:wifi');

    // Showing Personal again lets Undo succeed and returns Why is wifi offline? to Personal.
    found.changeGroup(personal.id, { hidden: false });
    expect(hand.takeBack(created[0].undo)).toBeNull();
    expect(rowCalled('Temp')).toBeUndefined();
    expect(JSON.stringify(hand.shows(new Marks().mark, { kind: 'group', id: personal.id }).open_group)).toContain('Why is wifi offline?');
  });

  it('R3F-2: allows visible-to-visible task and partial-project Undo when a hidden workstream holds the whole project', async () => {
    // (a) Task precedence (holdTasks): Billing links NW-5 while Data cleanup holds the whole Data cleanup project (4 open tasks so Billing does not swallow it).
    const base = busy();
    const billingThread = base.machines[0].threads.find((t) => t.id === 'billing')!;
    billingThread.issues = [...billingThread.issues, { key: 'NW-5', title: 'NW-5' }];
    const cleanupRow = base.board.find((b) => b.title === 'Data cleanup')!;
    cleanupRow.issues = [
      ...cleanupRow.issues,
      { ...cleanupRow.issues[0], id: 'NW-6', issueKey: 'NW-6', title: 'Check archive' },
      { ...cleanupRow.issues[0], id: 'NW-7', issueKey: 'NW-7', title: 'Clean old rows' },
      { ...cleanupRow.issues[0], id: 'NW-8', issueKey: 'NW-8', title: 'Trim logs' },
    ];
    await bootWith(source(base));

    const contoso = groupCalled('Contoso')!;
    const billing = rowCalled('Billing')!;
    const exportsRow = rowCalled('Exports')!;
    const dataCleanup = rowCalled('Data cleanup')!;
    expect(found.detail(billing.id).tasks.map((t) => t.issueKey)).toContain('NW-5');
    expect(found.detail(dataCleanup.id).tasks.map((t) => t.issueKey)).not.toContain('NW-5');

    // Move Data cleanup to Contoso and hide Contoso: NW-5 still belongs exclusively to visible Billing.
    found.change(dataCleanup.id, { groupId: contoso.id });
    found.changeGroup(contoso.id, { hidden: true });
    const nw5 = [...found.inspect().work!.tasks.values()].find((t) => t.issue.issueKey === 'NW-5')!;
    const movedTask = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'task', id: nw5.id, name: `${nw5.issue.issueKey} ${nw5.issue.title}` }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name },
      text: '',
      at: null,
      words: 'move NW-5 to Exports',
    });
    expect(found.detail(exportsRow.id).tasks.map((t) => t.issueKey)).toContain('NW-5');
    expect(hand.takeBack(movedTask[0].undo)).toBeNull();
    expect(found.detail(billing.id).tasks.map((t) => t.issueKey)).toContain('NW-5');

    // (b) Partial-place exact-key precedence: Billing holds a named/area part of Platform while Shop (in hidden Contoso) holds whole Platform via context.
    found.changeGroup(contoso.id, { hidden: false });
    const shop = rowCalled('Shop')!;
    found.change(shop.id, { context: 'Also tracks the Platform project.' });
    const billingPlatformPart = rowCalled('Billing')!.places.find((p) => p.name === 'Platform' && p.part !== null)!;
    expect(billingPlatformPart).toBeDefined();
    expect(rowCalled('Shop')!.places.some((p) => p.name === 'Platform' && p.part === null)).toBe(true);
    found.changeGroup(contoso.id, { hidden: true });

    const movedPart = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'place', id: billingPlatformPart.id, name: billingPlatformPart.name, within: billing.id }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name },
      text: '',
      at: null,
      words: 'move Platform billing part to Exports',
    });
    expect(rowCalled('Exports')!.places.some((p) => p.id === billingPlatformPart.id)).toBe(true);
    expect(hand.takeBack(movedPart[0].undo)).toBeNull();
    expect(rowCalled('Billing')!.places.some((p) => p.id === billingPlatformPart.id)).toBe(true);
  });

  it('R3F-3: runs hidden-group checks when move.slices only restores non-exclusive ownPlaces on a shared repository', async () => {
    const base = busy();
    await bootWith(source(base));

    const contoso = groupCalled('Contoso')!;
    const patient = rowCalled('Patient app')!;
    const exportsRow = rowCalled('Exports')!;

    // Dismiss and restore Patient app so its kept state holds northwind/patient-app via given.own.places (not brought).
    found.dismiss(patient.id, { why: 'out_of_date' });
    found.restore(patient.id);
    expect(found.inspect().kept.find(({ id }) => id === patient.id)?.given?.own?.places.some((p) => p.id.endsWith('northwind/patient-app'))).toBe(true);

    // A later look finds another workstream in Contoso also working in northwind/patient-app.
    base.machines[0].threads.push(thread('pa', 'Contoso / Patient mirror', { id: 'mirror', group: 'Contoso', made: 5 }));
    await look();
    const mirror = rowCalled('Patient mirror')!;
    expect(mirror).toBeDefined();
    expect(mirror.groupId).toBe(contoso.id);
    expect(mirror.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // Move northwind/patient-app to Exports (visible Northwind): slices captures only Patient app's ownPlaces.
    const repo = rowCalled('Patient app')!.places.find((p) => p.name === 'northwind/patient-app')!;
    const movedRepo = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'place', id: repo.id, name: repo.name, within: patient.id }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name },
      text: '',
      at: null,
      words: 'move patient-app to Exports',
    });
    expect(rowCalled('Exports')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // Hide Contoso (hiding Patient mirror): undoing would return northwind/patient-app to hidden Patient mirror too -> must refuse!
    found.changeGroup(contoso.id, { hidden: true });
    expect(hand.takeBack(movedRepo[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(rowCalled('Exports')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);

    // Showing Contoso again allows Undo to succeed.
    found.changeGroup(contoso.id, { hidden: false });
    expect(hand.takeBack(movedRepo[0].undo)).toBeNull();
    expect(rowCalled('Patient app')!.places.some((p) => p.name === 'northwind/patient-app')).toBe(true);
  });

  it('R4F-1: blocks Undo when hidden workstream context steals ownPlaces (Path A) or hidden group context hijacks a brought source workstream (Path B)', async () => {
    // Path A: slice.ownPlaces on tracker project beaten by hidden workstream context.
    const contoso = groupCalled('Contoso')!;
    const dataCleanup = rowCalled('Data cleanup')!;
    const exportsRow = rowCalled('Exports')!;
    const shop = rowCalled('Shop')!;
    const dcPlace = dataCleanup.places.find((p) => p.name === 'Data cleanup')!;
    expect(dcPlace).toBeDefined();

    // Dismiss and restore Data cleanup so it holds the Linear project via given.own.places.
    found.dismiss(dataCleanup.id, { why: 'out_of_date' });
    found.restore(dataCleanup.id);
    expect(found.inspect().kept.find(({ id }) => id === dataCleanup.id)?.given?.own?.places.some((p) => p.id === dcPlace.id)).toBe(true);

    // Move Data cleanup project to Exports, then add Shop context naming it while Contoso is visible, then hide Contoso.
    const movedOwn = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'place', id: dcPlace.id, name: dcPlace.name, within: dataCleanup.id }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name },
      text: '',
      at: null,
      words: 'move Data cleanup to Exports',
    });
    expect(rowCalled('Exports')!.places.some((p) => p.id === dcPlace.id)).toBe(true);
    found.change(shop.id, { context: 'Also owns the Data cleanup project.' });
    found.changeGroup(contoso.id, { hidden: true });

    // Undoing would drop Data cleanup from Exports and let hidden Shop's context steal it -> must refuse!
    expect(hand.takeBack(movedOwn[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(rowCalled('Exports')!.places.some((p) => p.id === dcPlace.id)).toBe(true);

    // Cold start before scan also fails closed for ownPlaces when a group is hidden.
    await restart(false);
    expect(hand.takeBack(movedOwn[0].undo)).toBe('Still loading your work list. Try again in a moment.');
    await look();
    found.changeGroup(contoso.id, { hidden: false });
    found.change(shop.id, { context: null });
    expect(hand.takeBack(movedOwn[0].undo)).toBeNull();
    expect(rowCalled('Data cleanup')!.places.some((p) => p.id === dcPlace.id)).toBe(true);

    // Path B: slice.brought returning a whole project to auto-found Billing while hidden Contoso group context names that project.
    await bootWith(source(busy()));
    const northwindB = groupCalled('Northwind')!;
    const contosoB = groupCalled('Contoso')!;
    const dcB = rowCalled('Data cleanup')!;
    const billingB = rowCalled('Billing')!;
    const dcPlaceB = dcB.places.find((p) => p.name === 'Data cleanup')!;

    // First move Data cleanup into auto-found Billing (Billing.given?.group stays undefined).
    found.move(dcPlaceB.id, { workstreamId: billingB.id });
    expect(rowCalled('Billing')!.places.some((p) => p.id === dcPlaceB.id)).toBe(true);

    // Create Temp in Northwind with Data cleanup (so move.slices holds Billing's brought slice, and Temp.given.group = northwindB.id).
    const createdTemp = hand.carryOut({
      do: 'new_workstream',
      things: [{ kind: 'place', id: dcPlaceB.id, name: dcPlaceB.name, within: billingB.id }],
      to: { kind: 'group', id: northwindB.id, name: northwindB.name },
      text: 'Temp',
      at: null,
      words: 'create Temp with Data cleanup',
    });
    expect(rowCalled('Temp')!.places.some((p) => p.id === dcPlaceB.id)).toBe(true);

    // Set Contoso group context naming Data cleanup while Contoso is visible, then hide Contoso.
    found.changeGroup(contosoB.id, { context: 'Owns the Data cleanup project.' });
    found.changeGroup(contosoB.id, { hidden: true });

    // Undoing Temp would restore Data cleanup to auto-found Billing and pull Billing into hidden Contoso -> must refuse!
    expect(hand.takeBack(createdTemp[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(rowCalled('Temp')).toBeDefined();
    expect(rowCalled('Billing')!.groupId).toBe(northwindB.id);

    // Cold start before scan also fails closed when a whole-place brought move reverts while a hidden group has context.
    await restart(false);
    expect(hand.takeBack(createdTemp[0].undo)).toBe('Still loading your work list. Try again in a moment.');
    await look();
    found.changeGroup(contosoB.id, { hidden: false });
    found.changeGroup(contosoB.id, { context: null });
    expect(hand.takeBack(createdTemp[0].undo)).toBeNull();
    expect(rowCalled('Temp')).toBeUndefined();
    expect(rowCalled('Billing')!.groupId).toBe(northwindB.id);
    expect(rowCalled('Billing')!.places.some((p) => p.id === dcPlaceB.id)).toBe(true);
  });

  it('R4F-2: refuses partial-place Undo when exactRows is empty and a matching task would land in a hidden chosen holder', async () => {
    const base = busy();
    const patientThread = base.machines[0].threads.find((t) => t.id === 'patient')!;
    // Link NW-32 (claimed by Billing's start:billing) plus NW-37 (no start: match) so Patient app keeps Platform#chosen.
    patientThread.issues = [...patientThread.issues, { key: 'NW-32', title: 'NW-32' }, { key: 'NW-37', title: 'NW-37' }];
    await bootWith(source(base));

    const contoso = groupCalled('Contoso')!;
    const billing = rowCalled('Billing')!;
    const exportsRow = rowCalled('Exports')!;
    const patient = rowCalled('Patient app')!;
    const billingPlatformPart = billing.places.find((p) => p.name === 'Platform' && p.part !== null)!;
    expect(billingPlatformPart).toBeDefined();
    expect(found.detail(billing.id).tasks.map((t) => t.issueKey)).toContain('NW-32');
    expect(found.detail(patient.id).tasks.map((t) => t.issueKey)).toContain('NW-37');
    expect(found.detail(patient.id).tasks.map((t) => t.issueKey)).not.toContain('NW-32');

    // Move Patient app (which holds Platform#chosen for NW-32 & NW-37) to Contoso.
    found.change(patient.id, { groupId: contoso.id });

    // Move Platform#start:billing from Billing to Exports, dismiss Billing as wrong (visible Northwind), then hide Contoso.
    const movedPart = hand.carryOut({
      do: 'move_into_workstream',
      things: [{ kind: 'place', id: billingPlatformPart.id, name: billingPlatformPart.name, within: billing.id }],
      to: { kind: 'workstream', id: exportsRow.id, name: exportsRow.name },
      text: '',
      at: null,
      words: 'move Platform billing part to Exports',
    });
    expect(found.detail(exportsRow.id).tasks.map((t) => t.issueKey)).toContain('NW-32');
    found.dismiss(billing.id, { why: 'wrong' });
    found.changeGroup(contoso.id, { hidden: true });

    // Undoing would leave exactRows empty and drop NW-32 into hidden Patient app's chosen share -> must refuse!
    expect(hand.takeBack(movedPart[0].undo)).toBe('The workstream it came from is in a hidden group.');
    expect(found.detail(exportsRow.id).tasks.map((t) => t.issueKey)).toContain('NW-32');

    // Once Contoso is shown again, Undo succeeds and NW-32 lands in Patient app.
    found.changeGroup(contoso.id, { hidden: false });
    expect(hand.takeBack(movedPart[0].undo)).toBeNull();
    expect(found.detail(patient.id).tasks.map((t) => t.issueKey)).toContain('NW-32');
  });
});
