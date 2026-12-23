import { useCallback, useEffect, useState } from 'react';

/** True for this long after each call, so a press shows that it worked however fast the answer came. */
export function useMoment(ms: number): [boolean, () => void] {
  const [calls, setCalls] = useState(0);
  useEffect(() => {
    if (calls === 0) return;
    const timer = setTimeout(() => setCalls(0), ms);
    return () => clearTimeout(timer);
  }, [calls, ms]);
  return [calls > 0, useCallback(() => setCalls((n) => n + 1), [])];
}
