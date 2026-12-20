/**
 * A context is an area of work, such as one client or one product. The operator picks which ones the
 * app shows. Hiding one never changes what the server collects, syncs or runs.
 */

/** One context from the host's settings: a workspace, or several grouped under a name. */
export interface ContextVisibilityEntry {
  contextId: string;
  label: string;
  description: string | null;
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
  /** Every configured context, hidden ones too. */
  contexts: ContextVisibilityEntry[];
  hiddenContextIds: string[];
  hiddenWorkspaceIds: string[];
}

/** Change one context, or name the full set of hidden contexts. */
export type ContextVisibilityUpdate =
  | { contextId: string; hidden: boolean }
  | { hiddenContextIds: string[] };
