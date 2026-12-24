import { useEffect, useRef, useState, type ReactNode } from 'react';

/** As long as something takes to fold. What it holds stays drawn until then. */
export const FOLD_MS = 260;

/** What unfolds under its line. It leaves with the motion and not before it, and nothing of it is drawn while it is closed. */
export function Fold({ open, children }: { open: boolean; children?: ReactNode }) {
  const inside = useRef<ReactNode>(null);
  const [folding, setFolding] = useState(false);
  if (open) inside.current = children;
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    setFolding(!open);
    if (open) return;
    const timer = setTimeout(() => setFolding(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open]);
  const drawn = open || folding || was.current;
  return <div className="work-more" inert={!open}><div>{drawn && <div>{inside.current}</div>}</div></div>;
}
