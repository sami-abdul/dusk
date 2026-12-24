import {
  BRAND, isActionableHealthCheck, isNonOkConnectorCheck, isTrackerAuthError, toolState,
  type ActionableHealthSummary, type ConnectorSetupResponse, type HealthCheck, type MachineHealth, type RouteKind, type T3Fault,
  type T3Health, type T3Plans, type TidyingFault, type WhatsAppStatusResponse,
} from '@dusk/shared';
import { formatLocalTime, localDateOffset } from '@/lib/api';
import { WHATSAPP_MAC_STATES } from '@dusk/shared/whatsapp';
import { planRoom, roomAgain, SOME_LESS, untilItRuns } from '../tidying/plans';
import { hasPicks, onDuskMac, rowWords, stateWords } from '../whatsapp/whatsapp-words';

/**
 * What Health and the strip over the other pages say. The rows in the state keep the texts the server
 * stored, because the tidying reads those. A person never sees them: every sentence is made here.
 */

const { name } = BRAND;

/** `ok` is only for a state that was read and is good. */
export type HealthTone = 'ok' | 'high' | 'neutral';

/** The part of Settings where something is fixed. */
export type FixPlace = 'connections' | 'connectors' | 'tidying-plan';

/** One thing that needs a look, with the one place where it is fixed, when there is one. */
export interface HealthEntry {
  id: string;
  tone: 'urgent' | 'high';
  /** What stands before the title: the logo of a tool or a plan's driver, the icon of the machine as in its row, or another icon. */
  picture: { tool: string; name: string } | { plan: string; name: string } | { machine: MachineHealth['kind'] } | { icon: 't3' | 'account' };
  title: string;
  line: string;
  fix: { text: string; to: FixPlace } | null;
}

type Words = Pick<HealthEntry, 'title' | 'line'> & { fix?: HealthEntry['fix'] };

const CONNECT_AGAIN = { text: 'Connect again', to: 'connectors' } as const;
const SIGN_IN_LINE = 'Your agents cannot use this plan until then. Sign in to it in T3.';
/** Said of what this app does not read itself, so it cannot promise another try. */
const AGENTS_READ = 'Your agents read it on their own';

function t3Words(fault: T3Fault): Words {
  switch (fault.kind) {
    case 'missing':
      return {
        title: 'T3 is not connected', line: `${name} reads your agents from T3. Nothing new comes in until it is connected.`,
        fix: { text: 'Connect T3', to: 'connections' },
      };
    case 'other_profile':
      return {
        title: `${name} was set up with another T3`,
        line: `It reads nothing from the T3 on this computer. Open the other T3 again, or start ${name} with an empty inbox to use this one.`,
      };
    case 'silent': {
      // It was never let in, so opening it is not what puts it right.
      if (fault.machine.state === 'history' && fault.machine.reason) {
        return {
          title: `Threads on ${fault.machine.name} cannot be answered`,
          line: `They show, but ${name} cannot connect to T3 there. ${fault.machine.reason}`,
          fix: { text: 'Connect it', to: 'connections' },
        };
      }
      const shown = fault.machine.state === 'history' ? 'Its threads show, but you cannot answer them. ' : '';
      return {
        title: `T3 on ${fault.machine.name} does not answer`,
        line: `${shown}If T3 is closed there, open it. ${name} connects by itself.`,
      };
    }
    case 'refused':
      return {
        title: `Connect ${fault.machine.name} again`,
        line: `${fault.machine.reason ?? 'Its T3 refused.'} Nothing new comes in from it until then.`,
        fix: { text: 'Connect it again', to: 'connections' },
      };
  }
}

/** A tool's own name, out of the name of its row, such as `GitHub account` or `Linear Tracker`. */
const toolName = (check: HealthCheck) => check.name.replace(/ (?:account|tracker|connector)$/i, '');

/** The tool a row is about when it is one of those in Settings: `github` for `linked:github`. */
const toolId = (check: HealthCheck) => /^(?:connector|linked):(.+)$/.exec(check.id)?.[1] ?? null;

