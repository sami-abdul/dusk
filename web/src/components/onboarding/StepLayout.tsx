import { useEffect, useRef, type ReactNode } from 'react';
import { ScenicBackdrop } from './ScenicBackdrop';

/**
 * One screen: editorial copy on the left, the twilight scene with its floating card on the right.
 * The title takes focus when the screen opens, so a screen reader starts there and the keys
 * (Enter, Space, Escape) reach the flow rather than a leftover button.
 */
export function StepLayout({
  step,
  title,
  copy,
  extra,
  foot,
  children,
}: {
  step: number;
  title: string;
  copy: ReactNode;
  extra?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
    // A phone scrolls all steps in one place, which stays where the step before was left.
    titleRef.current?.closest('.onb-stage-wrap')?.scrollTo(0, 0);
  }, []);
  // A screen that changes by itself may take the button away that had the focus. Then it is where a new screen has it.
  useEffect(() => {
    if (globalThis.document?.activeElement === globalThis.document?.body) titleRef.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <>
      <div className="onb-editorial">
        <div className="onb-ed-center">
          <h1 ref={titleRef} tabIndex={-1} className="onb-title" id={`onb-title-${step}`} data-onb-title>
            {title}
          </h1>
          <p className="onb-copy">{copy}</p>
          {extra && <div className="onb-extra">{extra}</div>}
        </div>
        {foot && <div className="onb-foot">{foot}</div>}
      </div>
      <div className="onb-scenic">
        <ScenicBackdrop step={step} />
        <div className="onb-scenic-content">{children}</div>
      </div>
    </>
  );
}
