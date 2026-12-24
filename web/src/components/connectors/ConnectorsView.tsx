import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BRAND, toolState, type ConnectorsOverviewResponse, type WorkspaceRoute } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { SectionLabel } from '@/components/SectionLabel';
import { useAgainWhenBack } from '@/lib/away';
import { connectorsApi } from '@/lib/connectors-api';
import type { WorkspaceDefinition } from '@/lib/types';
import { NO_PICKS } from '../whatsapp/chat-picks';
import { stateWords } from '../whatsapp/whatsapp-words';
import './tool-rows.css';
import { ToolList } from './ToolRow';
import { ToolScan } from './ToolScan';
import { computerWords, listWords, onDuskComputer, toolWords } from './tool-words';
import { useTools, without, words as whyFailed, type ToolsApi } from './useTools';
import { useWhatsAppSlot } from './whatsapp-slot';

/** The calls this page makes besides the ones of the list. Tests pass their own. */
export type AccountsApi = Pick<typeof connectorsApi, 'getOverview' | 'updateRouting' | 'deleteRemoteMcp' | 'revoke'>;

export interface ConnectorsViewProps {
  workspaces: WorkspaceDefinition[];
  /** Workspaces of hidden contexts. They are not named, but an account may still go to one. */
  hiddenWorkspaceIds?: readonly string[];
  /** The tool a suggestion in the inbox named. Its row comes into view, ready to connect. */
  openTool?: string | null;
  /** Another number each time a tool is asked for, so that an open page goes to it as well. */
  visit?: number;
  toolsApi?: ToolsApi;
  accountsApi?: AccountsApi;
}

/** Linear and Plane issues go to the workspace that claims their team or project, so there is nothing to choose. */
const BY_THEIR_PROJECT: ReadonlySet<string> = new Set(['linear', 'plane']);
const ASK_AGAIN_MS = 10_000;
/** WhatsApp has no row on a computer that is no Mac, so the page says where it can be connected. */
const NO_MAC = stateWords({ state: 'not_mac', selection: NO_PICKS }, false);

/** What an older version stored and nothing here reads: a server, or an account of a tool such as Gmail. */
interface Leftover {
  id: string;
  name: string;
  detail: string | null;
  remove: () => Promise<unknown>;
}

/** Where the items of each account show up, and what is left of an older version. */
function useAccounts(api: AccountsApi) {
  const [overview, setOverview] = useState<ConnectorsOverviewResponse | null>(null);
  /** Choices that are not saved yet. The row shows them, and goes back when one cannot be saved. */
  const [picked, setPicked] = useState<Record<string, WorkspaceRoute>>({});
  /** The last choice for each account while one is being saved. */
  const last = useRef<Record<string, WorkspaceRoute>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  // The list has no place for a failure here, so the accounts are asked for until they come.
  const [unread, setUnread] = useState(false);
  const [reads, setReads] = useState(1);
  const askAgain = () => setReads((n) => n + 1);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let off = false;
    api.getOverview().then(
      (next) => {
        if (off) return;
        setUnread(false);
        setOverview(next);
      },
      () => {
        if (off) return;
        setUnread(true);
        timer = setTimeout(askAgain, ASK_AGAIN_MS);
      }
    );
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [api, reads]);
  useAgainWhenBack(unread, askAgain);

  const say = (id: string, text: string) => setErrors((prev) => ({ ...prev, [id]: text }));

  const choose = async (id: string, workspaceId: string) => {
    const route: WorkspaceRoute = { mode: workspaceId ? 'selected' : 'all', workspaceIds: workspaceId ? [workspaceId] : [], updatedAt: null };
    const saving = id in last.current;
    last.current[id] = route;
    setPicked((prev) => ({ ...prev, [id]: route }));
    // One choice of an account is saved at a time, so the last one is also the last to arrive.
    if (saving) return;
    let problem: string;
    let sent: WorkspaceRoute;
    do {
      sent = last.current[id];
      problem = '';
      try {
        const { routing } = await api.updateRouting(id, { mode: sent.mode, workspaceIds: sent.workspaceIds });
        setOverview((prev) => prev && { ...prev, connectors: prev.connectors.map((c) => (c.id === id ? { ...c, routing } : c)) });
      } catch (err) {
        problem = `Could not save that. ${whyFailed(err)}`;
      }
    } while (last.current[id] !== sent);
    delete last.current[id];
    say(id, problem);
    setPicked((prev) => without(prev, id));
  };

  const { connectors = [], remoteMcps = [] } = overview ?? {};
  const leftovers: Leftover[] = [
    ...connectors.filter((c) => !c.readable && c.status !== 'disconnected')
      .map(({ id, name, accountLabel }) => ({ id, name, detail: accountLabel, remove: () => api.revoke(id) })),
    ...remoteMcps.map(({ id, name, endpoint }) => ({ id, name, detail: endpoint, remove: () => api.deleteRemoteMcp(id) })),
  ];
  const removeLeftover = async ({ id, name, remove }: Leftover) => {
    say(id, '');
    try {
      await remove();
      const others = <T extends { id: string }>(list: T[]) => list.filter((one) => one.id !== id);
      setOverview((prev) => prev && { ...prev, connectors: others(prev.connectors), remoteMcps: others(prev.remoteMcps) });
    } catch (err) {
      say(id, `Could not remove ${name}. ${whyFailed(err)}`);
    }
  };

  return { overview, picked, errors, choose, leftovers, removeLeftover };
}