/** What a read that brought only a part left out. Null for any other read. */
function leftOut(summary: string): string | null {
  // An account read with a sign-in names it after the count of its items.
  const named = /^\d+ items? needs? you\. (.+)$/.exec(summary);
  if (named) return named[1];
  if (!/\bpartial\b/i.test(summary)) return null;
  return /\bleft out\b/.test(summary) ? 'What could not be read is missing here.' : 'What could not be read shows as it was.';
}

function checkWords(check: HealthCheck): Words {
  const tool = toolName(check);
  const broken = check.state === 'broken';
  const again = `${name} tries again by itself.`;
  switch (check.id) {
    case 't3:history-reader':
      return { title: "T3's history could not be read", line: `Some cards may be missing. ${again}` };
    case 't3:runtime-requests':
      return { title: "T3's open questions could not be read", line: `An agent that waits for you may be missing. ${again}` };
    case 'wattson:logins':
      return { title: 'A plan needs a new sign-in', line: SIGN_IN_LINE };
    case 'linked:collection':
      return {
        title: 'Your tools could not be read', line: `${name} could not open their saved sign-ins. The cards you have stay.`,
        fix: { text: 'Open your tools', to: 'connectors' },
      };
    case 'connector:whatsapp': {
      // The words of its own panel, which says the rest.
      const state = WHATSAPP_MAC_STATES.find((known) => known === check.detail) ?? 'unreadable';
      const { title, lines } = stateWords({ state, selection: { allChats: true, chatIds: [] } }, onDuskMac());
      return { title, line: lines[0], fix: broken ? { text: 'See what to do', to: 'connectors' } : null };
    }
    case 'connector:whatsapp-bridge':
      return {
        title: 'No new WhatsApp messages for a while',
        line: check.lastSuccessAt ? `The last one came in at ${formatLocalTime(check.lastSuccessAt)}.` : 'Check the program that brings them in.',
      };
  }
  if (check.id.startsWith('sub-auth:')) return { title: `Sign in to ${check.id.slice('sub-auth:'.length)} again`, line: SIGN_IN_LINE };
  if (check.state === 'unknown') return { title: `${tool} was not checked yet`, line: toolId(check) ? again : `${AGENTS_READ}.` };
  if (toolId(check)) {
    const old = 'You see what it sent last.';
    if (broken && check.id.startsWith('linked:')) {
      return { title: `Connect ${tool} again`, line: `It no longer lets ${name} in, so nothing new comes in from it.`, fix: CONNECT_AGAIN };
    }
    // One project that refuses says nothing about the key when the others were read.
    const missing = leftOut(check.summary);
    if (missing) {
      const fix = broken ? { text: 'Open in Settings', to: 'connectors' } as const : null;
      return { title: `Not everything in ${tool} could be read`, line: `${missing} ${again}`, fix };
    }
    if (broken && isTrackerAuthError(check.summary)) {
      return { title: `${tool} does not accept the key`, line: 'Nothing new comes in from it until you connect it again.', fix: CONNECT_AGAIN };
    }
    if (broken) {
      return { title: `${tool} could not be read for a while`, line: `${old} ${name} keeps trying.`, fix: { text: 'Open in Settings', to: 'connectors' } };
    }
    return { title: `${tool} could not be read`, line: `${old} ${again}` };
  }
  // What the agents of this computer read by themselves, such as a mailbox for their notes.
  if (broken && /^re-?auth/i.test(check.repairHint ?? '')) return { title: `Sign in to ${tool} again`, line: 'Your agents cannot read it until then.' };
  if (!broken) return { title: `${tool} was not read in full`, line: `${AGENTS_READ}, and something may be missing.` };
  return { title: `${tool} does not work`, line: `${AGENTS_READ}, and could not. Ask them what is wrong.` };
}

