import { useRef, useState, type Ref } from 'react';
import { Menu, MenuItem } from '@/components/comms/controls';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { localDateOffset, nextMondayLocalDate, tomorrowLocalDate } from '@/lib/api';
import { fieldTouchClass } from '@/lib/type-scale';
import { cn } from '@/lib/utils';
import { dayWords, NOT_NOW_DOES } from './logic';
import { RowButton } from './RowButton';

const NOT_NOW = 'Not now';
const dateOf = (day: string) => dayWords({ day, at: null });

/** The days that one press picks. On a Sunday tomorrow is that Monday. */
function nearDays(): { label: string; day: string }[] {
  const [tomorrow, monday] = [tomorrowLocalDate(), nextMondayLocalDate()];
  return [{ label: 'Tomorrow', day: tomorrow }, ...(monday === tomorrow ? [] : [{ label: 'Monday', day: monday }])];
}

interface NotNowMenuProps {
  /** The day that is chosen, null for none, and undefined while "Not now" is not chosen. */
  until: string | null | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  buttonRef: Ref<HTMLButtonElement>;
  roomy: boolean;
  loading: boolean;
  disabled: boolean;
  onPick: (until: string | null) => void;
  /** The person wants another day than those of the menu. */
  onOtherDay: () => void;
  onTakeBack: () => void;
  /** What it does with this one. */
  does?: string;
  /** It has to come back on a day. */
  needsDay?: boolean;
  /** The keyboard is back at the button once the menu is gone. */
  onFocus: () => void;
}

/**
 * The button that puts a question off. It asks until when, in a menu, so that nothing on the card moves. What was picked stands
 * on the button until it is sent.
 */
export function NotNowMenu({ until, open, onOpenChange, buttonRef, roomy, loading, disabled, onPick, onOtherDay, onTakeBack, does = NOT_NOW_DOES, needsDay = false, onFocus }: NotNowMenuProps) {
  const isChosen = until !== undefined;
  const days = nearDays();
  const near = days.findIndex(({ day }) => day === until);
  const other = until && near < 0 ? until : null;
  const checked = near >= 0 ? near : other ? days.length : until === null ? days.length + 1 : undefined;
  return (
    <Menu open={open && !disabled} onOpenChange={onOpenChange}>
      <DropdownTrigger
        ref={buttonRef}
        render={(
          <RowButton
            roomy={roomy}
            variant={isChosen ? 'primary' : 'ghost'}
            data-choice-button="hold"
            aria-pressed={isChosen}
            title={`Asks until when. ${does}`}
            loading={loading}
            disabled={disabled}
            onFocus={onFocus}
          >
            {until ? `${NOT_NOW} · ${dateOf(until)}` : NOT_NOW}
          </RowButton>
        )}
      />
      <MenuContent align="start" collisionPadding={12} checkedIndex={checked} className="w-[256px] max-w-[calc(100vw-24px)]">
        <DropdownLabel>I come back to this</DropdownLabel>
        {days.map(({ label, day }, index) => (
          <MenuItem key={label} index={index} label={label} hint={dateOf(day)} checked={checked === index} data-not-now={day} onSelect={() => onPick(day)} />
        ))}
        <MenuItem index={days.length} label="Pick a day" hint={other ? dateOf(other) : undefined} checked={other !== null} data-not-now="other" onSelect={onOtherDay} />
        {!needsDay && <MenuItem index={days.length + 1} label="Without a day" checked={until === null} data-not-now="none" onSelect={() => onPick(null)} />}
        <DropdownSeparator />
        {isChosen && <MenuItem index={days.length + 2} label="Take this answer back" data-not-now="back" onSelect={onTakeBack} />}
        <p className="px-2.5 pt-1 pb-1.5 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">{does}</p>
      </MenuContent>
    </Menu>
  );
}

interface DayFieldProps {
  roomy: boolean;
  disabled: boolean;
  /** The day that was picked before. */
  day: string | null | undefined;
  inputRef: Ref<HTMLInputElement>;
  onPick: (day: string) => void;
  onBack: () => void;
}

/** A day of the person's own. It goes nowhere before they press the button beside it. */
export function DayField({ roomy, disabled, day: before, inputRef, onPick, onBack }: DayFieldProps) {
  const [day, setDay] = useState(before ?? '');
  const [first, last] = [tomorrowLocalDate(), localDateOffset(365)];
  const isComing = day >= first && day <= last;
  return (
    <div data-other-day className={cn('mt-2 flex flex-wrap items-center', roomy ? 'gap-2' : 'gap-1.5')}>
      <input
        ref={inputRef}
        type="date"
        value={day}
        min={first}
        max={last}
        disabled={disabled}
        aria-label="The day you come back to this"
        onChange={(event) => setDay(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && isComing) onPick(day);
          if (event.key !== 'Escape' && event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === 'Escape') onBack();
        }}
        className={cn(
          'rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2.5 text-[13px] text-[var(--ink)] outline-none transition-[border-color,box-shadow] focus:border-[var(--brand)] focus:shadow-[0_0_0_3px_var(--brand-soft)] disabled:opacity-60',
          roomy ? 'h-11' : 'h-7 pointer-coarse:h-11',
          fieldTouchClass
        )}
      />
      <RowButton roomy={roomy} variant="primary" data-other-day-pick disabled={disabled || !isComing} onClick={() => onPick(day)}>
        {isComing ? `${NOT_NOW}, until ${dateOf(day)}` : 'Pick a day'}
      </RowButton>
      <RowButton roomy={roomy} variant="ghost" disabled={disabled} onClick={onBack}>
        Back
      </RowButton>
    </div>
  );
}

/** Moves the keyboard to the field of a day once the menu that opened it is gone, and opens the calendar where the browser lets a page do that. */
export function useDayField() {
  const field = useRef<HTMLInputElement | null>(null);
  const isWanted = useRef(false);
  return {
    field,
    wants: () => { isWanted.current = true; },
    /** The menu gives the keyboard back to its button. It goes on to the field. */
    onButtonFocus: () => {
      if (!isWanted.current || !field.current) return;
      isWanted.current = false;
      field.current.focus();
      try {
        field.current.showPicker();
      } catch {
        // The field works without it.
      }
    },
  };
}
