import { claimedGroups, type TrackerGroup } from '../../collectors/tracker-ownership.js';
import { listContexts } from '../../contexts/service.js';
import type { TrackerWorkspace } from '../sources.js';
import type { Place, WorkFacts } from './facts.js';

/** What the settings file can name: a repository as `owner/name`, or a project, a module, an initiative or a team. */
export type Nameable = { repository: string } | Pick<TrackerGroup, 'scope' | 'entity'>;

const plain = (name: string) => name.trim().toLowerCase();

/**
 * The workspace whose entry in the settings file names this very repository or project. That holds for a row of the
 * Workstreams page as for a card, whatever the rules or the plan make of it. There is none when the file only names the
 * owner of the repository, or the team over the project: that is a guess, since a company keeps work for its clients
 * there too, and the person's own words and changes come before it.
 */
export function namedInSettings<W extends TrackerWorkspace>(workspaces: readonly W[], one: Nameable): W | undefined {
  return workspaces.find((ws) => ('repository' in one ? ws.githubRepos?.some((name) => plain(name) === plain(one.repository)) : claimedGroups(ws, [one]).length > 0));
}

/** The group that the person picked for a place, or whose entry in the settings file names this very one. */
export function groupNamed({ workspaces }: Pick<WorkFacts, 'workspaces'>, { id, kind, name, scope, picked }: Place): string | null {
  if (picked) return picked;
  if (kind !== 'repository' && !scope) return null;
  const workspace = namedInSettings(workspaces, scope ? { scope, entity: { id: id.split(':').slice(2).join(':'), name } } : { repository: name });
  return listContexts(workspaces).find(({ workspaceIds }) => workspace && workspaceIds.includes(workspace.id))?.id ?? null;
}
