/** Where the list of workstreams has a thread. */
export interface FiledThread {
  /** The ID of a group in `GET /api/workstreams`. */
  groupId: string;
  /** Null when only its repository or project is in that group. */
  workstreamId: string | null;
}

/** The found list, for whatever has a thread and has to know its group. It never changes: a new list brings a new one. */
export interface Filing {
  /** Larger with every change after which an answer can be another one. */
  readonly version: number;
  /**
   * The group of a thread, by its machine and its ID there. Null when the list has it nowhere, so that the patterns of the settings
   * file decide as before. Undefined as long as nobody can say, since its machine sent no threads since the start.
   */
  groupOf(environmentId: string, threadId: string): FiledThread | null | undefined;
}
