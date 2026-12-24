import {
  commsDisplayName, commsFullName, emailAddressIn, isRelayAddress, normalizeChannelGroup, spokenName, withoutNumbers,
} from '@dusk/shared/comms-people';
import type { CommsMessage, RuntimeConfig } from '../types.js';

/** Who the person is, besides what their settings say. */
export interface Me {
  /** The full names and the addresses of the accounts they are signed in with. */
  names: readonly string[];
  addresses: readonly string[];
  /** What they said in Comms about a name, by `nameKey`: whether it is theirs. It counts in every conversation. */
  said: Readonly<Record<string, { name: string; mine: boolean }>>;
}

export type Who = Pick<RuntimeConfig, 'operatorNames'> & Partial<Pick<RuntimeConfig, 'operatorEmail' | 'me'>>;

/** A sender as the page names them, in one spelling. */
export const nameKey = (sender: string): string => commsDisplayName(sender).normalize('NFKC').toLowerCase();

/**
 * Every name by which others speak to the person: from the settings, from their accounts, and those they said are theirs.
 * Without "The Boss" and what stands behind a name, because those words are in many sentences that speak to nobody.
 */
export function namesOf({ operatorNames, me }: Who): string[] {
  const said = Object.values(me?.said ?? {}).filter(({ mine }) => mine).flatMap(({ name }) => spokenName(name) ?? []);
  return [...new Set([...operatorNames, ...(me?.names ?? []), ...said])];
}

/** "Dana Reyes via Tracker" is a machine that writes about Dana. */
const RELAYED_RE = /\svia\s/i;

/**
 * Marks the messages of one conversation that the person wrote under a name which the reader of that tool did not
 * know as theirs. What the tool or the settings say already stays. A mark made here is made again, so it goes when
 * its reason has gone.
 *
 * A full name from the settings also fits a longer one that begins with it, because tools add a middle or a second
 * family name. A number tells two names apart, so with nothing more behind it the name is somebody else's. A longer name
 * fits nobody where someone else who could be the person takes part. One word alone fits only itself.
 * A mail comes by itself, so there nobody knows who else takes part. It has an address, and a longer name says nothing.
 * A nickname of theirs and the name of their mailbox are no such others, or they would take the mark from another name.
 * With `toolKnows` the tool is signed in as the person and says itself what they sent. Whoever else has their name
 * there is somebody else, so only an address of theirs counts, and what they said.
 */
export function markOwnMessages<M extends CommsMessage>(messages: readonly M[], who: Who, channel = '', toolKnows = false): M[] {
  const said = who.me?.said ?? {};
  const inSettings = who.operatorEmail?.trim().toLowerCase();
  const group = normalizeChannelGroup(channel);
  const fullNames = (names: readonly string[]) => names.map((name) => commsFullName(name)).filter((name) => name !== null);
  const isMail = group === 'Email';
  const signedIn = fullNames(who.me?.names ?? []);
  const known = [...fullNames(who.operatorNames), ...signedIn];
  const nameOf = (sender: string) => commsFullName(commsDisplayName(sender), group) ?? nameKey(sender);
  const fits = (name: string) => known.some((own) => name === own || (name.startsWith(`${own} `) && withoutNumbers(name.slice(own.length + 1)) !== ''));

  /** By their word, by an address or by exactly a name of theirs: surely theirs. `fits`: unless someone else could be the person too. */
  const judge = ({ sender, address: from, external, automatedEvidence }: M): 'said' | 'address' | 'exact' | 'fits' | null => {
    const key = nameKey(sender);
    const isTheirs = Object.hasOwn(said, key) ? said[key].mine : null;
    if (isTheirs) return 'said';
    const address = (from ?? emailAddressIn(sender))?.toLowerCase();
    if (address && (address === inSettings || who.me?.addresses.includes(address))) return 'address';
    // Somebody else has this name. Their own mail can have it too, and then its address says so.
    if (isTheirs === false) return null;
    // The settings promise that their address decides about mail. An older row of a shared inbox did not keep it.
    if (inSettings && (address || external || isMail)) return null;
    if (toolKnows || automatedEvidence || (address && isRelayAddress(address)) || RELAYED_RE.test(sender)) return null;
    const name = nameOf(sender);
    if ((isMail ? known : signedIn).includes(name)) return 'exact';
    return !isMail && fits(name) ? 'fits' : null;
  };

  const writers = new Map<string, { is: ReturnType<typeof judge>; name: string }>();
  const read = messages.map((message) => {
    const { knownBy, ...rest } = message;
    const plain = (knownBy ? { ...rest, isOperator: false } : message) as M;
    const key = [plain.isOperator, plain.external, plain.automatedEvidence, plain.address, plain.sender].join('\n');
    if (!writers.has(key)) writers.set(key, { is: plain.isOperator ? null : judge(plain), name: nameOf(plain.sender) });
    return { plain, ...writers.get(key)! };
  });
  // A tool takes the name on a comment from the account and the one on a mail from the mailbox, so the same person can
  // have two. Each kind is looked at by itself.
  const mayBeThem = { comments: new Set<string>(), others: new Set<string>() };
  const kindOf = ({ external }: M) => (external === false ? 'comments' : 'others');
  for (const { plain, is, name } of read) {
    if (plain.isOperator || (is && fits(name))) mayBeThem[kindOf(plain)].add(name);
  }
  return read.map(({ plain, is }) => {
    if (!is || (is === 'fits' && mayBeThem[kindOf(plain)].size > 1)) return plain;
    return { ...plain, isOperator: true, knownBy: is === 'address' ? 'address' : 'name' };
  });
}