/** Which workspace shows what comes in from one account. */
function ShowsIn({
  id, name, route, messages, usual, workspaces, hiddenIds, onChoose,
}: {
  id: string;
  name: string;
  route: WorkspaceRoute;
  /** All messages of an account go to one workspace. Of its other items, each goes where it fits. */
  messages: boolean;
  /** Where messages go while nothing is chosen. */
  usual: string | null;
  workspaces: WorkspaceDefinition[];
  hiddenIds: readonly string[];
  onChoose: (workspaceId: string) => void;
}) {
  const label = (ws: string) => workspaces.find((known) => known.id === ws)?.label;
  // One that was removed since counts no more.
  const picks = route.mode === 'selected' ? route.workspaceIds.filter((ws) => hiddenIds.includes(ws) || label(ws) !== undefined) : [];
  const chosen = messages ? [picks[0] ?? usual].filter((ws) => ws !== null) : picks;
  if (messages && chosen.length === 0) return null;
  const names = chosen.flatMap((ws) => label(ws) ?? []);
  const hidden = chosen.length - names.length;
  // Several were chosen on an older version of this page, or one that is hidden since.
  const kept = chosen.length > 1 || hidden > 0;
  if (hidden > 0) names.push(`${hidden} hidden workspace${hidden === 1 ? '' : 's'}`);
  const fits = 'the workspace that fits';
  return (
    <label className="tool-shows">
      Shows in
      {/* The words are drawn in the row's own size, and the list box lies over them. */}
      <span className="tool-shows-pick">
        <span aria-hidden="true">{listWords(names) || fits}</span>
        <ChevronDown aria-hidden="true" />
        <select
          aria-label={`${name} shows in`}
          value={kept ? 'kept' : (chosen[0] ?? '')}
          data-tool-shows={id}
          onChange={(event) => onChoose(event.target.value)}
        >
          {!messages && <option value="">{fits}</option>}
          {workspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.label}
            </option>
          ))}
          {kept && <option value="kept">{listWords(names)}</option>}
        </select>
      </span>
    </label>
  );
}

const Problem = ({ text }: { text?: string }) =>
  text ? (
    <span className="onb-status" data-tone="warn" role="alert">
      {text}
    </span>
  ) : null;

/** How many frames the page waits for the row of WhatsApp: about two seconds. */
const ROW_FRAMES = 120;

/**
 * Settings, Connectors: the same list of tools and the same scan as in setup. A connected tool also
 * says which workspace shows its items.
 */
