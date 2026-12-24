/** Signing in to a tool in the browser, from the press to the connected row. */

export const SIGN_IN_STATES = ['ready', 'waiting', 'finishing', 'connected', 'failed'] as const;
/**
 * `ready`: the button was not pressed yet. `waiting`: the person is on the company's page.
 * `finishing`: they came back, and Dusk is reading their items. `failed`: the message says why, and
 * the same button starts again.
 */
export type SignInState = (typeof SIGN_IN_STATES)[number];

export interface SignInStatus {
  state: SignInState;
  /**
   * Where the company's page leads: `here`, back to Dusk by itself, or `paste`, to a page that opens
   * only on the computer Dusk runs on. The person then copies that page's address into Dusk.
   */
  back: 'here' | 'paste';
  /** Who is signed in, once connected. */
  account: string | null;
  /** Why it did not work, in words for the person. */
  message: string | null;
}

/** `POST /api/connectors/:id/sign-in`. */
export interface SignInStartResponse {
  /** Names this sign-in to `GET /api/connectors/:id/sign-in/:attempt`. */
  attempt: string;
  /** Goes on to the company's page. A plain link opens it in a new tab. */
  openPath: string;
  /** When the link stops working. The panel then asks for a new one. */
  endsAt: string;
  status: SignInStatus;
}
