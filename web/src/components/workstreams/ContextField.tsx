import { BRAND, WORK_CONTEXT_MAX } from '@dusk/shared';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { NotebookPen, Plus } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ApiError } from '@/lib/api';
import { errorWords } from '@/lib/comms-words';
import { cn } from '@/lib/utils';
import { forgetTypedContext, keepTypedContext, typedContext } from '@/lib/work-context-typed';
import { MORE_IN_PANEL } from './PanelFailed';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const HINT = `What is this about, and what belongs to it? ${BRAND.name} reads this when it sorts your work.`;
/** From here on the field says how much room is left. */
const NEARLY_FULL = WORK_CONTEXT_MAX - 200;
const SAVED_MS = 2_500;
/** The texts on their way to the server, also of a field that was closed since. One that opens meanwhile waits for its own. */
const underWay = new Map<string, Promise<Sent>>();
/** The fields on the page, by the same key: `join` tells one of such a text, `save` sends what stands unsaved in it. */
const fields = new Map<string, { join: () => void; save: () => void }>();

interface Sent {
  /** Null when it was saved. */
  error: unknown;
  /** What the server has, as far as this window knows. */
  stored: string | null;
}

/**
 * For whoever leaves the page: sends what stands unsaved in its fields, and waits until no text is on its way any more.
 * Resolves with what the server said to those that it did not take, by kind and ID.
 */
export async function saveContexts(): Promise<Map<string, unknown>> {
  for (const { save } of [...fields.values()]) save();
  const sent = await Promise.all([...underWay].map(async ([own, turn]) => [own, (await turn).error] as const));
  return new Map(sent.filter(([, error]) => error));
}

const TEXT = 'text-[13px] leading-[19px] max-md:text-[14px] max-md:leading-[20px]';

export interface ContextFieldProps {
  kind: 'work' | 'group';
  id: string;
  name: string;
  value: string | null;
  /** What a tool says about it. It stands there as long as the person wrote nothing. */
  about?: string | null;
  /** The menu or the key asks to write in it. */
  asked: boolean;
  onAsked: () => void;
  /** Resolves with the error when it was not saved. */
  onSave: (text: string | null, was: string | null) => Promise<unknown>;
  /** The person has left it, and nothing of theirs is unsaved. */
  onDone?: () => void;
}

