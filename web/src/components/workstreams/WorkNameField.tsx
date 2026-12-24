import { useId, useRef, useState } from 'react';
import { WORK_NAME_MAX } from '@dusk/shared';

/**
 * The field that a name turns into when it is changed. Enter saves, and so does leaving the field. Escape
 * keeps the old name. It stays until the name is saved, and says why when that did not work.
 */
export function WorkNameField({ name, label, className, onSave, onKeep }: {
  name: string;
  label: string;
  className?: string;
  /**
   * Saves, and answers with why not, or with null once it is saved. `byKey` says that Enter did it, so the
   * keyboard has to stay in this place.
   */
  onSave: (name: string, byKey: boolean) => Promise<string | null>;
  /** The old name stays. */
  onKeep: (byKey: boolean) => void;
}) {
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Read by the next event, which can come before the next render. */
  const over = useRef(false);
  const problemId = useId();

  const save = async (byKey: boolean) => {
    if (over.current) return;
    over.current = true;
    const next = typed.trim();
    if (!next || next === name) return onKeep(byKey);
    setBusy(true);
    setProblem(null);
    const why = await onSave(next, byKey);
    if (why === null) return;
    over.current = false;
    setBusy(false);
    setProblem(why);
  };

  return (
    <span className={className}>
      <input
        type="text"
        value={typed}
        aria-label={label}
        aria-invalid={problem !== null || undefined}
        aria-describedby={problem !== null ? problemId : undefined}
        aria-busy={busy || undefined}
        readOnly={busy}
        maxLength={WORK_NAME_MAX}
        autoComplete="off"
        enterKeyHint="done"
        autoFocus
        onFocus={(event) => { if (typed === name) event.currentTarget.select(); }}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          // The Enter that picks a word from a list of characters is not this field's. Safari marks it only by its number.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          event.preventDefault();
          if (event.key === 'Enter') void save(true);
          else if (!over.current) {
            over.current = true;
            onKeep(true);
          }
        }}
        onBlur={(event) => {
          // Another program came to the front, and the field still has its place.
          if (document.activeElement !== event.currentTarget) void save(false);
        }}
      />
      {problem !== null && <span id={problemId} role="alert">{problem}</span>}
    </span>
  );
}
