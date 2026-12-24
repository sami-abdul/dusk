/** Text from a service is shown as text: no control or direction characters, and never endless. */

/** Characters that draw nothing, or that turn the text around them the other way. Emoji joiners stay. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\u061c\ufeff\ufff9-\ufffb]+/g;

/** One line of plain text, or null when nothing is left of it. */
export function cleanText(raw: unknown, max = 500): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.slice(0, max * 4).replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const letters = [...text];
  return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : text;
}

/** An ID of a service, for a key or an address. Null for anything that is not plain letters, digits and dashes. */
export function cleanId(raw: unknown): string | null {
  const id = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(id) ? id : null;
}

/** The day of a date, such as `2026-12-24`. Undefined when there is one and it makes no sense. */
export function cleanDay(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined || raw === '') return null;
  const day = typeof raw === 'string' ? raw.slice(0, 10) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) ? day : undefined;
}

/** A moment as an ISO text, or null. Jira writes the zone as `+0000`. */
export function cleanMoment(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const ms = Date.parse(raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