/** What the person says it is about. It saves when they leave the field, and what they typed is never lost. */
export function ContextField({ kind, id, name, value, about = null, asked, onAsked, onSave, onDone }: ContextFieldProps) {
  const own = `${kind}:${id}`;
  const [left] = useState(() => typedContext(kind, id));
  const [writing, setWriting] = useState(left !== null || asked);
  const [text, setText] = useState(left?.text ?? value ?? '');
  /** What stood there when they began, so that nobody writes over another window. */
  const [was, setWas] = useState(left ? left.was : value);
  const [state, setState] = useState<'typing' | 'saving' | 'failed' | 'changed'>(() => (!left ? 'typing' : underWay.has(own) ? 'saving' : 'failed'));
  const [why, setWhy] = useState(left ? 'You typed this here, and it is not saved yet.' : '');
  const [saved, setSaved] = useState(false);
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const shown = useRef<HTMLParagraphElement>(null);
  /** The caret goes into the field as soon as that is drawn. */
  const caret = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const write = () => {
    caret.current = true;
    if (writing) return;
    setText(value ?? '');
    setWas(value);
    setState('typing');
    setWriting(true);
  };
  useIsoLayoutEffect(() => {
    if (!asked) return;
    onAsked();
    write();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  // Before the next key is pressed, and while the tap still counts that brings up the keyboard of a phone
  useIsoLayoutEffect(() => {
    const el = field.current;
    if (!el || !caret.current) return;
    caret.current = false;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });

  // As high as its words, until the panel would be nothing else
  useIsoLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text, writing]);
  useIsoLayoutEffect(() => {
    const el = shown.current;
    if (el && !whole) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [value, writing, whole]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const close = () => {
    setWriting(false);
    onDone?.();
  };
  const inField = () => {
    const at = document.activeElement as HTMLElement | null;
    return (alive.current && at === field.current) || at?.dataset?.workContextField === own;
  };
  /** Sends it, and after it what was typed meanwhile. */
  const send = async (before: string | null, next: string | null): Promise<Sent> => {
    for (;;) {
      const error = await onSave(next, before);
      if (error) return { error, stored: before };
      const typed = typedContext(kind, id);
      const newer = typed && (typed.text.trim() || null);
      if (!typed || newer === next) {
        forgetTypedContext(kind, id);
        return { error: null, stored: next };
      }
      // Somebody who went back into the field has typed something else by now, on top of what the server has just taken
      keepTypedContext(kind, id, { text: typed.text, was: next });
      if (inField()) return { error: null, stored: next };
      if (alive.current) setState('saving');
      [before, next] = [next, newer];
    }
  };
  const settled = ({ error, stored }: Sent) => {
    setWas(stored);
    if (error) {
      setWhy(errorWords(error));
      setState(error instanceof ApiError && error.status === 409 ? 'changed' : 'failed');
      return;
    }
    setSaved(true);
    setState('typing');
    if (!inField()) close();
  };
  const save = async (seen = was) => {
    // What was typed since then goes out after the one that is on its way
    if (underWay.has(own)) return;
    const next = text.trim() || null;
    if (next === seen) {
      forgetTypedContext(kind, id);
      close();
      return;
    }
    setState('saving');
    const turn = send(seen, next).finally(() => underWay.delete(own));
    underWay.set(own, turn);
    const sent = await turn;
    if (alive.current) settled(sent);
    // The field that took its place says so itself
    else if (sent.error && !fields.has(own)) toast.error(`The context of “${name}” is not saved`, { description: 'Open it again. What you typed is still there.' });
  };
  // Closed and opened again while its text was on its way. What another one sent as it went is on its way only now.
  useEffect(() => {
    let here = true;
    const join = () => {
      const turn = underWay.get(own);
      if (!turn) return;
      // The one before it may have been typed in after this one was drawn
      const typed = typedContext(kind, id);
      if (typed) {
        setText(typed.text);
        setWas(typed.was);
        setWriting(true);
      }
      setState('saving');
      void turn.then((sent) => {
        if (here) settled(sent);
      });
    };
    join();
    const entry = { join, save: () => { if (sends.current) void latest.current(); } };
    fields.set(own, entry);
    return () => {
      here = false;
      if (fields.get(own) === entry) fields.delete(own);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latest = useRef(save);
  latest.current = save;
  const unsent = useRef(false);
  unsent.current = writing && state === 'typing' && (text.trim() || null) !== was;
  /** Not while it asks which of two texts stays: that is for the person to say. */
  const sends = useRef(false);
  sends.current = writing && state !== 'changed';
  // A press on Undo in a note takes the field away while the person is still in it
  useEffect(() => () => {
    if (!unsent.current) return;
    void latest.current();
    // As a window gets wide, the next one stands beside the list before this one has slid away
    fields.get(own)?.join();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!writing) return;
    const away = () => {
      if (document.hidden && document.activeElement === field.current) void latest.current();
    };
    document.addEventListener('visibilitychange', away);
    return () => document.removeEventListener('visibilitychange', away);
  }, [writing]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.metaKey || event.ctrlKey))) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.blur();
  };

  if (writing) {
    const room = WORK_CONTEXT_MAX - text.length;
    return (
      <section data-work-context="writing" className="px-2 pt-3 pb-1">
        <h3 className="flex items-baseline justify-between text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          Context
          <span role="status" className="text-[11.5px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>
            {state === 'saving' ? 'Saving' : text.length > NEARLY_FULL ? `${room.toLocaleString('en')} characters left` : ''}
          </span>
        </h3>
        <textarea
          ref={field}
          data-work-context-field={own}
          aria-label={`Context of ${name}`}
          value={text}
          maxLength={WORK_CONTEXT_MAX}
          rows={4}
          placeholder={HINT}
          className={cn(
            TEXT,
            'mt-1.5 block max-h-[min(340px,45dvh)] min-h-[96px] w-full resize-none overflow-y-auto rounded-[9px] border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 py-2 text-[var(--ink)] outline-none placeholder:text-[var(--ink-tertiary)] focus:border-[var(--brand)]'
          )}
          onChange={(event) => {
            setText(event.target.value);
            setState('typing');
            // Typed back to what stands there, nothing is left to save. While a text is on its way, that is an answer to it.
            if ((event.target.value.trim() || null) === was && !underWay.has(own)) forgetTypedContext(kind, id);
            else keepTypedContext(kind, id, { text: event.target.value, was });
          }}
          onBlur={() => {
            // Leaving it a second time does not answer the question that stands under it
            if (state === 'typing') void save();
          }}
          onKeyDown={onKeyDown}
        />
        {state === 'failed' && (
          <div role="alert" data-work-context-failed className="mt-1.5 flex items-start justify-between gap-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
            <span className="pt-[5px]">{why}</span>
            <Button type="button" variant="secondary" className="shrink-0" onClick={() => void save()}>Save it</Button>
          </div>
        )}
        {state === 'changed' && (
          <div role="alert" data-work-context-changed className="mt-2 rounded-[9px] bg-[var(--surface-subtle)] px-2.5 py-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
            <p>{!value ? 'Another window emptied this while you wrote.' : value === was ? 'Another window changed this while you wrote.' : 'Another window changed this while you wrote. It says there:'}</p>
            {value && value !== was && <p className="mt-1 max-h-32 overflow-y-auto break-words whitespace-pre-wrap text-[var(--ink)]">{value}</p>}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setWas(value);
                  void save(value);
                }}
              >
                Keep mine
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  forgetTypedContext(kind, id);
                  close();
                }}
              >
                {value ? 'Take the other one' : 'Leave it empty'}
              </Button>
            </div>
          </div>
        )}
      </section>
    );
  }
  if (!value) {
    return (
      <div data-work-context="empty">
        {about && <p className={cn(TEXT, 'px-2 pt-1.5 text-[var(--ink-secondary)]')}>{about}</p>}
        <Button type="button" variant="ghost" leadingIcon={Plus} className={cn(MORE_IN_PANEL, 'mt-1')} onClick={write}>Add context</Button>
      </div>
    );
  }
  return (
    <section data-work-context="written" className="px-2 pt-3 pb-1">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>Context</h3>
        {saved && <span role="status" className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">Saved</span>}
        <Button type="button" size="icon-compact" variant="ghost" aria-label="Edit context" className="-my-1.5 -mr-1.5" onClick={write}><NotebookPen /></Button>
      </div>
      <p
        ref={shown}
        title="Press to change it"
        className={cn(TEXT, 'mt-0.5 cursor-text break-words whitespace-pre-wrap text-[var(--ink)]', !whole && 'line-clamp-6')}
        onClick={() => {
          // Somebody who marks a few words of it wants to copy them
          if (!window.getSelection()?.toString()) write();
        }}
      >
        {value}
      </p>
      {cut && !whole && <Button type="button" variant="ghost" className="-ml-3 max-md:-ml-4 pointer-coarse:-ml-4" onClick={() => setWhole(true)}>Show all of it</Button>}
    </section>
  );
}
