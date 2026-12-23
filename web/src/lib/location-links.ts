/**
 * What a link in the address asks to open, such as `?view=settings&tab=connections`. The app reads
 * these once on load and then takes them out of the address.
 */

export type ViewId = 'inbox' | 'workstreams' | 'comms' | 'health' | 'settings';
export type SettingsSectionId = 'general' | 'connections' | 'connectors' | 'about';

/** Tab order in the Settings header. */
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ['general', 'connections', 'connectors', 'about'];
const VIEWS: readonly ViewId[] = ['inbox', 'workstreams', 'comms', 'health', 'settings'];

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

/** The address without these query parameters, or null when it has none of them. */
export function withoutParams(href: string, names: readonly string[]): string | null {
  const url = new URL(href);
  if (!names.some((name) => url.searchParams.has(name))) return null;
  for (const name of names) url.searchParams.delete(name);
  return url.pathname + url.search + url.hash;
}
