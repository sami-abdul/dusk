import type { SignInAnswer, SignInField } from '@dusk/shared/t3-sign-ins';

const isBlank = (text: string | undefined) => !text?.trim();

/** The places of the fields that T3 needs and that have no text yet. */
export const stillEmpty = (fields: readonly SignInField[], typed: readonly string[]): number[] =>
  fields.flatMap(({ isOptional }, at) => (!isOptional && isBlank(typed[at]) ? [at] : []));

/** What goes out: the one value, or one by T3's name of each field that has text. Null while that is not all T3 needs. */
export function answerOf(fields: readonly SignInField[], typed: readonly string[]): SignInAnswer | null {
  const filled = fields.flatMap(({ name }, at) => (isBlank(typed[at]) ? [] : [[name, typed[at]!] as const]));
  if (!filled.length || stillEmpty(fields, typed).length) return null;
  const [[name, text]] = filled as [readonly [string | null, string]];
  return name === null ? { type: 'save', secret: text } : { type: 'save', values: Object.fromEntries(filled) };
}

/** Where Enter leads from a field: to the next one, and from the last to one that T3 still needs. Null: it saves. */
export const afterEnter = (fields: readonly SignInField[], typed: readonly string[], at: number): number | null =>
  at < fields.length - 1 ? at + 1 : stillEmpty(fields, typed)[0] ?? null;
