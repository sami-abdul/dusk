import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BRAND, toolState, type ConnectorsOverviewResponse, type RemoteMcpServer, type WorkspaceRoute } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { SectionLabel } from '@/components/SectionLabel';
import { connectorsApi } from '@/lib/connectors-api';
import type { WorkspaceDefinition } from '@/lib/types';
import './tool-rows.css';
import { ToolList } from './ToolRow';
import { ToolScan } from './ToolScan';
import { computerWords, listWords, onDuskComputer, toolWords } from './tool-words';
import { useTools, without, words as whyFailed, type ToolsApi } from './useTools';
import { useWhatsAppSlot } from './whatsapp-slot';

/** The calls this page makes besides the ones of the list. Tests pass their own. */
export type AccountsApi = Pick<typeof connectorsApi, 'getOverview' | 'updateRouting' | 'deleteRemoteMcp'>;

export interface ConnectorsViewProps {
  workspaces: WorkspaceDefinition[];
  /** Workspaces of hidden contexts. They are not named, but an account may still go to one. */
  hiddenWorkspaceIds?: readonly string[];
  /** The tool a suggestion in the inbox named. Its row comes into view, ready to connect. */
  openTool?: string | null;
  toolsApi?: ToolsApi;
  accountsApi?: AccountsApi;
}

/** Linear and Plane issues go to the workspace that claims their team or project, so there is nothing to choose. */
const BY_THEIR_PROJECT: ReadonlySet<string> = new Set(['linear', 'plane']);
const ASK_AGAIN_MS = 10_000;

/** Where the items of each account show up, and the servers added on an older version of this page. */
function useAccounts(api: AccountsApi) {
  const [overview, setOverview] = useState<ConnectorsOverviewResponse | null>(null);
  /** Choices that are not saved yet. The row shows them, and goes back when one cannot be saved. */
  const [picked, setPicked] = useState<Record<string, WorkspaceRoute>>({});
  /** The last choice for each account while one is being saved. */
  const last = useRef<Record<string, WorkspaceRoute>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  // The list has no place for a failure here, so the accounts are asked for until they come.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let off = false;
    const ask = () =>
      void api.getOverview().then(
        (next) => off || setOverview(next),
        () => off || (timer = setTimeout(ask, ASK_AGAIN_MS))
      );
    ask();
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [api]);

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

  const removeServer = async ({ id, name }: RemoteMcpServer) => {
    say(id, '');
    try {
      await api.deleteRemoteMcp(id);
      setOverview((prev) => prev && { ...prev, remoteMcps: prev.remoteMcps.filter((server) => server.id !== id) });
    } catch (err) {
      say(id, `Could not remove ${name}. ${whyFailed(err)}`);
    }
  };

  return { overview, picked, errors, choose, removeServer };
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
  const picked = route.mode === 'selected' ? route.workspaceIds : messages && usual ? [usual] : [];
  const chosen = messages ? picked.slice(0, 1) : picked;
  if (messages && chosen.length === 0) return null;
  const names = chosen.flatMap((ws) => workspaces.find((known) => known.id === ws)?.label ?? []);
  // Several were chosen on an older version of this page, or one that is hidden or gone since.
  const kept = chosen.length > 1 || names.length < chosen.length;
  const hidden = chosen.filter((ws) => hiddenIds.includes(ws)).length;
  if (hidden > 0) names.push(`${hidden} hidden workspace${hidden === 1 ? '' : 's'}`);
  if (chosen.length > 0 && names.length === 0) names.push('a workspace that is gone');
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

/**
 * Settings, Connectors: the same list of tools and the same scan as in setup. A connected tool also
 * says which workspace shows its items.
 */
export function ConnectorsView({ workspaces, hiddenWorkspaceIds = [], openTool = null, toolsApi, accountsApi = connectorsApi }: ConnectorsViewProps) {
  const tools = useTools({ api: toolsApi });
  const { overview, picked, errors, choose, removeServer } = useAccounts(accountsApi);
  const whatsapp = useWhatsAppSlot(tools.places);
  const place = tools.setup ? computerWords(tools.setup.computer, onDuskComputer()) : 'this computer';
  const services = tools.services ?? [];
  const connected = services.filter((s) => toolState(s) === 'connected').length + (whatsapp.connected ? 1 : 0);

  const opened = useRef(false);
  useEffect(() => {
    if (!openTool || opened.current || !tools.services) return;
    opened.current = true;
    const service = tools.services.find((s) => s.id === openTool);
    if (service && toolWords(service, place).main?.press.kind === 'open') tools.toggle(openTool);
    requestAnimationFrame(() => {
      const row = document.querySelector(`[data-onb-service="${openTool}"]`);
      row?.scrollIntoView({ block: 'center' });
      row?.querySelector<HTMLElement>('[data-onb-connect]')?.focus({ preventScroll: true });
    });
  }, [openTool, place, tools]);

  const choice = workspaces.length + hiddenWorkspaceIds.length > 1;
  const oldServers = overview?.remoteMcps ?? [];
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
              if (!account || !intake || BY_THEIR_PROJECT.has(id)) return null;
              const route = picked[id] ?? account.routing;
              // With one workspace there is a choice only for an account that was given one, which may be gone since.
              if (!choice && route.mode !== 'selected') return null;
              return (
                <>
                  <ShowsIn
                    id={id}
                    name={name}
                    route={route}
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
          {oldServers.length > 0 && (
            <div className="tools-old">
              <SectionLabel>Added on an older version</SectionLabel>
              <p>{BRAND.name} does not read these servers, so you can remove them.</p>
              <ul>
                {oldServers.map((server) => (
                  <li key={server.id} data-old-server={server.id}>
                    <span>
                      <strong>{server.name}</strong> {server.endpoint}
                    </span>
                    <button type="button" className="onb-btn" data-size="xs" aria-label={`Remove ${server.name}`} onClick={() => void removeServer(server)}>
                      Remove
                    </button>
                    <Problem text={errors[server.id]} />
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
