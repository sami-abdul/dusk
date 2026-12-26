/** `GET /api/about`: what "About" in Settings shows of the copy that runs. */
export interface AboutResponse {
  /** `null` when neither the files of this copy nor git could name its version. */
  version: {
    /** The words the update command uses for it, such as `2026-12-23 (ee8609a)`. */
    name: string;
    /** The files that are not as they came with it, such as `README.md and 2 more`. Empty when all are. */
    changes: string;
    /** Times in milliseconds since the epoch. Older servers omit both. */
    versionAt?: number;
    installedAt?: number;
  } | null;
  /** What to type in a terminal, in any folder, to update this copy. */
  updateCommand: string;
}
