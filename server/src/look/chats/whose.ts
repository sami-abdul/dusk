import { matchWorkspaces, workspaceNamedBy } from '../../config.js';
import type { WorkspaceRoute } from '../../connectors/types.js';
import type { ContextService } from '../../contexts/service.js';
import type { InboxCard, RuntimeConfig } from '../../types.js';

type Name = string | null | undefined;

/** What may appear on one card, by the clients that Dusk files under. */
export interface Whose {
  /**
   * Whether a conversation with these names may appear. Each of them that names a client has to name the card's. `colleagues` count
   * only where no other name says whose it is. What names no client is nobody's, and may appear.
   */
  mayAppear(names: readonly Name[], colleagues?: readonly Name[]): boolean;
  /**
   * Whether a message in a chat with these names may appear, by all names of its writer. Where the chat names the card's client,
   * everybody may write in it.
   */
  mayWrite(chat: readonly Name[], writer: readonly Name[]): boolean;
  /** Whether something that Comms files by these is the card's, or nobody's. */
  isFiled(hints: readonly string[]): boolean;
  /** An account that the person gave to some groups serves only these. */
  serves(route: WorkspaceRoute): boolean;
}

export type WhoseIs = (card: Pick<InboxCard, 'groupId' | 'workspace'>) => Whose | null;

/** Patterns can also name a tool, such as every file of WhatsApp. That says whose it is only where nothing else does. */
const TOOL = /(?<![\p{L}\p{N}])(?:whatsapp|missive|slack|outlook|gmail|zoho|e-?mails?)(?![\p{L}\p{N}])/giu;

/** Null for a card in a hidden group: nothing is looked for there. */
export function whoseIs(config: Pick<RuntimeConfig, 'workspaces'>, contexts: Pick<ContextService, 'groupOf' | 'hiddenGroups' | 'getState'>): WhoseIs {
  return ({ groupId, workspace }) => {
    let now: { hidden: ReadonlySet<string>; groupOf: ReturnType<typeof contexts.groupOf>; own: string | null; isHidden: boolean } | null = null;
    /** The groups as they are now, since a look can go on for hours. Read once for all that is asked without a pause. */
    const groups = () => {
      if (now) return now;
      const [hidden, groupOf] = [contexts.hiddenGroups(), contexts.groupOf()];
      const own = groupId ?? groupOf(workspace);
      queueMicrotask(() => { now = null; });
      return (now = { hidden, groupOf, own, isHidden: own !== null && hidden.has(own) });
    };
    if (groups().isHidden) return null;
    const isOwn = (theirs: string) => {
      const { hidden, groupOf, own } = groups();
      const group = groupOf(theirs);
      return group ? group === own && !hidden.has(group) : theirs === workspace;
    };
    const clientsIn = (names: readonly Name[]) => names.flatMap((name) => (name ? matchWorkspaces(config, name, 'comms') : []));
    const withoutTools = (names: readonly Name[]) => names.map((name) => name?.replace(TOOL, ' '));
    const mayAppear: Whose['mayAppear'] = (names, colleagues = []) => {
      if (groups().isHidden) return false;
      for (const some of [withoutTools(names), withoutTools(colleagues), names]) {
        const theirs = clientsIn(some);
        if (theirs.length) return theirs.every(isOwn);
      }
      return true;
    };
    return {
      mayAppear,
      mayWrite: (chat, writer) => clientsIn(withoutTools(chat)).length > 0 || mayAppear([...chat, ...writer]),
      isFiled(hints) {
        const theirs = workspaceNamedBy(config, hints);
        return !groups().isHidden && (theirs === null || isOwn(theirs));
      },
      serves({ mode, workspaceIds }) {
        const { groupOf, own, isHidden } = groups();
        if (isHidden || mode !== 'selected') return !isHidden;
        const moved = contexts.getState().movedGroups ?? {};
        return workspaceIds.some((id) => (groupOf(id) ?? moved[id] ?? id) === own);
      },
    };
  };
}

export interface Person { address: string | null; names: readonly string[] }

/** Where anybody can have an address, so a shared domain says nothing about two people. */
const OPEN_TO_ALL = new RegExp(String.raw`^(?:(?:gmail|googlemail|outlook|hotmail|live|msn|passport|yahoo|ymail|rocketmail|aol|aim|icloud|me|mac|gmx|web|t-online|freenet|arcor|mail|email|inbox|` +
  String.raw`proton|protonmail|pm|tuta|tutanota|tutamail|keemail|fastmail|hey|hushmail|zoho|zohomail|yandex|ya|bk|list|rambler|qq|foxmail|163|126|yeah|sina|sohu|naver|daum|hanmail|nate|rediffmail|` +
  String.raw`orange|wanadoo|free|laposte|sfr|libero|virgilio|tiscali|alice|terra|uol|bol|seznam|wp|o2|onet|interia|abv|ukr|comcast|verizon|att|sbcglobal|bellsouth|cox|charter|earthlink|` +
  String.raw`btinternet|sky|talktalk|ntlworld|virginmedia|bigpond|optusnet|telus|shaw|rogers|sympatico|bluewin|posteo|mailbox|disroot|riseup|duck|mailfence|runbox|lycos|juno|netzero)` +
  String.raw`\.(?:com?|net|org|[a-z]{2})(?:\.[a-z]{2})?|(?:pacbell|optonline|windstream)\.net|privaterelay\.appleid\.com|users\.noreply\.github\.com)$`);

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** The names of everybody in a conversation but the person, those of their colleagues apart: the ones with an address where the person has one too. */
export function namesOfOthers(people: readonly Person[], own: readonly string[]): { names: string[]; colleagues: string[] } {
  const addresses = new Set(own.map((address) => address.trim().toLowerCase()));
  const domains = new Set([...addresses].filter((address) => address.includes('@')).map(domainOf).filter((domain) => !OPEN_TO_ALL.test(domain)));
  const [names, colleagues] = [new Set<string>(), new Set<string>()];
  for (const { address, names: called } of people) {
    if (address && addresses.has(address.trim().toLowerCase())) continue;
    const kind = address?.includes('@') && domains.has(domainOf(address.trim())) ? colleagues : names;
    for (const name of [address, ...called]) if (name) kind.add(name);
  }
  return { names: [...names], colleagues: [...colleagues] };
}