function tidyingWords({ plan, covered }: TidyingFault): Words {
  const fix = { text: 'Pick another plan', to: 'tidying-plan' } as const;
  if (!plan) {
    const until = covered ? 'Until you pick another one, tidying uses one of the others.' : 'Tidying waits until you pick another one.';
    return { title: 'The plan for tidying is gone', line: `T3 no longer has the one you picked. ${until}`, fix };
  }
  const { displayName, quota } = plan;
  const title = quota.note === 'Signed out in T3' ? `${displayName} is signed out in T3`
    : quota.note === 'Turned off in T3' ? `${displayName} is turned off in T3`
    : quota.exhausted ? `${displayName} is out of room${quota.oneModel ? ' for the model you picked' : ''}`
    : `T3 cannot use ${displayName}`;
  return { title, line: untilItRuns(plan, covered), fix: quota.oneModel ? { ...fix, text: 'Pick another model' } : fix };
}

/**
 * Everything that needs a look, the worst first. It holds one entry for each thing the badge of Health
 * counts, so the two never disagree.
 */
export function healthEntries(summary: ActionableHealthSummary): HealthEntry[] {
  const check = (row: HealthCheck, tone: HealthEntry['tone']): HealthEntry => {
    const tool = toolId(row);
    const picture = tool && tool !== 'collection' ? { tool, name: toolName(row) }
      : row.id.startsWith('t3:') ? { icon: 't3' as const } : { icon: 'account' as const };
    return { id: row.id, tone, picture, fix: null, ...checkWords(row) };
  };
  const { tidyingFault } = summary;
  return [
    ...summary.t3Faults.map((fault): HealthEntry => ({
      id: 'machine' in fault ? `machine:${fault.machine.id}` : `t3:${fault.kind}`, tone: 'urgent',
      picture: fault.kind === 'refused' ? { machine: fault.machine.kind } : { icon: 't3' }, fix: null, ...t3Words(fault),
    })),
    ...summary.reauthChecks.map((row) => check(row, 'urgent')),
    ...summary.signedOutSubscriptions.map((sub): HealthEntry => ({
      id: `signed-out:${sub.id}`, tone: 'urgent', picture: { icon: 'account' }, title: `Sign in to ${sub.name} again`, line: SIGN_IN_LINE, fix: null,
    })),
    ...summary.faultyConnectors.map((row) => check(row, 'urgent')),
    ...summary.nonOkConnectors.map((row) => check(row, 'high')),
    ...(tidyingFault ? [{
      id: 'tidying', tone: 'high' as const, fix: null, ...tidyingWords(tidyingFault),
      picture: tidyingFault.plan ? { plan: tidyingFault.plan.driver, name: tidyingFault.plan.displayName } : { icon: 'account' as const },
    }] : []),
  ];
}

/** `14:05` for a time today, else `21 Dec, 14:05`, on the viewer's own clock. */
export function clockWords(at: string | number, nowMs = Date.now()): string {
  const iso = new Date(at).toISOString();
  const words = formatLocalTime(iso);
  return localDateOffset(0, Date.parse(iso)) === localDateOffset(0, nowMs) ? words.split(', ').at(-1)! : words;
}

