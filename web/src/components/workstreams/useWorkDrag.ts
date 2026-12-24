import { useCallback, useEffect, useRef, type DragEvent as DragStart, type RefObject } from 'react';

/** A workstream out of the list, or a repository or project out of the panel. */
export interface Dragged {
  kind: 'work' | 'place';
  id: string;
}

export interface WorkDragActs {
  /** What the small card beside the mouse says. Null when this cannot be dragged. */
  nameOf: (what: Dragged) => string | null | undefined;
  /** Whether it can be put on this group, or on this workstream. */
  takes: (what: Dragged, target: string) => boolean;
  onDrop: (what: Dragged, target: string) => void;
}

/** A workstream goes onto a group, a repository or project onto a workstream. */
const TARGET = { work: '[data-work-group]', place: '[data-work-row]' };
const LINE = '[data-work-group-line], .work-row, .work-fold';

/**
 * Dragging with the browser's own means, so that it scrolls the list and Escape ends it. The marks go straight onto the
 * lines: a drag crosses many of them, and nothing in them changes. Give what it returns to the page as `onDragStart`.
 * `under` holds the line under the mouse until the drag is over, because the browser says nothing else of the mouse then.
 */
export function useWorkDrag(acts: WorkDragActs, under: RefObject<HTMLElement | null>): (event: DragStart<HTMLElement>) => void {
  const latest = useRef(acts);
  latest.current = acts;
  const stop = useRef(() => {});
  /** A finger that rests on a line gets a menu and drags nothing, also on a computer with a mouse. */
  const finger = useRef(false);
  useEffect(() => {
    const onDown = ({ pointerType }: PointerEvent) => { finger.current = pointerType === 'touch'; };
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      stop.current();
    };
  }, []);

  return useCallback((event) => {
    const page = event.currentTarget;
    const from = event.target instanceof Element ? event.target : null;
    const place = from?.closest<HTMLElement>('[data-work-place-line]');
    // A link inside a row is dragged by itself, as anywhere else
    const line = place ?? (from?.matches('.work-row') ? from.closest<HTMLElement>('[data-work-row]') : null);
    if (!line) return;
    if (finger.current) {
      event.preventDefault();
      return;
    }
    const what: Dragged = place ? { kind: 'place', id: place.dataset.workPlaceLine! } : { kind: 'work', id: line.dataset.workRow! };
    const name = latest.current.nameOf(what);
    if (!name) return;
    stop.current();

    const { dataTransfer } = event;
    dataTransfer.effectAllowed = 'all';
    // Without any data some browsers start no drag. No field takes this kind.
    dataTransfer.setData('application/x-workstream', what.id);
    const card = Object.assign(document.createElement('div'), { className: 'work-card', textContent: name });
    document.body.append(card);
    dataTransfer.setDragImage(card, 14, 17);

    let over: HTMLElement | null = null;
    const mark = (next: HTMLElement | null) => {
      if (next === over) return;
      over?.removeAttribute('data-work-over');
      next?.setAttribute('data-work-over', '');
      over = next;
    };
    const targetOf = ({ target }: DragEvent) => {
      const found = target instanceof Element ? target.closest<HTMLElement>(TARGET[what.kind]) : null;
      const id = found?.dataset.workGroup ?? found?.dataset.workRow;
      return found && id && page.contains(found) && latest.current.takes(what, id) ? { found, id } : null;
    };
    let begun = false;
    const onOver = (moved: DragEvent) => {
      begun = true;
      const target = targetOf(moved);
      mark(target?.found ?? null);
      under.current = moved.target instanceof Element ? moved.target.closest<HTMLElement>(LINE) : null;
      // Also where nothing takes it, or else a repository that is let go there opens in place of the page in some browsers
      moved.preventDefault();
      if (moved.dataTransfer) moved.dataTransfer.dropEffect = target ? 'move' : 'none';
    };
    const onDrop = (dropped: DragEvent) => {
      dropped.preventDefault();
      const target = targetOf(dropped);
      if (target) latest.current.onDrop(what, target.id);
      end();
    };
    // Nobody reports the end when the dragged line left the page meanwhile, but the mouse moves again only then
    const onMove = () => { if (begun) end(); };
    // The browser takes its picture of the card and of the line first
    const drawn = requestAnimationFrame(() => {
      card.remove();
      page.dataset.workDragging = what.kind;
      line.dataset.workTaken = '';
    });
    const end = () => {
      cancelAnimationFrame(drawn);
      card.remove();
      mark(null);
      under.current = null;
      delete page.dataset.workDragging;
      delete line.dataset.workTaken;
      document.removeEventListener('dragover', onOver);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('dragend', end);
      document.removeEventListener('mousemove', onMove);
      stop.current = () => {};
    };
    stop.current = end;
    document.addEventListener('dragover', onOver);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragend', end);
    document.addEventListener('mousemove', onMove);
  }, [under]);
}
