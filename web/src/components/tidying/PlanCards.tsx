import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check } from 'lucide-react';
import { samePlan, type MaintenanceModelCandidate, type MaintenanceModelConfig, type TidyingPlans } from '@dusk/shared';
import { ProviderLogo } from '../ProviderLogo';
import { cardPick, fitPick, heldOrder, pickModelText, planOnScreen, planRoom, recommendedPlan, roomAgain, waitingText, withRoomOf } from './plans';
import './plan-cards.css';

/** Brings the card that this button is in into view, all of it. */
const showWhole = (button: HTMLElement | undefined) => button?.parentElement?.scrollIntoView?.({ block: 'nearest' });

/**
 * One large card per plan that can run tidying, for setup and for Settings: its logo, its name, the
 * model that would run, and how much is left in words and as a bar. No card is picked unless `pick`
 * names it, and picking one saves nothing: the button beside the sentence on what tidying sends does.
 *
 * A plan that cannot run now is listed with the reason. Its card takes no click, arrow key or Enter,
 * so it is never picked by accident. Its own button picks it.
 */
export function PlanCards({
  plans,
  pick,
  onPick,
  labelledBy,
  disabled = false,
  wide = false,
}: {
  plans: TidyingPlans;
  pick: MaintenanceModelConfig | null;
  onPick: (pick: MaintenanceModelConfig) => void;
  /** The id of the text that says what is being picked. */
  labelledBy: string;
  disabled?: boolean;
  /** Two cards beside each other where there is room, as in Settings. */
  wide?: boolean;
}) {
  /** The plan whose model and thinking level are open for a change. */
  const [changing, setChanging] = useState<string | null>(null);
  const cards = useRef(new Map<string, HTMLButtonElement>());
  const order = useRef<string[]>([]);
  /** The card the person pressed something on that makes it grow, until it is in view whole. */
  const pressed = useRef<string | null>(null);
  const picked = planOnScreen(plans, pick)?.plan.providerInstanceId ?? null;
  /** The model and thinking level a card stands for. The room it shows is that model's. */
  const onCard = (plan: MaintenanceModelCandidate) => (pick && plan.providerInstanceId === picked ? pick : cardPick(plan, plans.inUse));
  const shown = heldOrder(order.current, plans.candidates).map((plan) => withRoomOf(plan, onCard(plan).model));
  order.current = shown.map((plan) => plan.providerInstanceId);

  const recommended = recommendedPlan(plans);
  const pickable = shown.filter((plan) => plan.quota.healthy || plan.providerInstanceId === picked);
  const tabStop = picked ?? pickable[0]?.providerInstanceId;

  const choose = (plan: MaintenanceModelCandidate) => {
    if (disabled || plan.providerInstanceId === picked) return;
    setChanging(null);
    pressed.current = plan.providerInstanceId;
    onPick(cardPick(plan, plans.inUse));
  };

  // A card grows by its note and its buttons as it is picked, by its lists as they open, and by another
  // list or note as its model changes. One at the lower edge comes into view whole, so what the note says
  // about a plan that cannot run is read before the button is pressed, and no list is out of sight. Only
  // after a press here: a new list of plans, or a model saved in another window, never moves the page.
  useEffect(() => {
    if (!picked || pressed.current !== picked) return;
    pressed.current = null;
    showWhole(cards.current.get(picked));
  }, [changing, picked, pick?.model]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    // Only on a card: the arrow keys of the model lists stay their own.
    const from = shown.findIndex((plan) => plan.providerInstanceId === (event.target as Element).getAttribute('data-plan'));
    if (!step || from < 0) return;
    event.preventDefault();
    const after = shown.slice(from + 1);
    const before = shown.slice(0, from);
    const ahead = step > 0 ? [...after, ...before] : [...before.reverse(), ...after.reverse()];
    const next = ahead.find((plan) => pickable.includes(plan));
    if (!next) return;
    choose(next);
    cards.current.get(next.providerInstanceId)?.focus();
  };

  return (
    <div
      className="plan-cards"
      data-wide={wide || undefined}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
    >
      {shown.map((plan) => {
        const id = plan.providerInstanceId;
        const checked = id === picked;
        const blocked = !plan.quota.healthy && !checked;
        const mine = onCard(plan);
        const model = plan.models.find((m) => m.id === mine.model);
        const room = planRoom(plan);
        const again = roomAgain(plan);
        const waiting = checked ? waitingText(plan, plans.candidates) : null;
        /** What tidying runs on now, on the card that offers exactly that. */
        const now = plans.inUse && samePlan(fitPick(plan, plans.inUse), plans.inUse) ? plans.inUse : null;
        // "Default" is no level to pick, but the way back to a plan in use that was saved without one.
        const noLevel = mine.effort === null || (now?.model === mine.model && now.effort === null);
        // A single level is a choice too beside "Default".
        const levels = model?.efforts.length ? model.efforts.length + (noLevel ? 1 : 0) : 0;
        const canChange = checked && (plan.models.length > 1 || levels > 1);
        const changeModel = (id: string) => {
          const next = plan.models.find((m) => m.id === id);
          if (!next) return;
          pressed.current = plan.providerInstanceId;
          onPick({ ...mine, model: id, effort: next.efforts.some((e) => e.value === mine.effort) ? mine.effort : next.recommendedEffort });
        };
        return (
          <div key={id} className="plan-card" data-plan-card={id} data-state={checked ? 'picked' : blocked ? 'blocked' : undefined}>
            <button
              ref={(el) => {
                if (el) cards.current.set(id, el);
                else cards.current.delete(id);
              }}
              type="button"
              role="radio"
              className="plan-main"
              data-plan={id}
              aria-checked={checked}
              aria-disabled={blocked || disabled || undefined}
              tabIndex={id === tabStop ? 0 : -1}
              onClick={() => !blocked && choose(plan)}
            >
              <ProviderLogo driver={plan.driver} fallbackText={plan.shortBadge} fallbackColor={plan.accentColor} size={20} className="plan-logo" />
              <span className="plan-about">
                <span className="plan-name">
                  <span className="plan-name-text" title={plan.displayName}>{plan.displayName}</span>
                  {id === recommended && plan.quota.healthy && <span className="plan-tag" data-tone="brand">Recommended</span>}
                  {now && <span className="plan-tag">In use now</span>}
                </span>
                <span className="plan-model" data-plan-model>{pickModelText(plan, mine)}</span>
                {!plan.fixedPrice && !plan.unread && <span className="plan-model">May be billed by use</span>}
              </span>
              <span className="plan-dot" aria-hidden="true">{checked && <Check strokeWidth={3} />}</span>
              <span className="plan-room" data-tone={room.tone} data-plan-room>
                {room.pct !== null && (
                  <span className="plan-bar" aria-hidden="true">
                    <span style={{ width: `${room.pct}%` }} />
                  </span>
                )}
                <span className="plan-room-text">{room.text}</span>
              </span>
            </button>
            {(blocked || waiting || canChange) && (
              <div className="plan-more">
                {(waiting || again) && (
                  <span className="plan-note" data-plan-note>
                    {[waiting, again && `${again}.`].filter(Boolean).join(' ')}
                  </span>
                )}
                {blocked && (
                  <button
                    type="button"
                    className="plan-action"
                    data-plan-anyway={id}
                    aria-label={`Pick ${plan.displayName} anyway`}
                    disabled={disabled}
                    onClick={() => {
                      choose(plan);
                      // This button goes away with the pick, so the keyboard stays on its card.
                      cards.current.get(id)?.focus();
                    }}
                  >
                    Pick it anyway
                  </button>
                )}
                {canChange && (
                  <button
                    type="button"
                    className="plan-action"
                    data-plan-change
                    aria-expanded={changing === id}
                    disabled={disabled}
                    onClick={() => {
                      const open = changing !== id;
                      pressed.current = open ? id : null;
                      setChanging(open ? id : null);
                    }}
                  >
                    {plan.models.length > 1 ? 'Change model' : 'Change effort'}
                  </button>
                )}
              </div>
            )}
            {canChange && changing === id && (
              <div className="plan-options">
                {plan.models.length > 1 && (
                  <label>
                    Model
                    <select data-plan-model-select value={mine.model} disabled={disabled} onChange={(e) => changeModel(e.target.value)}>
                      {plan.models.map((m) => (
                        <option key={m.id} value={m.id}>{m.label}</option>
                      ))}
                    </select>
                  </label>
                )}
                {levels > 1 && (
                  <label>
                    Effort
                    <select data-plan-effort-select value={mine.effort ?? ''} disabled={disabled} onChange={(e) => onPick({ ...mine, effort: e.target.value || null })}>
                      {noLevel && <option value="">Default</option>}
                      {model!.efforts.map((e) => (
                        <option key={e.value} value={e.value}>{e.label}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
