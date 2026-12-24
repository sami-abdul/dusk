import type { CSSProperties } from 'react';
import { Users, type LucideIcon } from 'lucide-react';
import { avatarHue, initialsOf } from '@/components/chat/grouping';
import { cn } from '@/lib/utils';

/** A person's initials on a quiet tint of their own. A group shows a mark instead of initials. */
export function PersonAvatar({ name, letters = initialsOf(name), group = false, icon: Icon, className }: {
  name: string;
  /** In place of the initials, where two people side by side must not look the same. */
  letters?: string;
  group?: boolean;
  /** The channel the last word came by, at the foot. */
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <span
      data-person-avatar
      aria-hidden
      style={{ '--av-h': avatarHue(name) } as CSSProperties}
      className={cn(
        'relative inline-flex size-[34px] shrink-0 items-center justify-center rounded-full bg-[hsl(var(--av-h)_38%_90%)] text-[12px] leading-none tracking-[0.01em] text-[hsl(var(--av-h)_45%_26%)] select-none dark:bg-[hsl(var(--av-h)_22%_27%)] dark:text-[hsl(var(--av-h)_45%_86%)]',
        className
      )}
    >
      {group ? <Users className="size-[45%]" strokeWidth={1.8} /> : <span style={{ fontVariationSettings: '"wght" 580' }}>{letters}</span>}
      {Icon && (
        <span className="absolute -right-1 -bottom-0.5 inline-flex size-4 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--ink-secondary)] shadow-[0_0_0_1px_var(--hairline)]">
          <Icon className="size-2.5" strokeWidth={2} />
        </span>
      )}
    </span>
  );
}
