import { useMediaQuery } from './useMediaQuery';

/**
 * A phone, upright or on its side. Width alone cannot tell: a turned phone is as wide as a small
 * tablet, and only its height and the finger give it away.
 */
export const PHONE_QUERY =
  '(max-width: 767.98px), (max-width: 1023.98px) and (max-height: 500px) and (pointer: coarse)';

export const usePhoneLayout = (): boolean => useMediaQuery(PHONE_QUERY);
