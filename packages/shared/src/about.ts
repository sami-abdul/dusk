/** `GET /api/about`: what "About" in Settings shows of the copy that runs. */
export interface AboutResponse {
  /** `null` when neither the files of this copy nor git could name its version. */
  version: {
    /** The words the update command uses for it, such as `2026-12-23 (ee8609a)`. */
    name: string;
    /** Whether the person changed files that came with it. */
    changed: boolean;
  } | null;
  /** What to type in a terminal, in any folder, to update this copy. */
  updateCommand: string;
}
