import { matchWorkspace } from '../../config.js';
import type { WorkspaceRoute } from '../../connectors/types.js';
import type { ContextService } from '../../contexts/service.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';

/** What may appear on one card, by the clients that Dusk files under. */
export interface Whose {
  /** Names of a conversation, those that say most about it first. What names no client is nobody's, and may appear. */
  mayAppear(...names: (string | null | undefined)[]): boolean;
  /** An account that the person gave to some groups serves only these. */
  serves(route: WorkspaceRoute): boolean;
}

export type WhoseIs = (card: Pick<InboxCard, 'groupId' | 'workspace'>) => Whose | null;

/** Null for a card in a hidden group: nothing is looked for there. */
export function whoseIs(config: Pick<RuntimeConfig, 'workspaces'>, contexts: Pick<ContextService, 'groupOf' | 'hiddenGroups' | 'getState'>): WhoseIs {
  return ({ groupId, workspace }) => {
    let now: { hidden: ReadonlySet<string>; groupOf: ReturnType<typeof contexts.groupOf>; own: string | null; isHidden: boolean } | null = null;
    /** The groups as they are now, since a look can go on for hours. Read once for all that is asked without a pause. */
    const groups = () => {
      if (now) return now;
      const [hidden, groupOf] = [contexts.hiddenGroups(), contexts.groupOf()];
      const own = groupId ?? groupOf(workspace);
      queueMicrotask(() => { now = null; });
      return (now = { hidden, groupOf, own, isHidden: own !== null && hidden.has(own) });
    };
    if (groups().isHidden) return null;
    return {
      mayAppear(...names) {
        const { hidden, groupOf, own, isHidden } = groups();
        if (isHidden) return false;
        const theirs = names.map((name) => name && matchWorkspace(config, name, 'comms')).find(Boolean);
        if (!theirs) return true;
        const group = groupOf(theirs);
        return group ? group === own && !hidden.has(group) : theirs === workspace;
      },
      serves({ mode, workspaceIds }) {
        const { groupOf, own, isHidden } = groups();
        if (isHidden || mode !== 'selected') return !isHidden;
        const moved = contexts.getState().movedGroups ?? {};
        return workspaceIds.some((id) => (groupOf(id) ?? moved[id] ?? id) === own);
      },
    };
  };
}
