import { useEffect, useState } from 'react';
import { soundReady } from '@/lib/alert-sound';

/**
 * Whether the browser holds the sound back because nobody pressed anything in this page since it was opened.
 * It looks only while the sound is `wanted`.
 */
export function useSoundHeld(wanted: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!wanted || navigator.userActivation?.hasBeenActive) return;
    let over = false;
    const end = () => {
      over = true;
      setHeld(false);
    };
    void soundReady().then((ready) => { if (!over) setHeld(!ready); });
    // Once the press is done, and not as it begins: the line goes then, and what stands under it moves up.
    const presses = ['click', 'keyup'] as const;
    for (const press of presses) window.addEventListener(press, end, { capture: true });
    return () => {
      for (const press of presses) window.removeEventListener(press, end, { capture: true });
      end();
    };
  }, [wanted]);
  return held;
}
