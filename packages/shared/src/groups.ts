/** What the app shows by group: a card, a thread, a project or a message. */
export interface Grouped {
  workspace: string;
  groupId?: string | null;
  taskGroups?: readonly string[];
}

/** The groups that something shows under. What says none at all is from before there were groups and goes by its workspace. */
export function groupsOf({ workspace, groupId = workspace, taskGroups }: Grouped): readonly string[] {
  return taskGroups ?? (groupId === null ? [] : [groupId]);
}

/** Whether something shows while the filter is on this group, or on `all`. */
export const inGroup = (row: Grouped, filter: string): boolean => filter === 'all' || groupsOf(row).includes(filter);
