import type { WorkGroup } from '../../types.js';

/** Where the list of workstreams has a thread. */
export interface FiledThread {
  /** The ID of a group in `GET /api/workstreams`. */
  groupId: string;
  /** Null when only its repository or project is in that group. */
  workstreamId: string | null;
}

/** What has no thread of its own and still belongs to some work: the repository of a review request, a task that is due, a project to start a thread in. */
export type FiledPlace =
  | { kind: 'repository'; key: string }
  | { kind: 'task'; tracker: 'linear' | 'plane'; key: string }
  | { kind: 't3_project'; environmentId: string; projectId: string };

/** The found list, for whatever has a thread and has to know its group. It never changes: a new list brings a new one. */
export interface Filing {
  /** Larger with every change after which an answer can be another one. */
  readonly version: number;
  /** The groups of the page in its order, hidden ones too. */
  readonly groups: readonly Pick<WorkGroup, 'id' | 'name' | 'hidden'>[];
  /** The group that all work of a group went to that left the list, by the ID of the one that left. */
  readonly went: Readonly<Record<string, string>>;
  /**
   * The group of a thread, by its machine and its ID there. Null when the list has it nowhere, so that the patterns of the settings
   * file decide as before. Undefined as long as nobody can say, since its machine sent no threads since the start.
   */
  groupOf(environmentId: string, threadId: string): FiledThread | null | undefined;
  /** The one group that all of a place is in. Null when it is in none or in several, and undefined as long as nobody can say. */
  groupOfPlace(place: FiledPlace): string | null | undefined;
}
