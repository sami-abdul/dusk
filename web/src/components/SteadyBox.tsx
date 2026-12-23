import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Keeps its height while a text field inside measures itself. A field that grows with its text
 * shrinks for a moment to find its height. Without this the messages above get that room, the
 * browser pulls their scroll position back, and one typed letter moves the conversation off its end.
 */
export function SteadyBox({ children }: { children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useIsoLayoutEffect(() => {
    const [box, content] = [boxRef.current, contentRef.current];
    if (!box || !content || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const hold = () => {
      box.style.minHeight = `${content.offsetHeight}px`;
    };
    hold();
    // One frame later, so the box never changes size inside the observer's own round
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(hold);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={boxRef}>
      <div ref={contentRef} className="flow-root">{children}</div>
    </div>
  );
}
