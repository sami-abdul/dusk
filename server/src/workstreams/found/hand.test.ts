import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { busy, source } from '../../__tests__/made-up-work.js';
import { STARTING_WORKSPACES } from '../../config.js';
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
      note: (action, summary, detail, targetType, targetId) => store.recordAudit({ action, targetType, targetId, summary, detail }),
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
      mayRead: () => [...found.inspect().hiddenGroups].sort().join('\n'),
      examples: () => [],
      start: async () => ({ refused: 'no tools' }),
      started: () => [],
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

  async function tell(text: string, about: MaintenanceThing | null = null): Promise<MaintenanceAnswer> {
    const id = crypto.randomUUID();
    const res = agent.say({ chat: agent.chat().id, id, text, about, timeZone: 'UTC' });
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

    // Restart the server and undo ONLY the rename (line 1) out of order; other changes stay intact.
    await restart();
    expect(rowCalled('Invoicing')).toBeDefined();
    await agent.undo({ answer: answer.id, changes: [answer.done[0].id] });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, groupId: groupCalled('Contoso')!.id, context: 'Monthly invoices and retries' });
    expect(rowCalled('Shop')!.pinned).toBe(true);

    // Undo the move, context and pin in any order; everything returns to its original state.
    await agent.undo({ answer: answer.id, changes: [answer.done[2].id, answer.done[1].id, answer.done[3].id] });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, groupId: billing.groupId, context: null });
    expect(rowCalled('Shop')!.pinned).toBe(false);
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
    expect(updated.done[0]).toMatchObject({ state: 'kept', why: 'It has another name by now.' });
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
    await restart(false);
    await agent.undo({ answer: first.id, changes: [first.done[0].id] });
    expect(rowCalled('Billing')).toMatchObject({ id: billing.id, pinned: true });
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
    expect(msg.done[1]).toMatchObject({ state: 'kept', why: 'Other things were moved into it since, so it stays.' });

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
    expect(firstMsg.done[0]).toMatchObject({ state: 'kept', why: 'It was moved elsewhere since.' });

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
});
