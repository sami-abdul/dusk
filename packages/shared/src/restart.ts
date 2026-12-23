/** `GET /api/restart`, and the answer to `POST /api/restart`, which starts the program again. */
export interface RestartStatusResponse {
  /** Changes with every start, so the page can tell the new one from the old one. */
  bootId: string;
  /** Whether the program can start itself again from here. */
  canRestart: boolean;
  /** Why it cannot, in one sentence. `null` when it can. */
  problem: string | null;
  /** `terminal` when it has to be stopped there before it can be started by hand, else `service`. */
  runs: 'terminal' | 'service';
  /** What to type in a terminal to start it by hand. */
  command: string;
}
