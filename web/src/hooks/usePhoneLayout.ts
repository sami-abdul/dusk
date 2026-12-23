import { useSyncExternalStore } from 'react';

/**
 * A phone, upright or on its side. Width alone cannot tell: a turned phone is as wide as a small
 * tablet, and only its height and the finger give it away.
 */
export const PHONE_QUERY =
  '(max-width: 767.98px), (max-width: 1023.98px) and (max-height: 500px) and (pointer: coarse)';

const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
const read = () => canMatch() && window.matchMedia(PHONE_QUERY).matches;
const subscribe = (onChange: () => void) => {
  if (!canMatch()) return () => {};
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

export const usePhoneLayout = (): boolean => useSyncExternalStore(subscribe, read, read);
