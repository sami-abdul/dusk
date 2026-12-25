import { useSyncExternalStore } from 'react';

const onSight = (tell: () => void) => {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
  document.addEventListener('visibilitychange', tell);
  return () => document.removeEventListener('visibilitychange', tell);
};
const inSight = () => typeof document === 'undefined' || !document.hidden;

/** Whether somebody can see this window. What the person writes belongs into one that they see. */
export const useInSight = (): boolean => useSyncExternalStore(onSight, inSight, inSight);
