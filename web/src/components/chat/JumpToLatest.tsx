import { MessageScrollerButton } from '@/components/ui/message-scroller';

/**
 * The scroller's own "back to the end" button, held at the bottom of the view. The stock button
 * is positioned against the scrolling element, so on its own it rides away with the messages.
 * This zero-height sticky frame gives it a box that stays at the bottom edge. The button sits in
 * the right corner, where a chat keeps it and where left-aligned text rarely reaches.
 */
export function JumpToLatest() {
  return (
    <div data-jump-to-latest className="pointer-events-none sticky bottom-0 z-20 h-0">
      <MessageScrollerButton className="mr-3 ml-auto sm:mr-5" />
    </div>
  );
}
