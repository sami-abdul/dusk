import { REMEMBERED_AT_MOST, REMEMBERED_MAX } from '@dusk/shared';
import type { Store } from '../db.js';
import type { RememberedNew, RememberedSentence } from '../types.js';

/** Why a sentence was not taken, as an answer of the server. */
export class RememberedError extends Error {
  constructor(message: string, readonly statusCode: 400 | 404 | 409) {
    super(message);
  }
}

/**
 * What the person said about their work, word for word. It goes along with every question that is put to a plan, so it holds
 * for tidying, sorting and the maintenance agent alike. Only one that names a hidden group stays here, until that group shows.
 */
export class Remembered {
  constructor(private readonly store: Store, private readonly changed: () => void = () => undefined) {
    store.db.exec('CREATE TABLE IF NOT EXISTS remembered_sentences (id TEXT PRIMARY KEY, text TEXT NOT NULL, said_at TEXT NOT NULL)');
  }

  /** The newest first. */
  all(): RememberedSentence[] {
    return this.store.db.prepare('SELECT id, text, said_at AS at FROM remembered_sentences ORDER BY said_at DESC, rowid DESC').all() as unknown as RememberedSentence[];
  }

  /** Remembers a sentence, and gives it back as it is kept. The same ID again is the same sentence, also one that was removed since. */
  add({ id, text }: RememberedNew, at = new Date().toISOString()): string {
    const sentence = this.checked(text);
    const all = this.all();
    if (all.some((one) => one.id === id)) {
      this.change(id, sentence);
      return sentence;
    }
    if (all.length >= REMEMBERED_AT_MOST) throw new RememberedError(`There are ${REMEMBERED_AT_MOST} sentences already. Remove one first.`, 409);
    this.store.db.prepare('INSERT INTO remembered_sentences (id, text, said_at) VALUES (?, ?, ?)').run(id, sentence, at);
    this.changed();
    return sentence;
  }

  change(id: string, text: string): void {
    const sentence = this.checked(text);
    const { changes } = this.store.db.prepare('UPDATE remembered_sentences SET text = ?, said_at = ? WHERE id = ? AND text <> ?')
      .run(sentence, new Date().toISOString(), id, sentence);
    if (changes) this.changed();
    else if (!this.all().some((one) => one.id === id)) throw new RememberedError('This sentence is no longer there.', 404);
  }

  /** Gives back what was there, or null when nothing was. */
  remove(id: string): RememberedSentence | null {
    const was = this.all().find((one) => one.id === id) ?? null;
    if (!was) return null;
    this.store.db.prepare('DELETE FROM remembered_sentences WHERE id = ?').run(id);
    this.changed();
    return was;
  }

  private checked(text: string): string {
    const sentence = text.replace(/\s+/g, ' ').trim();
    if (!sentence) throw new RememberedError('Type something first.', 400);
    if (sentence.length > REMEMBERED_MAX) throw new RememberedError(`Keep it to ${REMEMBERED_MAX} characters.`, 400);
    return sentence;
  }
}
