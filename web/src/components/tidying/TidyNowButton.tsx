import type { ComponentProps } from 'react';
import { BrushCleaning, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import type { IconComponent } from '@/lib/icon-context';
import { cn } from '@/lib/utils';

const Turning: IconComponent = ({ className, ...props }) => (
  <Loader2 {...props} className={cn(className, 'motion-safe:animate-spin')} />
);

export interface TidyNow {
  /** Tidying runs, whoever started it. */
  tidying: boolean;
  onClick: () => void;
}

interface Props extends TidyNow, Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'leadingIcon' | 'loading' | 'size'> {
  /** Only the icon, with its name on hover, where there is no room for the words. */
  iconOnly?: boolean;
}

/** "Tidy now", the same button in the sidebar, at the top of a phone and in Settings. */
export function TidyNowButton({ tidying, onClick, iconOnly = false, className, ...props }: Props) {
  const Icon = tidying ? Turning : BrushCleaning;
  const label = tidying ? 'Tidying…' : 'Tidy now';
  const button = {
    ...props,
    type: 'button' as const,
    // Not disabled while it runs: the keyboard would lose its place on it.
    'aria-disabled': tidying || undefined,
    'aria-busy': tidying || undefined,
    className: cn('aria-disabled:cursor-default', className),
    onClick: () => {
      if (!tidying) onClick();
    },
  };
  if (!iconOnly) return <Button {...button} size="compact" leadingIcon={Icon}>{label}</Button>;
  return (
    <Tooltip content={label}>
      <Button {...button} size="icon-compact" aria-label={label}><Icon /></Button>
    </Tooltip>
  );
}
