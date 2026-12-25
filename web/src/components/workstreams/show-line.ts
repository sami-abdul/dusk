/** Scrolls a list so far that one of its lines is in sight, with up to `beside` pixels of what stands before and after it. Nothing else on the page moves. */
export function showLine(list: Element, line: Element, beside = Infinity): void {
  const [one, room] = [line.getBoundingClientRect(), list.getBoundingClientRect()];
  const more = Math.min(beside, one.height, (room.height - one.height) / 2);
  list.scrollTop += Math.min(0, one.top - room.top - more) + Math.max(0, one.bottom - room.bottom + more);
}
