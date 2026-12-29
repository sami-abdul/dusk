import { isInsideT3 } from '@/lib/inside-t3';
import { useMediaQuery } from './useMediaQuery';

/**
 * A phone, upright or on its side. Width alone cannot tell: a turned phone is as wide as a small
 * tablet, and only its height and the finger give it away. In T3's window the page is never a phone, however narrow.
 */
export const PHONE_QUERY = isInsideT3() ? 'not all'
  : '(max-width: 767.98px), (max-width: 1023.98px) and (max-height: 500px) and (pointer: coarse)';

/**
 * From when on two parts of a page stand side by side, and three. In T3's window the page has no side bar of its own, so
 * it has that room sooner. `lg` and `xl` in `index.css` are the same widths.
 */
export const TWO_QUERY = isInsideT3() ? '(min-width: 760px)' : '(min-width: 1024px)';
export const THREE_QUERY = isInsideT3() ? '(min-width: 1044px)' : '(min-width: 1280px)';

export const usePhoneLayout = (): boolean => useMediaQuery(PHONE_QUERY);
