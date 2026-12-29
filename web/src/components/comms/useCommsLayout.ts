import { useEffect, useState } from 'react';
import { PHONE_QUERY, THREE_QUERY, TWO_QUERY } from '@/hooks/usePhoneLayout';

/**
 * How much room the screen has. `wide`: three columns. `folded`: people and conversation, and the
 * panel opens over the page. `single` and `phone`: one column at a time; on a phone the
 * conversation covers the whole display and the panel comes up from below.
 */
export type CommsLayout = 'wide' | 'folded' | 'single' | 'phone';

/** The first one that fits. */
const STEPS: readonly [CommsLayout, string][] = [
  ['phone', PHONE_QUERY],
  ['wide', THREE_QUERY],
  ['folded', TWO_QUERY],
];

const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
const read = (): CommsLayout =>
  canMatch() ? STEPS.find(([, query]) => window.matchMedia(query).matches)?.[0] ?? 'single' : 'wide';

export const hasTwoColumns = (layout: CommsLayout) => layout === 'wide' || layout === 'folded';

export function useCommsLayout(): CommsLayout {
  const [layout, setLayout] = useState(read);
  useEffect(() => {
    if (!canMatch()) return;
    const queries = STEPS.map(([, query]) => window.matchMedia(query));
    const onChange = () => setLayout(read());
    onChange();
    for (const query of queries) query.addEventListener('change', onChange);
    return () => {
      for (const query of queries) query.removeEventListener('change', onChange);
    };
  }, []);
  return layout;
}
