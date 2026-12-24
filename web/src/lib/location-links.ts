import type { PeopleTab } from './comms-people';

/**
 * What a link in the address asks to open, such as `?view=settings&tab=connections`. The app reads
 * these once on load and then takes them out of the address.
 */

export type ViewId = 'inbox' | 'workstreams' | 'comms' | 'health' | 'settings';
export type SettingsSectionId = 'general' | 'connections' | 'connectors' | 'about';

/** Tab order in the Settings header. */
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ['general', 'connections', 'connectors', 'about'];
const VIEWS: readonly ViewId[] = ['inbox', 'workstreams', 'comms', 'health', 'settings'];
const COMMS_TABS: readonly PeopleTab[] = ['waiting_on_you', 'drafts', 'all'];

/** The view a `?view=` link names, or the inbox. */
export function viewFromLocation(search: string): ViewId {
  const view = new URLSearchParams(search).get('view');
  return VIEWS.find((id) => id === view) ?? 'inbox';
}

/** The Settings section a `?tab=` link names, such as an environment card's "Manage connections". */
export function sectionFromLocation(search: string): SettingsSectionId | null {
  const tab = new URLSearchParams(search).get('tab');
  return SETTINGS_SECTIONS.find((id) => id === tab) ?? null;
}

/** What shows in Comms: one of its lists, and the conversation next to it or in front of it. */
export interface CommsPlace {
  tab?: PeopleTab;
  itemId: string | null;
}

/** The conversation a `?comms=` link names, and the list that a `?tab=` in it names. */
export function commsFromLocation(search: string): CommsPlace {
  const params = new URLSearchParams(search);
  return { tab: COMMS_TABS.find((id) => id === params.get('tab')), itemId: params.get('comms') };
}

/**
 * The address that opens the app at this place. The rest of `search` stays, such as a theme. The Inbox
 * finds back to its card by itself.
 */
export function addressOf(search: string, view: ViewId, section: SettingsSectionId, comms: CommsPlace): string {
  const params = new URLSearchParams(search);
  const place = {
    view: view === 'inbox' ? null : view,
    tab: view === 'settings' ? section : view === 'comms' ? comms.tab : null,
    comms: view === 'comms' ? comms.itemId : null,
  };
  for (const [name, value] of Object.entries(place)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

/** The address without these query parameters, or null when it has none of them. */
export function withoutParams(href: string, names: readonly string[]): string | null {
  const url = new URL(href);
  if (!names.some((name) => url.searchParams.has(name))) return null;
  for (const name of names) url.searchParams.delete(name);
  return url.pathname + url.search + url.hash;
}
