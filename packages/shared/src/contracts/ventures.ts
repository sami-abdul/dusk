/**
 * Venture visibility: which ventures the app shows. Hiding one changes only what is shown. It never
 * changes what the server collects, syncs or runs.
 */

/** One venture from the host's settings: a workspace, or several grouped under a name. */
export interface VentureVisibilityEntry {
  ventureId: string;
  label: string;
  description: string | null;
  workspaceIds: string[];
  hidden: boolean;
  /** Always true. Hiding a venture changes what the app shows and never what it collects. */
  backgroundSyncActive: true;
  /** Open cards plus conversations waiting on a reply: what hiding this venture takes out of view. */
  activeItemCount: number;
  /** When the venture was last hidden or shown. Null if it never was. */
  updatedAt: string | null;
}

export interface VentureVisibilityState {
  /** Every configured venture, hidden ones too. */
  ventures: VentureVisibilityEntry[];
  hiddenVentureIds: string[];
  hiddenWorkspaceIds: string[];
}

/** Change one venture, or name the full set of hidden ventures. */
export type VentureVisibilityUpdate =
  | { ventureId: string; hidden: boolean }
  | { hiddenVentureIds: string[] };
