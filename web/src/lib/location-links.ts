import type { PeopleTab } from './comms-people';

/**
 * What a link in the address asks to open, such as `?view=settings&tab=connections`. The app reads
 * these once on load and then takes them out of the address.
 */

export type ViewId = 'inbox' | 'flow' | 'workstreams' | 'comms' | 'health' | 'settings';
export type SettingsSectionId = 'general' | 'connections' | 'connectors' | 'about';

/** Tab order in the Settings header. */
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ['general', 'connections', 'connectors', 'about'];

/** The parts of the first tab that a card, Health or Search can open, by the mark each carries on the page. */
export const SETTINGS_PARTS = {
  setup: 'data-onb-settings',
  alerts: 'data-settings-alerts',
  'signed-in': 'data-settings-signed-in',
  'inside-t3': 'data-settings-inside-t3',
  groups: 'data-context-visibility',
  tidying: 'data-settings-tidying',
  'tidying-plan': 'data-tidying-plan',
  'tidying-parts': 'data-tidying-parts',
  remembered: 'data-settings-remembered',
  rules: 'data-settings-rules',
  voice: 'data-settings-voice',
} as const;
export type SettingsPart = keyof typeof SETTINGS_PARTS;
export type SettingsPlace = SettingsSectionId | SettingsPart;
export const isSettingsPart = (place: SettingsPlace): place is SettingsPart => place in SETTINGS_PARTS;
/** The place of this name, which an answer of the maintenance agent can give. One that this page does not know is the first tab. */
export const settingsPlace = (name: string): SettingsPlace =>
  [...SETTINGS_SECTIONS, ...(Object.keys(SETTINGS_PARTS) as SettingsPart[])].find((place) => place === name) ?? 'general';
const VIEWS: readonly ViewId[] = ['inbox', 'flow', 'workstreams', 'comms', 'health', 'settings'];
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
    point: view === 'flow' ? params.get('point') : null,
  };
  for (const [name, value] of Object.entries(place)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const query = params.toString();
  return query ? `/?${query}` : '/';
}

/** Closing the palette can move back one history entry while the point opens. Keep its link on that entry too. */
export function keepPointInAddress(id: string) {
  let closed = false;
  const write = () => {
    if (closed) return;
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'flow');
    url.searchParams.set('point', id);
    window.history.replaceState(window.history.state, '', url);
  };
  // On a phone the card gets its own history entry. Leave the list underneath it alone.
  queueMicrotask(write);
  window.addEventListener('popstate', write);
  return () => {
    closed = true;
    window.removeEventListener('popstate', write);
    const href = withoutParams(window.location.href, ['view', 'point']);
    if (href !== null) window.history.replaceState(window.history.state, '', href);
  };
}

/** The address without these query parameters, or null when it has none of them. */
export function withoutParams(href: string, names: readonly string[]): string | null {
  const url = new URL(href);
  if (!names.some((name) => url.searchParams.has(name))) return null;
  for (const name of names) url.searchParams.delete(name);
  return url.pathname + url.search + url.hash;
}
