import { commsDisplayName, commsFullName, emailAddressIn, spokenName } from '@dusk/shared/comms-people';
import { withOwnMessages } from '../collectors/comms.js';
import type { ConnectorStateRow } from '../connectors/types.js';
import type { Store } from '../db.js';
import type { RuntimeConfig } from '../types.js';
import { nameKey, type Me } from './own-messages.js';

/** Names the person said are theirs or are not. */
const SAID = 'comms_my_names';
/** What was known of the person when the stored messages were marked last. */
const MARKED = 'comms_marked_for';
/** Goes up when the rules that mark messages change, so what is stored is marked again. */
const RULES = 2;

type Account = Pick<ConnectorStateRow, 'accountLabel' | 'authMode' | 'metadata'>;

/** Who the accounts belong to that the person is signed in with, as each tool says it. */
export function signedInAs(accounts: readonly Account[]): Pick<Me, 'names' | 'addresses'> {
  const names = new Set<string>();
  const addresses = new Set<string>();
  for (const { accountLabel, authMode, metadata } of accounts) {
    const { name, address } = (metadata.me ?? {}) as { name?: string | null; address?: string | null };
    // A sign-in is labelled "Dana Reyes, Northwind". What a key belongs to can be a login or a workspace.
    const labelled = authMode === 'remote_oauth' ? accountLabel?.split(',')[0] : null;
    // One word is no evidence: others have it too. A directory of a company writes "Reyes, Dana", as mail does.
    for (const said of [name, labelled]) if (said && commsFullName(said, 'Email')) names.add(spokenName(said, 'Email')!);
    for (const said of [address, accountLabel]) {
      const found = emailAddressIn(said ?? '');
      if (found) addresses.add(found);
    }
  }
  return { names: [...names].sort(), addresses: [...addresses].sort() };
}

/**
 * Knows who the person is, for the messages in Comms: from the settings, from the accounts they are signed in with,
 * and from what they said about a name there. T3 names its own account only by an ID.
 */
export class WhoIsMe {
  constructor(
    private readonly store: Store,
    private readonly config: RuntimeConfig,
    private readonly accounts: () => readonly Account[]
  ) {
    // The accounts are read before the first sync gets as far as `refresh`.
    config.me = this.read();
  }

  private read(): Me {
    return { ...signedInAs(this.accounts()), said: this.said() };
  }

  private said(): Record<string, { name: string; mine: boolean }> {
    return JSON.parse(this.store.getMeta(SAID) ?? '{}');
  }

  /** Reads again who the person is. When that changed, every stored message is marked by it. */
  refresh(): void {
    const { operatorNames, operatorEmail } = this.config;
    const me = this.read();
    this.config.me = me;
    const known = JSON.stringify([RULES, operatorNames, operatorEmail, me]);
    if (this.store.getMeta(MARKED) === known) return;
    this.store.transaction(() => {
      this.store.repairOwnMessages((item) => withOwnMessages(item, this.config));
      this.store.setMeta(MARKED, known);
    });
  }

  /** The person says whether a name is theirs, or with null that they take back what they said. Returns what stood before. */
  say(sender: string, mine: boolean | null): boolean | null {
    const said = this.said();
    const key = nameKey(sender);
    const before = said[key]?.mine ?? null;
    if (mine === null) delete said[key];
    else said[key] = { name: commsDisplayName(sender), mine };
    this.store.setMeta(SAID, JSON.stringify(said));
    this.refresh();
    return before;
  }
}
