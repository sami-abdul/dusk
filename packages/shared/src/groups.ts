/** What the app shows by group: a card, a thread, a project or a message. */
export interface Grouped {
  workspace: string;
  groupId?: string | null;
}

/** The group that something shows under, or null. What says none at all is from before there were groups and goes by its workspace. */
export const groupOf = ({ workspace, groupId = workspace }: Grouped): string | null => groupId;

/** Whether something shows while the filter is on this group, or on `all`. */
export const inGroup = (row: Grouped, filter: string): boolean => filter === 'all' || groupOf(row) === filter;
