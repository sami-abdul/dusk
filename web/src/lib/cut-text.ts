import type { MouseEvent } from 'react';

/** Whether some of its words are out of sight, behind three dots or below its last line. */
const isCut = (el: Element) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1;

/**
 * For a line that can be too long for its place: a mouse that rests on it sees all of it, but only while some of it is
 * cut off. A bubble with the words that one can read already would lie over the next line and say nothing.
 */
export const whenCut = (text: string) => ({
  onMouseEnter: ({ currentTarget: el }: MouseEvent<HTMLElement>) => {
    if (isCut(el)) el.title = text;
    else el.removeAttribute('title');
  },
});