export function ConnectorsView({ workspaces, hiddenWorkspaceIds = [], openTool = null, visit = 0, toolsApi, accountsApi = connectorsApi }: ConnectorsViewProps) {
  const tools = useTools({ api: toolsApi });
  const { overview, picked, errors, choose, leftovers, removeLeftover } = useAccounts(accountsApi);
  // Its row opens itself, because what to do about it stands in its panel. For that it is drawn anew, which keeps its step and its picks.
  const whatsapp = useWhatsAppSlot(tools.places, openTool === 'whatsapp' ? { initiallyOpen: true } : {}, openTool === 'whatsapp' ? visit : null);
  const place = tools.setup ? computerWords(tools.setup.computer, onDuskComputer()) : 'this computer';
  const services = tools.services ?? [];
  const connected = services.filter((s) => toolState(s) === 'connected').length + (whatsapp.connected ? 1 : 0);

  /** The visit that is done. After that the page is the person's. */
  const done = useRef<number | null>(null);
  useEffect(() => {
    if (!openTool || done.current === visit || !tools.setup || !tools.services) return;
    done.current = visit;
    const service = tools.services.find((s) => s.id === openTool);
    if (service && toolWords(service, place).main?.press.kind === 'open' && !tools.row(openTool).open) tools.toggle(openTool);
    // Where WhatsApp has no row, the note about it says where it can be connected.
    const mark = openTool === 'whatsapp' && !tools.setup.computer.mac ? '[data-no-whatsapp]' : `[data-onb-service="${openTool}"]`;
    const show = (framesLeft: number) => requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(mark);
      if (!row) {
        // The row of WhatsApp comes with an answer of its own, a moment after the others.
        if (framesLeft > 0) show(framesLeft - 1);
        return;
      }
      row.scrollIntoView({ block: 'center' });
      // Where its button only comes with the answer of the company, the row takes the keyboard.
      (row.querySelector<HTMLElement>('[data-onb-connect]') ?? row).focus({ preventScroll: true });
    });
    show(openTool === 'whatsapp' ? ROW_FRAMES : 0);
  }, [openTool, place, tools, visit]);

  const choice = workspaces.length + hiddenWorkspaceIds.length > 1;
  return (
    <div data-connectors-view className="tools-page">
      <div className="tools-page-parts">
        <ToolScan tools={tools} place={place} />
        <section className="tools-page-list" aria-labelledby="tools-page-title">
          <div className="tools-page-head">
            <SectionLabel>
              <span id="tools-page-title">Your tools</span>
            </SectionLabel>
            {connected > 0 && (
              <span className="onb-pill" data-tone="ok">
                {connected} connected
              </span>
            )}
          </div>
          <ToolList
            tools={tools}
            place={place}
            slot={whatsapp.slot}
            more={({ id, name, intake }) => {
              const account = overview?.connectors.find((c) => c.id === id);
              if (!choice || !account || !intake || BY_THEIR_PROJECT.has(id)) return null;
              return (
                <>
                  <ShowsIn
                    id={id}
                    name={name}
                    route={picked[id] ?? account.routing}
                    messages={account.category === 'client_and_team_comms'}
                    usual={overview!.defaultWorkspaceId}
                    workspaces={workspaces}
                    hiddenIds={hiddenWorkspaceIds}
                    onChoose={(workspaceId) => void choose(id, workspaceId)}
                  />
                  <Problem text={errors[id]} />
                </>
              );
            }}
          />
          {tools.setup && !tools.setup.computer.mac && (
            <p tabIndex={-1} className="tools-page-note" data-no-whatsapp>
              {NO_MAC.title}. {NO_MAC.lines.at(-1)}
            </p>
          )}
          {leftovers.length > 0 && (
            <div className="tools-old">
              <SectionLabel>Added on an older version</SectionLabel>
              <p>{BRAND.name} does not read these, so you can remove them.</p>
              <ul>
                {leftovers.map((old) => (
                  <li key={old.id} data-tool-leftover={old.id}>
                    <span>
                      <strong>{old.name}</strong> {old.detail}
                    </span>
                    <button type="button" className="onb-btn" data-size="xs" aria-label={`Remove ${old.name}`} onClick={() => void removeLeftover(old)}>
                      Remove
                    </button>
                    <Problem text={errors[old.id]} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
        <p className="tools-page-note">Keys you paste are kept encrypted on {place}. A message goes out only after you confirm it.</p>
      </div>
    </div>
  );
}