/** `just now`, `1 minute ago`, `3 hours ago`. Null for no time, or the 0 of a server that never checked. */
export function agoWords(iso: string, nowMs = Date.now()): string | null {
  const at = Date.parse(iso);
  if (!(at > 0)) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (minutes < 1) return 'just now';
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** `Laptop`, `Laptop and Attic`, `Laptop, Attic and Garage`. */
const list = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** The machines by name, or how many they are. */
const some = (machines: readonly MachineHealth[]) => (machines.length > 3 ? `${machines.length} machines` : list(machines.map((machine) => machine.name)));

export interface HealthHeadline {
  kind: 'lost' | 'connecting' | 'offline' | 'read_only' | 'stale' | 'ok';
  title: string;
  line: string;
}

/** The headline while T3 is connected and nothing needs a look. Machines that were turned off are not missed. */
function machinesHeadline({ machines }: T3Health): HealthHeadline {
  const on = machines.filter((machine) => machine.state !== 'off');
  const readOnly = on.filter((machine) => machine.state === 'read_only');
  const away = on.filter((machine) => machine.state !== 'connected' && machine.state !== 'read_only');
  const gone = away.filter((machine) => machine.silent);
  const coming = away.filter((machine) => !machine.silent);
  const cannot = readOnly.length > 0 && `${some(readOnly)} can be read, but not answered`;
  const rest = cannot ? `${cannot}.` : 'Everything else works.';
  if (gone.length > 0) {
    const [it, is] = gone.length === 1 ? ['it', 'it is'] : ['them', 'they are'];
    // One cause for all of them is here and not there, such as Tailscale that is off.
    const cause = gone.every((machine) => machine.reason === gone[0].reason) ? gone[0].reason : null;
    return {
      kind: 'offline', title: `${some(gone)} ${gone.length === 1 ? 'is' : 'are'} offline`,
      line: `${cause ?? `Nothing new comes in from ${it} until ${is} back.`} ${
        coming.length === 0 ? rest : `${cannot ? `${cannot}. ` : ''}Connecting to ${some(coming)}.`}`,
    };
  }
  if (away.length > 0) return { kind: 'connecting', title: `Connecting to ${some(away)}`, line: rest };
  if (cannot) return { kind: 'read_only', title: cannot, line: 'Press Manage machines to allow replies. Everything else works.' };
  const where = on.length === 1 ? `T3 on ${on[0].name} is connected.` : `T3 is connected on ${on.length === 2 ? 'both' : `all ${on.length}`} machines.`;
  return { kind: 'ok', title: 'Everything works', line: on.length === 0 ? `${name} reads T3 through its history.` : where };
}

/**
 * How things stand, in one sentence. Null while something needs a look, because the list says it then.
 * That everything works is said only when T3 is connected on every machine, the page hears the
 * server and the last check is recent. Why it does not hear the server is for the line on top of the app.
 */
export function healthHeadline({ t3, entries, lostSince, syncedAt, stale, nowMs = Date.now() }: {
  t3: T3Health | undefined;
  entries: number;
  /** From when the facts are while the page does not hear the server. */
  lostSince: number | null;
  syncedAt: string;
  /** The last check is minutes old although the page hears the server. */
  stale: boolean;
  nowMs?: number;
}): HealthHeadline | null {
  if (entries > 0) return null;
  if (lostSince !== null) {
    return { kind: 'lost', title: `This is how it was at ${clockWords(lostSince, nowMs)}`, line: `The page looks again as soon as ${name} answers.` };
  }
  if (!t3 || t3.state === 'connecting') return { kind: 'connecting', title: 'Connecting to T3', line: 'This can take up to a minute.' };
  if (t3.state !== 'connected') {
    return t3.machines.every((machine) => machine.state === 'off')
      ? { kind: 'offline', title: 'Every machine is turned off', line: 'Nothing comes in from T3 until you turn one on.' }
      : { kind: 'offline', title: 'No machine is connected', line: 'Nothing new comes in from T3 until one of them is back.' };
  }
  if (stale) {
    const ago = agoWords(syncedAt, nowMs);
    return ago
      ? { kind: 'stale', title: `Last checked ${ago}`, line: 'What you see may be out of date. Press Check now.' }
      : { kind: 'connecting', title: 'Checking for the first time', line: 'This can take up to a minute.' };
  }
  return machinesHeadline(t3);
}

/** How a machine, a tool or a plan stands, for its row. */
export interface StateWords {
  state: string;
  tone: HealthTone;
  line: string | null;
}

/** How a machine is reached. The T3 beside the server needs no word, another one on the same computer does. */
const REACHED: Record<RouteKind, string> = {
  local: 'Another T3 on this computer', lan: 'Through your own network', tailscale: 'Through Tailscale', t3_connect: 'Through T3 Connect',
};

export function machineWords(machine: MachineHealth, { otherProfile = false, nowMs = Date.now() } = {}): StateWords {
  const { state, route, reason, silent, thisDevice, lastSuccessAt } = machine;
  const words = (said: string, tone: HealthTone = 'neutral', line: string | null = null): StateWords => ({ state: said, tone, line });
  if (state === 'connected') return words('Connected', 'ok', !route || (thisDevice && route === 'local') ? null : REACHED[route]);
  if (state === 'read_only') return words('Read only', 'high', reason);
  if (state === 'off') return words('Turned off');
  if (thisDevice && otherProfile) return words('Another T3 runs here', 'high');
  // T3 on this computer lets the server in again by itself, so only one that stays out needs the person.
  if (state === 'refused' && (silent || !thisDevice)) return words('Connect again', 'high', reason);
  if (!silent) return words('Connecting');
  if (state === 'history' && reason) return words('Cannot be answered', 'high', reason);
  if (thisDevice) return words('Does not answer', 'high', state === 'history' ? 'Its threads show, but cannot be answered.' : null);
  return words(lastSuccessAt ? `Offline since ${clockWords(lastSuccessAt, nowMs)}` : 'Offline', 'neutral', reason);
}

export interface HealthTool extends StateWords {
  id: string;
  name: string;
}

/** The tools that are connected, or were and need a new sign-in. The others are in Settings. */
export function toolRows(setup: ConnectorSetupResponse | null, whatsapp: WhatsAppStatusResponse | null): HealthTool[] {
  const rows = (setup?.services ?? []).flatMap((service): HealthTool[] => {
    const { id, intake } = service;
    const row = (state: string, tone: HealthTone, line: string | null): HealthTool[] => [{ id, name: service.name, state, tone, line }];
    const state = toolState(service);
    if (state === 'sign_in_again') return row('Connect again', 'high', null);
    if (state !== 'connected') return [];
    if (intake?.state === 'failed') return row('Cannot be read', 'high', intake.line);
    if (intake?.state === 'reading') return row('Reading', 'neutral', intake.line);
    // The words of Settings, but never as good: it has not answered since that check.
    if (service.status === 'error') return row('Connected', 'neutral', 'The last check of this account did not work.');
    return row('Connected', 'ok', intake?.line ?? service.blurb);
  });
  if (whatsapp?.connected && hasPicks(whatsapp.selection)) {
    const { state, line } = rowWords(whatsapp, onDuskMac(), null);
    const read = state === 'connected';
    rows.push({ id: 'whatsapp', name: 'WhatsApp', state: read ? 'Connected' : 'Cannot be read', tone: read ? 'ok' : 'high', line });
  }
  return rows;
}

export interface HealthPlan extends StateWords {
  id: string;
  name: string;
  driver: string;
}

/**
 * Every plan with the room it has left. Good only when T3 said so just now. While it did not, plans
 * that nobody has numbers for are no list to show.
 */
export function planRows({ plans, live }: T3Plans, nowMs = Date.now()): HealthPlan[] {
  if (!live && plans.every((plan) => plan.quota.headroomPct === null && !plan.quota.exhausted)) return [];
  return plans.map((plan) => {
    const room = planRoom(plan);
    const out = plan.quota.exhausted && room.tone === 'none';
    return {
      id: plan.providerInstanceId, name: plan.displayName, driver: plan.driver,
      state: room.text, tone: out || room.tone === 'low' ? 'high' : room.tone === 'ok' && live ? 'ok' : 'neutral',
      line: roomAgain(plan, nowMs) ?? (plan.quota.someLess && room.pct ? `${SOME_LESS}.` : null),
    };
  });
}

/**
 * What the page says about the computer itself: one line, by the name it has among the machines, and
 * what its agents check on their own.
 */
export function computerRows(health: readonly HealthCheck[], t3: T3Health | undefined): { line: string | null; more: HealthCheck[] } {
  const counted = (row: HealthCheck) => isActionableHealthCheck(row) || isNonOkConnectorCheck(row);
  const host = health.find((row) => row.id === 'host:local-resources');
  const here = t3?.machines.find((machine) => machine.thisDevice)?.name ?? host?.name;
  return {
    line: host?.summary ? [`${name} runs on ${here}.`, host.summary, host.repairHint].filter(Boolean).join(' ') : null,
    more: health.filter((row) => row !== host && row.id !== 't3:profile' && !counted(row) &&
      !/^(?:linked:|connector:(?:linear|plane|whatsapp)$)/.test(row.id)),
  };
}
