import { clearScopedDraft, readScopedDraft, scopedDraftKey, writeScopedDraft } from './draft-store';

/** A context that somebody typed and that is not saved yet. It is kept in this window until the server has it. */
export interface TypedContext {
  text: string;
  /** What stood there when they began. */
  was: string | null;
}

const keyOf = (kind: 'work' | 'group', id: string) => scopedDraftKey('global', 'work-context', `${kind}:${id}`);

export function typedContext(kind: 'work' | 'group', id: string): TypedContext | null {
  try {
    const { text, was } = JSON.parse(readScopedDraft(keyOf(kind, id), '')?.value ?? 'null') as Partial<TypedContext>;
    return typeof text === 'string' ? { text, was: typeof was === 'string' ? was : null } : null;
  } catch {
    return null;
  }
}

export const keepTypedContext = (kind: 'work' | 'group', id: string, typed: TypedContext): void =>
  writeScopedDraft(keyOf(kind, id), JSON.stringify(typed), '');
export const forgetTypedContext = (kind: 'work' | 'group', id: string): void => clearScopedDraft(keyOf(kind, id));
