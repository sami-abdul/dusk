/** How wide the panel of the Workstreams page is, for the page and for what stands in its place while that loads. */

/** Until the person pulls it, it goes by the window. The list always keeps some room. */
export const PANEL_COLUMN = 'w-[clamp(420px,30.5vw,560px)] max-w-[calc(100%-480px)]';
/** What is typed in it has to have room, and the list beside it too. */
export const [PANEL_MIN, PANEL_MAX] = [380, 720];
export const withinPanel = (width: number) => Math.round(Math.max(PANEL_MIN, Math.min(PANEL_MAX, width)));

const KEY = 'command-inbox-work-panel';

/** The width that the person gave it, or null. */
export function keptPanelWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(KEY));
    return width > 0 ? withinPanel(width) : null;
  } catch {
    return null;
  }
}

export function keepPanelWidth(width: number | null): void {
  try {
    if (width === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(width));
  } catch {
    // A browser that keeps nothing starts with the usual width next time.
  }
}
