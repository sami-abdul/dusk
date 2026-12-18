/** How the element that holds focus got it. */
export type FocusSource = 'pointer' | 'keyboard';

type Listenable = Pick<Document, 'addEventListener' | 'removeEventListener'> & {
  documentElement: { dataset: Record<string, string | undefined> };
  activeElement?: Pick<Element, 'contains'> | null;
};

const POINTER_EVENTS = ['pointerdown', 'mousedown', 'touchstart'] as const;
/** The capture phase, so a handler that stops the event further down cannot hide it. */
const CAPTURE = { capture: true } as const;

/**
 * Keeps `data-focus-from` on the root element: `pointer` when focus last moved after a pointer
 * press, `keyboard` when it moved after a key.
 *
 * `:focus-visible` cannot answer this for a control that focuses itself from script on mouse
 * down, as Radix tabs do. The browser calls script focus visible whenever a key was the last
 * thing pressed, so a focus ring drawn from it stays on a tab the operator clicked. The
 * stylesheet reads this mark to keep that ring for focus that arrived by keyboard.
 *
 * Returns a function that removes the listeners.
 */
export function trackFocusSource(doc: Listenable = document): () => void {
  let pointer = false;
  const mark = () => {
    const source: FocusSource = pointer ? 'pointer' : 'keyboard';
    doc.documentElement.dataset.focusFrom = source;
  };
  const onPointer = (event: Event) => {
    pointer = true;
    // Pressing the element that already holds focus moves nothing, so no focus event follows
    const target = event.target as Node | null;
    if (target && doc.activeElement?.contains(target)) mark();
  };
  const onKey = () => {
    pointer = false;
  };
  const onFocus = mark;

  for (const type of POINTER_EVENTS) doc.addEventListener(type, onPointer, CAPTURE);
  doc.addEventListener('keydown', onKey, CAPTURE);
  doc.addEventListener('focusin', onFocus, CAPTURE);
  return () => {
    for (const type of POINTER_EVENTS) doc.removeEventListener(type, onPointer, CAPTURE);
    doc.removeEventListener('keydown', onKey, CAPTURE);
    doc.removeEventListener('focusin', onFocus, CAPTURE);
  };
}
