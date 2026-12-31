import { createHash } from 'node:crypto';
import {
  FLOW_STATES, type FlowAsk, type FlowEntry, type FlowList, type FlowPointState,
  type FlowProduct, type FlowQuestion, type FlowReading, type FlowUnread,
} from '@dusk/shared/types';
import { isValidThreadId } from '../actions/t3-dispatch.js';

type Row = Record<string, unknown>;
const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row => object(row) ? row : {}) : [];
/** A text that was cut in the middle of an emoji keeps no half of it. */
const text = (value: unknown) => typeof value === 'string' ? value.toWellFormed().trim() || undefined : undefined;
const idOf = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);
const stateOf = (value: unknown): FlowPointState | undefined => FLOW_STATES.find(state => value === state);

function date(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const day = /^(\d{4}-\d\d-\d\d)(?:T|$)/.exec(value)?.[1];
  if (!day || !Number.isFinite(Date.parse(value)) || !Number.isFinite(Date.parse(day))) return;
  // Date.parse alone accepts the 30th of February.
  if (new Date(day).toISOString().startsWith(day)) return value;
}

function question(row: Row, question: string): FlowQuestion {
  const labels = new Set<string>();
  let recommended = false;
  const answers: FlowQuestion['answers'] = [];
  for (const answer of rows(row.answers)) {
    const label = text(answer.label);
    if (!label || labels.has(label)) continue;
    labels.add(label);
    if (!recommended && answer.recommended === true) {
      recommended = true;
      answers.push({ label, recommended: true });
    } else answers.push({ label });
  }
  return { question, answers, advice: text(row.advice), to: idOf(row.to) };
}

/** Take only known fields. A bad row never reserves an ID or costs another row its place. */
export function checkFlow(input: unknown): FlowReading | string {
  if (!object(input)) return 'The file must contain a JSON object.';
  if (input.version !== 1) return 'Flow can read only version 1.';
  const made = date(input.made);
  if (!made) return 'The file needs a valid date in "made".';

  const unread: FlowUnread[] = [];
  let unreadCount = 0;
  function skip(row: Row, why: string) {
    unreadCount++;
    if (unread.length < 50) unread.push({ id: idOf(row.id) ?? text(row.title) ?? '?', why });
  }
  const products = new Map<string, FlowProduct>();
  const parts = new Map<string, FlowProduct>();
  const groups = new Set<string>();
  const entries = new Set<string>();
  const asks = new Set<string>();
  function unique(row: Row, kind: string, seen: { has(id: string): boolean }) {
    const id = idOf(row.id);
    if (!id) skip(row, kind + ' needs an ID.');
    else if (seen.has(id)) skip(row, kind + ' repeats an ID.');
    else return id;
  }

  function ask(row: Row): FlowAsk | undefined {
    const id = unique(row, 'This question', asks);
    if (!id) return;
    const words = text(row.question);
    if (!words) { skip(row, 'This question has no text.'); return; }
    asks.add(id);
    return { id, ...question(row, words), since: date(row.since) };
  }
  function place(row: Row, id: string) {
    const questions = rows(row.asks).flatMap(item => ask(item) ?? []);
    return { id, name: text(row.name) ?? id, asks: questions.length ? questions : undefined };
  }

  const list: FlowList = {
    made, from: text(input.from), threads: [], products: [], points: [], questions: [],
    changesMade: date(input.changesMade), groups: [], changes: [],
  };
  for (const [key, value] of Object.entries(object(input.threads) ? input.threads : {})) {
    const name = text(key);
    const id = idOf(value);
    if (name && id && isValidThreadId(id)) list.threads.push({ name, id });
  }
  for (const row of rows(input.products)) {
    const id = unique(row, 'This product', products);
    if (!id) continue;
    const steps = Array.isArray(row.steps) ? row.steps.flatMap(step => text(step) ?? []) : [];
    const product: FlowProduct = { ...place(row, id), steps: [...new Set(steps)], parts: [] };
    products.set(id, product);
    list.products.push(product);
    for (const part of rows(row.parts)) {
      const partId = unique(part, 'This part', parts);
      if (!partId) continue;
      parts.set(partId, product);
      product.parts.push(place(part, partId));
    }
  }
  for (const row of rows(input.groups)) {
    const id = unique(row, 'This group', groups);
    if (!id) continue;
    groups.add(id);
    list.groups.push({ id, name: text(row.name) ?? id, advice: text(row.advice) ?? '' });
  }

  function entry(row: Row, id: string, title: string): FlowEntry {
    entries.add(id);
    const link = text(row.link);
    const reason = object(row.why) ? text(row.why.reason) : undefined;
    const detail = object(row.why) ? text(row.why.text) : undefined;
    return {
      id, title, number: idOf(row.number), since: date(row.since),
      why: reason || detail ? { reason, text: detail } : undefined,
      link: link?.startsWith('https://') && URL.canParse(link) ? link : undefined,
      ask: row.ask === undefined ? undefined : ask(object(row.ask) ? row.ask : {}),
    };
  }
  for (const row of rows(input.points)) {
    const id = unique(row, 'This point', entries);
    if (!id) continue;
    const title = text(row.title);
    const state = stateOf(row.state);
    const part = idOf(row.part);
    const owner = part && parts.get(part);
    const product = owner || products.get(idOf(row.product) ?? '');
    if (!title) skip(row, 'This point needs a title.');
    else if (!state) skip(row, 'This point needs a known state.');
    else if (!product) skip(row, 'This point needs a part or product in the list.');
    else {
      const at = text(row.at);
      list.points.push({
        ...entry(row, id, title), state, ...(owner ? { part } : { product: product.id }),
        at: at && product.steps.includes(at) ? at : undefined,
      });
    }
  }
  for (const row of rows(input.changes)) {
    const id = unique(row, 'This change', entries);
    if (!id) continue;
    const title = text(row.title);
    const group = idOf(row.group);
    if (!title) skip(row, 'This change needs a title.');
    else if (!group || !groups.has(group)) skip(row, 'This change needs a group in the list.');
    else list.changes.push({ ...entry(row, id, title), group, gaveUp: row.gaveUp === true ? true : undefined });
  }
  for (const row of rows(input.questions)) {
    const reason = text(row.reason);
    const words = text(row.question);
    if (reason && words) list.questions.push({ reason, ...question(row, words) });
    else skip(row, 'A standard question needs a reason and text.');
  }

  const rev = createHash('sha256').update(JSON.stringify({ ...list, made: undefined, unread, unreadCount })).digest('hex');
  return { rev, list, unread, unreadCount };
}
