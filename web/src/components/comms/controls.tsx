import { useSyncExternalStore, type ComponentProps } from 'react';
import { Button as StockButton } from '@/components/ui/button';
import { DropdownMenu } from '@/components/ui/dropdown';
import { MenuItem as StockMenuItem } from '@/components/ui/menu-item';
import { TabsItem as StockTabsItem } from '@/components/ui/tabs';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { cn } from '@/lib/utils';

/**
 * The controls of this screen. Beside a mouse they are small. Where a finger works them, on a phone
 * and on a tablet, each one is at least 44px high.
 */

const FINGER_QUERY = `${PHONE_QUERY}, (pointer: coarse)`;
const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
const read = () => canMatch() && window.matchMedia(FINGER_QUERY).matches;
const subscribe = (onChange: () => void) => {
  if (!canMatch()) return () => {};
  const query = window.matchMedia(FINGER_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

export const useFingers = (): boolean => useSyncExternalStore(subscribe, read, read);

const isIcon = (size: ComponentProps<typeof StockButton>['size']) => size === 'icon' || size === 'icon-compact';

export function Button({ size = 'compact', className, ...props }: ComponentProps<typeof StockButton>) {
  if (!useFingers()) return <StockButton {...props} size={size} className={className} />;
  return isIcon(size)
    ? <StockButton {...props} size="icon" className={cn('size-11', className)} />
    : <StockButton {...props} size="default" className={cn('h-11', className)} />;
}

export function Menu(props: Omit<ComponentProps<typeof DropdownMenu>, 'size'>) {
  return <DropdownMenu {...props} size={useFingers() ? 'default' : 'compact'} />;
}

export function MenuItem({ className, ...props }: ComponentProps<typeof StockMenuItem>) {
  return <StockMenuItem {...props} className={cn(useFingers() && 'h-11', className)} />;
}

/** A tab keeps its height, because the open one is a filled pill. The finger hits the space around it too. */
export function TabsItem({ className, ...props }: ComponentProps<typeof StockTabsItem>) {
  return <StockTabsItem {...props} className={cn(useFingers() && "after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']", className)} />;
}

export const useTabSize = () => (useFingers() ? 'default' : 'compact');
