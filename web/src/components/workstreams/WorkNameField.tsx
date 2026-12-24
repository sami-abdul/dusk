import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { WORK_NAME_MAX } from '@dusk/shared';

/**
 * The field that a name turns into when it is changed. Enter saves, and so does leaving the field. Escape
 * keeps the old name. It stays until the name is saved, and says why when that did not work.
 */
export function WorkNameField({ name, label, className, saver, onSave, onKeep }: {
  name: string;
  label: string;
  className?: string;
  /**
   * Filled while the field is open, for a page that a button leads away from. It saves what is typed, and
   * answers whether the page can go. Asked again about a name that was not saved, it lets the page go.
   */
  saver?: RefObject<(() => Promise<boolean>) | null>;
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
  /** The save on its way, or what closed the field. Read by the next event, which can come before the next render. */
  const over = useRef<Promise<boolean> | null>(null);
  const problemId = useId();

  const send = async (byKey: boolean): Promise<boolean> => {
    const next = typed.trim();
    if (!next || next === name) {
      onKeep(byKey);
      return true;
    }
    setBusy(true);
    setProblem(null);
    const why = await onSave(next, byKey);
    if (why === null) return true;
    over.current = null;
    setBusy(false);
    setProblem(why);
    return false;
  };
  const save = (byKey: boolean) => (over.current ??= send(byKey));
  useEffect(() => {
    if (!saver) return;
    saver.current = () => (problem === null ? save(false) : Promise.resolve(true));
    return () => { saver.current = null; };
  });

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
        onChange={(event) => {
          setTyped(event.target.value);
          setProblem(null);
        }}
        onKeyDown={(event) => {
          // The Enter that picks a word from a list of characters is not this field's. Safari marks it only by its number.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          event.preventDefault();
          if (event.key === 'Enter') void save(true);
          else if (!over.current) {
            over.current = Promise.resolve(true);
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
