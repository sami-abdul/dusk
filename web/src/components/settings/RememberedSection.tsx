import { REMEMBERED_AT_MOST, REMEMBERED_MAX } from '@dusk/shared';
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, RotateCw, Trash2 } from 'lucide-react';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { newTryId } from '@/lib/access-api';
import { failureText } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { momentWords } from '@/lib/comms-words';
import { subscribeMaintenance } from '@/lib/live-events';
import { rememberedApi } from '@/lib/maintenance-api';
import { fieldTouchClass } from '@/lib/type-scale';
import type { RememberedSentence } from '@/lib/types';
import { cn } from '@/lib/utils';

const FIELD = cn(
  'min-w-0 rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)]',
  fieldTouchClass
);

/** One sentence. A press on the pencil turns it into a field. */
function Sentence({ one, busy, nowMs, onChange, onRemove }: {
  one: RememberedSentence;
  busy: boolean;
  nowMs: number;
  /** Resolves with true once it is saved. */
  onChange: (text: string) => Promise<unknown>;
  onRemove: () => void;
}) {
  /** Null while nobody changes it. */
  const [typed, setTyped] = useState<string | null>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const close = () => {
    back.current = true;
    setTyped(null);
  };
  useEffect(() => {
    if (typed !== null || !back.current) return;
    back.current = false;
    pencil.current?.focus({ preventScroll: true });
  }, [typed]);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = typed?.trim();
    if (!text) return;
    if (text === one.text || (await onChange(text))) close();
  };
  if (typed !== null) {
    return (
      <form onSubmit={(event) => void save(event)} className="flex flex-col gap-2 px-5 py-3">
        <textarea
          autoFocus
          rows={2}
          value={typed}
          maxLength={REMEMBERED_MAX}
          aria-label="Change this sentence"
          onFocus={({ currentTarget: field }) => field.setSelectionRange(field.value.length, field.value.length)}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') void save(event as unknown as FormEvent);
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
          className={cn(FIELD, 'w-full resize-none py-1.5 text-[13px] leading-[20px]')}
        />
        <div className="flex gap-2">
          <Button type="submit" size="compact" variant="primary" loading={busy} disabled={!typed.trim()}>Save</Button>
          <Button type="button" size="compact" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
        </div>
      </form>
    );
  }
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-3">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="text-[13px] leading-[20px] text-[var(--ink)]">{one.text}</p>
        <p className="text-[12px] leading-[17px] text-[var(--ink-tertiary)]">You said this {momentWords(one.at, nowMs)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button ref={pencil} type="button" size="icon-compact" variant="ghost" aria-label={`Change: ${one.text}`} data-remembered-change disabled={busy} onClick={() => setTyped(one.text)}><Pencil /></Button>
        <Button type="button" size="icon-compact" variant="ghost" aria-label={`Remove: ${one.text}`} data-remembered-remove disabled={busy} onClick={onRemove}><Trash2 /></Button>
      </div>
    </div>
  );
}

/** What the person said about their work in general, word for word. It goes along with every question to the plan. */
export function RememberedSection() {
  const [sentences, setSentences] = useState<RememberedSentence[] | null>(null);
  const [lost, setLost] = useState(false);
  const [words, setWords] = useState('');
  const { isBusy, runAction } = useActionFeedback();
  /** Of two answers on their way the one to the later question counts. */
  const asked = useRef(0);
  const read = useCallback(async (from: () => Promise<RememberedSentence[]>) => {
    const turn = ++asked.current;
    const all = await from();
    if (turn !== asked.current) return;
    setSentences(all);
    setLost(false);
  }, []);
  const look = useCallback(() => void read(rememberedApi.read).catch(() => setLost(true)), [read]);
  useEffect(() => {
    look();
    return subscribeMaintenance(look);
  }, [look]);
  useAgainWhenBack(lost, look);

  const change = (id: string, refused: string, send: () => Promise<RememberedSentence[]>): Promise<boolean | undefined> =>
    runAction(id, refused, async () => {
      await read(send);
      return true;
    }, { onError: (err) => toast.error(refused, { description: failureText(err) }) });
  const remove = async (one: RememberedSentence) => {
    if (!(await change(one.id, 'The sentence was not removed', () => rememberedApi.remove(one.id)))) return;
    toast('Your plan forgets this', {
      description: one.text,
      action: { label: 'Undo', onAction: () => change(one.id, 'The sentence was not brought back', () => rememberedApi.restore(one)) },
    });
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    const text = words.trim();
    if (text && (await change('new', 'The sentence was not added', () => rememberedApi.restore({ id: newTryId(), text })))) setWords('');
  };
  const full = (sentences?.length ?? 0) >= REMEMBERED_AT_MOST;

  return (
    <section
      aria-labelledby="remembered-title"
      data-settings-remembered
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
    >
      <div className="px-5 py-4">
        <h2 id="remembered-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          What your plan knows about your work
        </h2>
        <p className="mt-0.5">What you tell the maintenance agent about your work in general stands here, word for word. Your plan reads it each time it tidies or sorts.</p>
        {!sentences && !lost && <SkeletonBone className="mt-3 h-3.5 w-3/5" />}
        {!sentences && lost && (
          <div role="alert" className="mt-2 flex flex-wrap items-center gap-2">
            <span>This could not be read.</span>
            <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCw} onClick={look}>Try again</Button>
          </div>
        )}
        {sentences?.length === 0 && <p className="mt-2" data-nothing-remembered>Nothing yet.</p>}
      </div>

      {sentences && sentences.length > 0 && (
        <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
          {sentences.map((one) => (
            <li key={one.id} data-remembered={one.id}>
              <Sentence
                one={one}
                busy={isBusy(one.id)}
                nowMs={Date.now()}
                onChange={(text) => change(one.id, 'The sentence was not changed', () => rememberedApi.change(one.id, text))}
                onRemove={() => void remove(one)}
              />
            </li>
          ))}
        </ul>
      )}

      {sentences && !full && (
        <form onSubmit={(event) => void add(event)} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--hairline)] px-5 py-3">
          <input
            aria-label="Something your plan should know"
            value={words}
            maxLength={REMEMBERED_MAX}
            placeholder="Example: Plane is Northwind's, Linear is ours"
            onChange={(event) => setWords(event.target.value)}
            className={cn(FIELD, 'h-8 flex-[1_1_12rem] pointer-coarse:h-11')}
          />
          <Button type="submit" size="compact" variant="secondary" loading={isBusy('new')} disabled={!words.trim()}>Add</Button>
        </form>
      )}
    </section>
  );
}
