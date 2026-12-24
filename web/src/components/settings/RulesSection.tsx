import { type FormEvent, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import { Button } from '@/components/ui/button';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { api, failureText } from '@/lib/api';
import { isRefused } from '@/lib/card-moves';
import { movedByRules, ruleReason, ruleSentence } from '@/lib/rules';
import { fieldTouchClass } from '@/lib/type-scale';
import type { DashboardSnapshot, PreferenceRule } from '@/lib/types';
import { cn } from '@/lib/utils';

/** What becomes of later cards by itself, a sentence for each rule. */
export function RulesSection({ snapshot, onSnapshot }: {
  snapshot: Pick<DashboardSnapshot, 'rules' | 'cards' | 'workspaces' | 'contextVisibility'>;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
}) {
  const { rules, cards } = snapshot;
  const [words, setWords] = useState('');
  const { isBusy, runAction } = useActionFeedback();
  /** Undo stands in a notice, and is pressed when the cards are no longer as they were when it came. */
  const latest = useRef(cards);
  latest.current = cards;

  const change = (id: string, done: string, send: () => Promise<{ snapshot: DashboardSnapshot }>, undo?: () => unknown): Promise<boolean | undefined> =>
    runAction(id, done, async () => {
      const before = latest.current;
      const after = (await send()).snapshot;
      onSnapshot(after);
      toast(`Rule ${done}`, { description: movedByRules(before, after.cards), action: undo && { label: 'Undo', onAction: undo } });
      return true;
    }, {
      onError: (err) => toast.error(`The rule was not ${done}`, {
        description: failureText(err),
        // The words of a new rule are still in their field. A deleted one is nowhere else any more.
        action: id === 'new' || isRefused(err) ? undefined : { label: 'Try again', onAction: () => change(id, done, send, undo) },
      }),
    });

  const remove = (rule: PreferenceRule) =>
    change(rule.id, 'deleted', () => api.deleteRule(rule.id), () => change(rule.id, 'brought back', () => api.addRule(rule)));
  const add = async (event: FormEvent) => {
    event.preventDefault();
    const matchValue = words.trim();
    if (!matchValue) return;
    if (await change('new', 'added', () => api.addRule({ ruleType: 'suppress', matchField: 'keyword', matchValue }))) setWords('');
  };

  return (
    <section
      aria-labelledby="rules-title"
      data-settings-rules
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
    >
      <div className="px-5 py-4">
        <h2 id="rules-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          Rules for cards
        </h2>
        <p className="mt-0.5">
          A rule hides later cards, or gives them a priority. You make one from the notice after you hide a card, and when you
          change the priority of a card. No rule hides an alert or a sign-in.
        </p>
        {rules.length === 0 && <p className="mt-2" data-no-rules>There are no rules yet.</p>}
      </div>

      {rules.length > 0 && (
        <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
          {rules.map((rule) => {
            const says = ruleSentence(rule, snapshot);
            const reason = ruleReason(rule);
            const busy = isBusy(rule.id);
            return (
              <li key={rule.id} data-rule-row={rule.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className={cn('text-[13px] leading-[20px]', rule.active ? 'text-[var(--ink)]' : 'text-[var(--ink-tertiary)]')}>{says}</p>
                  {reason && <p>You wrote: “{reason}”</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span aria-hidden>{rule.active ? 'On' : 'Off'}</span>
                  <ToggleSwitch
                    checked={rule.active}
                    disabled={busy}
                    busy={busy}
                    label={says}
                    dataAttr={rule.id}
                    onChange={(on) => void change(rule.id, `turned ${on ? 'on' : 'off'}`, () => api.toggleRule(rule.id, on))}
                  />
                  <Button
                    type="button"
                    size="icon-compact"
                    variant="ghost"
                    aria-label={`Delete this rule: ${says}`}
                    data-rule-delete={rule.id}
                    disabled={busy}
                    onClick={() => void remove(rule)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form onSubmit={(event) => void add(event)} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--hairline)] px-5 py-3">
        <label htmlFor="rule-words">Hide cards with the words</label>
        <input
          id="rule-words"
          value={words}
          maxLength={200}
          placeholder="Example: staging notice"
          onChange={(event) => setWords(event.target.value)}
          className={cn(
            'h-8 min-w-0 flex-[1_1_12rem] rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] pointer-coarse:h-11',
            fieldTouchClass
          )}
        />
        <Button type="submit" size="compact" variant="secondary" loading={isBusy('new')} disabled={!words.trim()}>
          Add rule
        </Button>
      </form>
    </section>
  );
}
