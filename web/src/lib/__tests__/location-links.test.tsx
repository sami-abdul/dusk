import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationSettingsView } from '@/components/AutomationSettingsView';
import { FluidProvider } from '@/lib/fluid-provider';
import { addressOf, commsFromLocation, sectionFromLocation, viewFromLocation, withoutParams, type CommsPlace, type ViewId } from '@/lib/location-links';
import type { DashboardSnapshot } from '@/lib/types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('links in the address', () => {
  it('reads the view and Settings section a link names, ignoring unknown ones', () => {
    expect(viewFromLocation('?view=settings&tab=connections')).toBe('settings');
    expect(viewFromLocation('?view=admin')).toBe('inbox');
    expect(sectionFromLocation('?view=settings&tab=connections')).toBe('connections');
    expect(sectionFromLocation('?tab=secrets')).toBeNull();
  });

  it('gives the address of what is on the screen', () => {
    const inComms: CommsPlace = { tab: 'drafts', itemId: 'mail:a&b' };
    const place = (view: ViewId, comms = inComms) => {
      const { search } = new URL(addressOf('', view, 'connectors', comms), 'https://host.test');
      return [viewFromLocation(search), sectionFromLocation(search), commsFromLocation(search)];
    };
    expect(addressOf('', 'inbox', 'connectors', inComms)).toBe('/');
    expect(place('settings')).toEqual(['settings', 'connectors', { itemId: null }]);
    expect(place('comms')).toEqual(['comms', null, inComms]);
    // The list is in front of it.
    expect(place('comms', { tab: 'all', itemId: null })).toEqual(['comms', null, { tab: 'all', itemId: null }]);
  });

  it('leaves the rest of the address as it is', () => {
    expect(addressOf('?theme=dark&view=comms&tab=all&comms=c1', 'inbox', 'general', { itemId: null })).toBe('/?theme=dark');
    expect(addressOf('?theme=dark', 'health', 'general', { itemId: null })).toBe('/?theme=dark&view=health');
  });

  it('takes only the named parameters out of the address', () => {
    expect(withoutParams('https://host.test/?view=settings&tab=connectors&card=c1#top', ['view', 'tab']))
      .toBe('/?card=c1#top');
    expect(withoutParams('https://host.test/?card=c1', ['view', 'tab'])).toBeNull();
  });
});

describe('Settings opened from inside the app', () => {
  const snapshot = {
    pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 22, end: 7 } },
    voiceStatus: { available: false, model: 'small' },
    workspaces: [], cards: [], workstreams: [], projects: [], comms: [], health: [], subscriptions: [],
    trackers: [], rules: [], recentAudit: [],
  } as unknown as DashboardSnapshot;
  const selected = (html: string) =>
    [...html.matchAll(/<[^>]*data-settings-tab="(\w+)"[^>]*>/g)]
      .filter(([tag]) => /aria-selected="true"/.test(tag))
      .map(([, id]) => id);
  const render = (initialSection?: 'connectors') => renderToStaticMarkup(
    <FluidProvider>
      <AutomationSettingsView snapshot={snapshot} onSnapshot={() => {}} initialSection={initialSection} />
    </FluidProvider>
  );

  it('opens the section it is asked for, even while an older ?tab= link is in the address', () => {
    vi.stubGlobal('window', { location: { search: '?view=settings&tab=connections' } });
    expect(selected(render('connectors'))).toEqual(['connectors']);
    // Shown on its own, the link still decides.
    expect(selected(render())).toEqual(['connections']);
  });
});
