import { checkThreadExclusionStatus, markOperatorMessages, messagesOfThread, runT3Sql, sqlId, type DispatchedReplyRecord } from '../collectors/t3.js';
import type { RuntimeConfig, ThreadMessageItem } from '../types.js';
import { PlaceUnread } from './places.js';
import { MOST_READ, REAL_ORDER, type Before, type ThreadSource } from './thread.js';

const UNREAD = () => new PlaceUnread('T3 on this computer could not be read.');
/** T3's own reader gives so many messages with all their entries at a time. */
const AT_ONCE = 40;

/** A thread on this computer, asked with one query over all of its messages. */
export function localThread(config: RuntimeConfig, threadId: string, receipts: readonly DispatchedReplyRecord[]): ThreadSource {
  const thread = sqlId(threadId);
  const known = new Map<string, ThreadMessageItem | null>();
  // Only a name of its own says for sure which message the person sent from here. The words alone could be another one's.
  const sent = receipts.filter((one) => one.messageId ?? one.replyId);
  const ask = async <T>(query: string, columns: readonly (keyof T & string)[]): Promise<T[]> => {
    const [policy, { rows, error }] = await Promise.all([checkThreadExclusionStatus(config, threadId), runT3Sql<T>(config, query, 200, columns)]);
    if (policy !== 'allowed' || error) throw UNREAD();
    return rows;
  };
  return {
    async find(words) {
      const held = words.map((word) => `(${formsOf(word).map((form) => `instr(low, ${sqlText(form)}) > 0`).join(' OR ')})`);
      const [names, counts] = [words.map((_, at) => `h${at}`), words.map((_, at) => `c${at}`)];
      const rows = await ask<Record<string, string | number>>(`WITH held AS (
          SELECT message_id, created_at, ${held.map((one, at) => `${one} AS h${at}`).join(', ')}
          FROM (SELECT message_id, created_at, lower(json_extract(payload_json, '$.text')) AS low
            FROM orchestration_v2_projection_messages WHERE thread_id = ${thread})
        ), counts AS (SELECT ${names.map((name, at) => `SUM(${name}) AS c${at}`).join(', ')} FROM held)
        SELECT message_id, ${counts.join(', ')} FROM held, counts WHERE ${names.join(' OR ')}
        ORDER BY ${names.map((name, at) => `${name} * 1.0 / MAX(c${at}, 1)`).join(' + ')} DESC, created_at DESC LIMIT ${MOST_READ + 1}`, ['message_id', ...counts]);
      return { ids: rows.map((row) => String(row.message_id)), heldBy: Object.fromEntries(words.map((word, at) => [word, Number(rows[0]?.[`c${at}`] ?? 0)])) };
    },
    async read(ids) {
      const missing = [...new Set(ids)].filter((id) => !known.has(id));
      for (let at = 0; at < missing.length; at += AT_ONCE) {
        const some = missing.slice(at, at + AT_ONCE);
        const [policy, lines] = await Promise.all([checkThreadExclusionStatus(config, threadId), messagesOfThread(config, threadId, some)]);
        if (policy !== 'allowed' || !lines) throw UNREAD();
        for (const id of some) known.set(id, null);
        for (const line of markOperatorMessages(lines, [...sent])) known.set(line.id, line);
      }
      return ids.flatMap((id) => known.get(id) ?? []);
    },
    async before(ids) {
      const field = (name: string) => `json_extract(payload_json, '$.${name}')`;
      const last = (role: string, more = '') => `(SELECT message_id FROM orchestration_v2_projection_messages WHERE thread_id = ${thread} AND role = '${role}' ${more}
          AND COALESCE(TRIM(${field('text')}), '') != '' AND (created_at < q.created_at OR (created_at = q.created_at AND message_id < q.message_id))
          ORDER BY created_at DESC, message_id DESC LIMIT 1)`;
      const named = sent.slice(-200).flatMap((one) => sqlId(one.messageId ?? one.replyId ?? '') ?? []);
      const byPerson = `AND length(TRIM(${field('text')})) > ${REAL_ORDER} AND ((${field('createdBy')} = 'user' AND message_id NOT LIKE 'scheduled-task-message:%'
          AND COALESCE(${['scheduledTaskId', 'senderThreadId', 'linkedSender', 'idleCompaction'].map(field).join(', ')}) IS NULL)${named.length ? ` OR message_id IN (${named.join(', ')})` : ''})`;
      const of = ids.flatMap((id) => sqlId(id) ?? []);
      if (!of.length) return new Map();
      const rows = await ask<{ message_id: string; agent: string | null; person: string | null }>(`SELECT message_id, ${last('assistant')} AS agent, ${last('user', byPerson)} AS person
        FROM orchestration_v2_projection_messages q WHERE q.thread_id = ${thread} AND q.message_id IN (${of.join(', ')})`, ['message_id', 'agent', 'person']);
      return new Map(rows.map(({ message_id: id, agent, person }): [string, Before] => [id, { agent, person }]));
    },
  };
}

const sqlText = (words: string) => `'${words.replaceAll("'", "''")}'`;
/** SQLite makes only A to Z small, so a word with another letter is looked for in each form that a sentence can have. */
const formsOf = (word: string): string[] => {
  const ascii = (words: string) => words.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return [...new Set([word, ascii(word[0].toUpperCase() + word.slice(1)), ascii(word.toUpperCase())])];
};
