/**
 * A context is an area of work, such as one client or one product: a group of the Workstreams page. The operator picks
 * which ones the app shows. Hiding one never changes what the server collects, syncs or runs.
 */

/** One group, under the ID and the name it has on the Workstreams page. */
export interface ContextVisibilityEntry {
  contextId: string;
  label: string;
  description: string | null;
  /** The workspaces of the host's settings file it is made of. None for a group that was found or made. */
  workspaceIds: string[];
  hidden: boolean;
  /** Always true. Hiding a context changes what the app shows and never what it collects. */
  backgroundSyncActive: true;
  /** Open cards plus conversations waiting on a reply: what hiding this context takes out of view. */
  activeItemCount: number;
  /** When the context was last hidden or shown. Null if it never was. */
  updatedAt: string | null;
}

export interface ContextVisibilityState {
  /** Every group in the order of the Workstreams page, hidden ones too. */
  contexts: ContextVisibilityEntry[];
  hiddenContextIds: string[];
  hiddenWorkspaceIds: string[];
  /** Where all work of a group went that is no longer in the list, by the ID of the one that is gone. */
  movedGroups?: Record<string, string>;
}

/** Change one context, or name the full set of hidden contexts. */
export type ContextVisibilityUpdate =
  | { contextId: string; hidden: boolean }
  | { hiddenContextIds: string[] };
