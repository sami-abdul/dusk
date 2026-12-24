import { describe, expect, it } from 'vitest';
import { facts, machine, project, row } from '../../__tests__/made-up-work.js';
import { gather } from './facts.js';
import { mentions } from './mentions.js';
import { nameKey } from './names.js';

const work = gather(facts({
  machines: [machine('Studio', [project('a', 'patient-app', 'northwind/patient-app'), project('b', 'site', 'contoso/site'), project('c', 'site-old', 'contoso/site-old'), project('d', 'web', 'contoso/web'), project('e', 'web', 'northwind/web')], [])],
  board: [
    row('linear:linearProjects', 'Platform', 'Northwind', [['NW-31', 'Retry invoices'], ['NW-3', 'Old']]), row('plane:planeProjects', 'Shop – Checkout', null, [['CHK-1', 'Apple Pay']]),
    row('plane:planeProjects', 'Shop', null, [['SHOP-1', 'Photos']]), row('plane:planeProjects', 'Contoso', null, [['CON-1', 'Everything']]), row('linear:linearTeams', 'Data team', null, [['DT-1', 'Dashboards']]),
    row('plane:planeProjects', 'Website relaunch', null, [['WEB-1', 'Start page']]), row('plane:planeModules', 'Website relaunch', 'Website relaunch', [['WEB-2', 'Blog']]),
  ],
}));
const read = mentions(work, (name) => ['contoso', 'northwind'].includes(nameKey(name)));
const names = (text: string, isNear = (_place: string) => false) => {
  const { places, tasks } = read(text, isNear);
  return [...places.map((id) => `${work.places.get(id)!.kind} ${work.places.get(id)!.name}`), ...tasks.map(({ issue }) => issue.issueKey)];
};

describe('what a text of the person names word for word', () => {
  it.each([
    ['a repository with its owner', 'All of northwind/patient-app and its tests.', ['repository northwind/patient-app']],
    ['a link to one', 'See https://github.com/Northwind/Patient-App/', ['repository northwind/patient-app']],
    ['a repository without its owner', 'The code is in patient-app.', ['repository northwind/patient-app']],
    ['a project of several words, whatever its dash and its letters', 'Everything in shop - checkout.', ['plane Shop – Checkout']],
    ['a project of one word, where the line speaks of projects', 'The Linear project Platform belongs here.', ['linear Platform']],
    ['projects in a list of their own', 'Belongs here:\n- Platform\n- Shop', ['linear Platform', 'plane Shop']],
    ['a task', 'nw-31 and CHK-1 are part of it.', ['NW-31', 'CHK-1']],
  ])('is %s', (_what, text, said) => expect(names(text)).toEqual(said));

  it.each([
    ['a plain word', 'Platform work for the shop, and the site too.'],
    ['part of a longer name', 'northwind/patient-app-ios, my-patient-app and NW-311'],
    ['a pull request', 'https://github.com/northwind/patient-app/pull/12'],
    ['one of another owner that has the same name', 'The repository fabrikam/patient-app, or https://github.com/fabrikam/patient-app'],
    ['the name of a group, or of a team', 'The project Contoso, by the Data team.'],
    ['what the person rules out', 'All but not northwind/patient-app. It doesn’t have NW-31.'],
    ['what the person rules out after its name', 'The board Shop - Checkout in Plane is not part of it. NW-31 doesn’t belong here.'],
    ['one of several that they rule out', 'northwind/patient-app, NW-31 and CHK-1 are not part of it.\ncontoso/site gehört nicht dazu.'],
    ['a list of what is not in it', 'Not part of it:\n- Platform\n- northwind/patient-app'],
    ['one with gaps', '**Not part of it:**\n\n- Platform\n\n- Old:\n  - NW-31\n- northwind/patient-app'],
    ['one under a title', '## Nothing of these\n\n1. Platform\n2. NW-31'],
    ['one under a line without a colon', 'Not part of it\n- Platform\n- NW-31'],
    ['one of two that have the name', 'The repository web, and Website relaunch.'],
  ])('is never %s', (_what, text) => expect(names(text)).toEqual([]));

  it('is the one of two with that name that is in the same group', () => {
    const inContoso = (place: string) => /contoso|plane/.test(place);
    expect(names('The repository web, and Website relaunch.', inContoso)).toEqual(['plane Website relaunch', 'plane Website relaunch', 'repository contoso/web']);
  });

  it.each([
    ['Without:\n- Platform\n\nThe shop is in contoso/site.', ['repository contoso/site']],
    ['Without:\n\nPlatform\n\nThe shop is in contoso/site.', ['repository contoso/site']],
    ['Not part of it:\n- Platform\n## Repositories\n- contoso/site', ['repository contoso/site']],
    ['contoso/site, but not NW-31', ['repository contoso/site']],
    ['The work is in contoso/site, northwind/patient-app is not part of it.', ['repository contoso/site']],
    ['All of contoso/site. It is not public yet.', ['repository contoso/site']],
    ['contoso/site is ours and northwind/patient-app is not.', ['repository contoso/site']],
  ])('is what else stands beside what is not in it: %s', (text, said) => expect(names(text)).toEqual(said));
});
