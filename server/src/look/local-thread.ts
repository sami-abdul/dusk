import { isCut, TEXT_GAP } from '@dusk/shared/long-text';
import { checkThreadExclusionStatus, markOperatorMessages, messagesOfThread, runT3Sql, shownInThread, sqlId, type DispatchedReplyRecord } from '../collectors/t3.js';
import { isShown } from '../shown-text.js';
import { withoutLongRuns } from '../long-texts.js';
import type { RuntimeConfig, ThreadMessageItem } from '../types.js';
import { PlaceUnread } from './places.js';
import { knownBefore, MOST_BEFORE, MOST_SOUGHT, readThread, REAL_ORDER, REPLIES, type Before, type ThreadSource } from './thread.js';
import { formsOf } from './words.js';

const UNREAD = () => new PlaceUnread('T3 on this computer could not be read.');
/** T3's own reader gives so many messages with all their entries at a time. */
const AT_ONCE = 40;

/** A thread on this computer, asked with one query over all of its messages. */
export function localThread(config: RuntimeConfig, threadId: string, receipts: readonly DispatchedReplyRecord[]): ThreadSource {
  const thread = sqlId(threadId);
  const known = new Map<string, ThreadMessageItem | null>();
  // Only a name of its own says for sure which message the person sent from here. The words alone could be another one's.
  const sent = receipts.filter((one) => one.messageId ?? one.replyId);
  /** The person can leave a thread out at any time, so this comes before each read, and nothing is read beside it. */
  const allowed = async () => {
    if (await checkThreadExclusionStatus(config, threadId) !== 'allowed') throw UNREAD();
  };
  const ask = async <T>(query: string, columns: readonly (keyof T & string)[]): Promise<T[]> => {
    await allowed();
    const { rows, error } = await runT3Sql<T>(config, query, MOST_SOUGHT + 1, columns);
    if (error) throw UNREAD();
    return rows;
  };
  let steps: Awaited<ReturnType<typeof shownInThread>> | undefined;
  const shown = async (refresh = false) => {
    if (refresh || !steps) {
      await allowed();
      steps = await shownInThread(config, threadId);
      for (const line of steps.lines) known.set(line.id, line);
    }
    return steps;
  };
  /** T3's reader gives a very long message without its middle. A search can be for just that. */
  const whole = async (line: ThreadMessageItem): Promise<ThreadMessageItem> => {
    if (!isCut(line.text)) return line;
    const text = `json_extract(payload_json, '$.text')`;
    const [row] = await ask<{ text: string }>(`SELECT CASE WHEN length(${text}) > 500000 THEN substr(${text}, 1, 250000) || ${sqlText(TEXT_GAP)} || substr(${text}, -249000) ELSE ${text} END AS text
      FROM orchestration_v2_projection_messages WHERE thread_id = ${thread} AND message_id = ${sqlId(line.id)}`, ['text']);
    return row?.text ? { ...line, text: withoutLongRuns(row.text) } : line;
  };
  return {
    async find(words, signal) {
      const held = words.map((word) => `(${formsOf(word).map((form) => `instr(low, ${sqlText(form)}) > 0`).join(' OR ')})`);
      const [names, counts] = [words.map((_, at) => `h${at}`), words.map((_, at) => `c${at}`)];
      const rows = await ask<Record<string, string | number>>(`WITH held AS (
          SELECT message_id, created_at, ${held.map((one, at) => `${one} AS h${at}`).join(', ')}
          FROM (SELECT message_id, created_at, lower(json_extract(payload_json, '$.text')) AS low
            FROM orchestration_v2_projection_messages WHERE thread_id = ${thread})
        ), counts AS (SELECT ${names.map((name, at) => `SUM(${name}) AS c${at}`).join(', ')} FROM held)
        SELECT message_id, ${counts.join(', ')} FROM held, counts WHERE ${names.join(' OR ')}
        ORDER BY ${names.map((name, at) => `${name} * 1.0 / MAX(c${at}, 1)`).join(' + ')} DESC, created_at DESC LIMIT ${MOST_SOUGHT + 1}`, ['message_id', ...counts]);
      // A new search can see new replies. Read the steps again after it so their questions come too.
      const { lines, complete } = await shown(true);
      const extra = await readThread([...lines].reverse()).find(words, signal);
      // Reserve room for both sources before the existing whole-word ranking in threadPlace.
      const ids = rows.map((row) => String(row.message_id));
      const both: string[] = [];
      for (let i = 0; i < Math.max(ids.length, extra.ids.length) && both.length <= MOST_SOUGHT; i++) {
        if (extra.ids[i]) both.push(extra.ids[i]);
        if (ids[i]) both.push(ids[i]);
      }
      const heldBy = Object.fromEntries(words.map((word, at) => [word, Number(rows[0]?.[`c${at}`] ?? 0) + extra.heldBy[word]]));
      return { ids: both, heldBy, cut: both.length > MOST_SOUGHT ? words : [], ...(!complete && { incomplete: 'the older messages' }) };
    },
    async read(ids) {
      await allowed();
      if (ids.some(isShown)) await shown();
      const missing = [...new Set(ids)].filter((id) => !isShown(id) && !known.has(id));
      for (let at = 0; at < missing.length; at += AT_ONCE) {
        const some = missing.slice(at, at + AT_ONCE);
        const lines = await messagesOfThread(config, threadId, some);
        if (!lines) throw UNREAD();
        const marked = [];
        for (const line of markOperatorMessages(lines, [...sent])) marked.push(await whole(line));
        for (const id of some) known.set(id, null);
        for (const line of marked) known.set(line.id, line);
      }
      return ids.flatMap((id) => known.get(id) ?? []);
    },
    async before(ids) {
      const field = (name: string) => `json_extract(payload_json, '$.${name}')`;
      const named = sent.slice(-200).flatMap((one) => sqlId(one.messageId ?? one.replyId ?? '') ?? []);
      const byPerson = `((${field('createdBy')} = 'user' AND message_id NOT LIKE 'scheduled-task-message:%'
          AND COALESCE(${['scheduledTaskId', 'senderThreadId', 'linkedSender', 'idleCompaction'].map(field).join(', ')}) IS NULL)${named.length ? ` OR message_id IN (${named.join(', ')})` : ''})`;
      const { lines, complete } = await shown();
      // A step can be opened with the person's preceding order, but its key never goes to the message reader.
      if (ids.length === 1 && isShown(ids[0])) {
        const line = known.get(ids[0]);
        if (!line) return new Map();
        const [row] = await ask<{ message_id: string }>(`SELECT message_id FROM orchestration_v2_projection_messages
          WHERE thread_id = ${thread} AND role = 'user' AND ${byPerson} AND created_at < ${sqlText(line.createdAt)}
          AND length(trim(${field('text')})) > ${REAL_ORDER} ORDER BY created_at DESC, message_id DESC LIMIT 1`, ['message_id']);
        return new Map([[line.id, { agents: undefined, person: row?.message_id ?? null }]]);
      }
      const of = ids.flatMap((id) => sqlId(id) ?? []);
      if (!of.length) return new Map();
      const rows = await ask<{ message_id: string; agents: string; person: string | null; since: string; place: string }>(`WITH m AS MATERIALIZED (
          SELECT message_id, created_at || ' ' || message_id AS place, TRIM(${field('text')}) AS text,
            CASE WHEN role = 'assistant' THEN 'agent' WHEN role = 'user' AND ${byPerson} THEN 'person' END AS by
          FROM orchestration_v2_projection_messages WHERE thread_id = ${thread} AND COALESCE(TRIM(${field('text')}), '') != ''
        ), r AS MATERIALIZED (
          SELECT message_id, place, COALESCE((SELECT place FROM m WHERE by = 'person' AND place < o.place ORDER BY place DESC LIMIT 1 OFFSET ${REPLIES - 1}), '') AS since
          FROM m o WHERE message_id IN (${of.join(', ')})
        )
        SELECT message_id, since, place,
          (SELECT json_group_array(json_array(place, text)) FROM (SELECT place, text FROM m WHERE by = 'agent' AND place > r.since AND place < r.place ORDER BY place DESC LIMIT ${MOST_BEFORE + 1})) AS agents,
          (SELECT message_id FROM m WHERE by = 'person' AND length(text) > ${REAL_ORDER} AND place < r.place ORDER BY place DESC LIMIT 1) AS person
        FROM r`, ['message_id', 'agents', 'person', 'since', 'place']);
      return new Map(rows.map(({ message_id: id, agents, person, since, place }): [string, Before] => {
        const previous = JSON.parse(agents) as [string, string][];
        const [start, end] = [since.split(' ')[0], place.split(' ')[0]];
        for (const line of lines) {
          if (line.createdAt >= start && line.createdAt <= end) previous.push([line.createdAt, line.text]);
        }
        // Apply the same bound to the combined sequence as the linked reader.
        if (lines.length) previous.sort(([a], [b]) => a < b ? 1 : a > b ? -1 : 0);
        return [id, { agents: knownBefore(previous.map(([, text]) => withoutLongRuns(text)), complete), person }];
      }));
    },
  };
}

const sqlText = (words: string) => `'${words.replaceAll("'", "''")}'`;
