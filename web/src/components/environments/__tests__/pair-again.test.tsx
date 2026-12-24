import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FluidProvider } from '@/lib/fluid-provider';
import type { Machine } from '@/lib/environments-api';
import { EnvironmentsListView, MachineActions, type Controls } from '../EnvironmentsListView';

const machine = (status: Machine['status']): Machine => ({
  id: 'studio', environmentId: 'studio', name: 'Studio', kind: 'server', thisDevice: false, enabled: true, status, linkOut: 'app',
  preferredRoute: null, activeRoute: null, localFallback: false, routes: [], suggestedRoutes: [],
}) as unknown as Machine;
const controls: Controls = { busy: false, add: () => {}, run: () => {} };
const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((found) => found[1]);

describe('a machine that lets nobody in any more', () => {
  it('has a button on the map that says so, in place of the one for another route', () => {
    const actions = (status: Machine['status']) =>
      buttons(renderToStaticMarkup(<FluidProvider><MachineActions machine={machine(status)} controls={controls} /></FluidProvider>));
    expect(actions('sign_in')).toEqual(['Pair Studio again', 'Enable Studio']);
    expect(actions('online')).toEqual(['Add a route to Studio', 'Enable Studio']);
  });

  it('has that button once in the list', () => {
    const html = renderToStaticMarkup(<FluidProvider><EnvironmentsListView machines={[machine('sign_in')]} controls={controls} /></FluidProvider>);
    expect(html.match(/>Pair again</g)).toHaveLength(1);
    expect(html).toContain('nothing new comes in from it');
  });
});
