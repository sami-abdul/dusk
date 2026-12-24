import { describe, expect, it } from 'vitest';
import type { TrackerWorkspace } from '../sources.js';
import { namedInSettings, type Nameable } from './named.js';

const workspaces: TrackerWorkspace[] = [
  { id: 'studio', label: 'Studio', githubOrgs: ['studio'], linearTeams: ['Studio'], trackerSources: ['linear'] },
  { id: 'harbour', label: 'Harbour Dental', githubRepos: [' Studio/Harbour-Site '], linearProjects: ['Harbour website', 'p-7'], trackerSources: ['linear'] },
];

describe('what the settings file names itself', () => {
  it.each<[string, Nameable, string | undefined]>([
    ['a repository, before its owner', { repository: 'studio/harbour-site' }, 'harbour'],
    ['no repository of which it names only the owner', { repository: 'studio/tally' }, undefined],
    ['a project by its name', { scope: 'linearProjects', entity: { id: 'p-1', name: 'harbour website' } }, 'harbour'],
    ['a project by its ID', { scope: 'linearProjects', entity: { id: 'p-7', name: 'Booking' } }, 'harbour'],
    ['no project of which it names only the team', { scope: 'linearProjects', entity: { id: 'p-2', name: 'Studio' } }, undefined],
    ['the team itself, for what is in none of its projects', { scope: 'linearTeams', entity: { id: 't-1', name: 'Studio' } }, 'studio'],
  ])('is %s', (_what, one, workspace) => {
    expect(namedInSettings(workspaces, one)?.id).toBe(workspace);
  });
});
