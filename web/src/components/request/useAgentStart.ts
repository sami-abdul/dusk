import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { takesRequest } from '@dusk/shared/card-requests';
import { resolveWorkstreamEffort } from '@/components/composer/ModelEffortPicker';
import { LOOK_MS, type SendProblem } from '@/components/composer/useCardReply';
import { HERE, projectOn, startPlaces, stillListed, t3Plan, type StartPlace, type Target } from '@/components/new-thread/places';
import { useMachinePlans } from '@/components/new-thread/useMachinePlans';
import type { AgentStart } from '@/lib/api';
import type { ModelEffortSelection, ProviderCatalogEntry } from '@/lib/pr11-types';
import type { DashboardSnapshot, InboxCard, PlanChoice, T3Project } from '@/lib/types';

/** What the person picked for one card. This window keeps it. Without a plan the usual one counts, and null leaves it to T3. */
interface Picked {
  target?: Target;
  plan?: ModelEffortSelection | null;
  /** The place that stood there when they began to type. */
  held?: Target;
}

const KEY = 'ci.start.';

function readPicked(cardId: string): Picked {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY + cardId) ?? '{}') as Picked;
  } catch {
    return {};
  }
}

function keepPicked(cardId: string, picked: Picked): void {
  try {
    window.sessionStorage.setItem(KEY + cardId, JSON.stringify(picked));
  } catch {
    // Without the note the box begins with the usual place again.
  }
}

/** Only a connection knows a start again when it is tried twice, so the `t3` command of this computer is no place here. */
const overConnection = (places: readonly StartPlace[]): StartPlace[] => places.flatMap((place) => {
  const projects = place.projects.filter(({ environmentId }) => environmentId);
  return place.id !== HERE && (projects.length || place.closed) ? [{ ...place, projects }] : [];
});

const selectionOf = ({ provider, model, options = {} }: PlanChoice, plans: ProviderCatalogEntry[]): ModelEffortSelection => ({
  providerId: provider, model, ...resolveWorkstreamEffort({ activeProvider: provider, activeModel: model, activeOptions: options }, plans),
});

const choiceOf = ({ providerId, model, effort, effortOptionId }: ModelEffortSelection): PlanChoice => ({
  provider: providerId, model, ...(effort && effortOptionId && { options: { [effortOptionId]: effort } }),
});

/** Where the words of a card start an agent, and with what, as its box shows it. */
export interface AgentStartChoice {
  places: readonly StartPlace[];
  place: StartPlace | null;
  project: T3Project | null;
  /** The name of the machine when it is another computer, which cannot read the files of this one. */
  elsewhere: string | null;
  /** Null until everything is known that a start needs. */
  start: AgentStart | null;
  /** The picked plan reads the words first, so an agent starts only when they need one. */
  isRead: boolean;
  problem: SendProblem | null;
  /** Whether the place or the plan changed by itself just now, so the person has not looked at it yet. */
  isNews: () => boolean;
  /** The plans there, and the one that the agent gets. Null when T3 picks one and nobody knows which. */
  plans: ProviderCatalogEntry[];
  plan: ModelEffortSelection | null;
  /** T3 picks the plan. */
  byT3: boolean;
  /** The plans are on their way. */
  reading: boolean;
  pickMachine: (id: string) => void;
  pickProject: (id: string) => void;
  pickPlan: (plan: ModelEffortSelection | null) => void;
  readPlans: () => void;
}

/** Whether what stands on the screen came there by itself a moment ago. What the person picked is no news to them, nor is what shows for the first time. */
function useNews(shows: string | null, picked: Picked): () => boolean {
  const seen = useRef({ shows, picked, since: -Infinity });
  useLayoutEffect(() => {
    const before = seen.current;
    if (before.picked !== picked) seen.current = { shows, picked, since: -Infinity };
    else if (shows !== null && shows !== before.shows) seen.current = { shows, picked, since: before.shows === null ? -Infinity : performance.now() };
  }, [shows, picked]);
  return () => performance.now() - seen.current.since < LOOK_MS;
}

/**
 * Where words on this card start an agent. It begins with what the server suggests, and the person can change each part.
 * Null for a card that has its thread, or that takes no words for an agent.
 */
export function useAgentStart(card: InboxCard, snapshot: DashboardSnapshot, { typed, files }: { typed: boolean; files: boolean }): AgentStartChoice | null {
  const free = card.status === 'open' && takesRequest(card);
  const [picked, setPicked] = useState(() => readPicked(card.id));
  const pick = (next: Picked) => {
    keepPicked(card.id, { ...next, held: held.current });
    setPicked(next);
  };

  const listed = useRef<StartPlace[]>([]);
  const { projects, t3, contextVisibility } = snapshot;
  const places = useMemo(
    () => (free ? overConnection(listed.current = startPlaces({ projects, t3, contextVisibility }, listed.current)) : []),
    [free, projects, t3, contextVisibility]
  );
  // The place on the screen stays with the words typed for it, whatever the server suggests meanwhile, also when the
  // person looks at another card in between. The plan can change, as one without room starts nothing.
  const held = useRef(picked.held);
  if (!typed || !held.current?.machineId) held.current = { machineId: card.start?.environmentId ?? '', projectId: card.start?.projectId ?? '' };
  const { machineId, projectId } = held.current;
  useEffect(() => {
    const now = readPicked(card.id);
    if (free && (typed || now.held)) keepPicked(card.id, { ...now, held: typed ? { machineId, projectId } : undefined });
  }, [card.id, free, typed, machineId, projectId]);
  const target = picked.target ?? held.current;
  const place = places.find(({ id }) => id === target.machineId) ?? null;
  const project = place?.projects.find(({ id }) => id === target.projectId) ?? null;

  const { plans: read, read: readPlans } = useMachinePlans(free, place?.id);
  const plans = read ?? [];
  const usual = place ? snapshot.cardPlans?.[place.id] : undefined;
  const own = read ? stillListed(picked.plan ?? null, read) : picked.plan ?? null;
  const byT3 = !own && (picked.plan === null || !usual);
  const choice = own ? choiceOf(own) : byT3 ? undefined : usual;
  const plan = own ?? (byT3 ? t3Plan(project, plans) : selectionOf(usual!, plans));
  const start: AgentStart | null = place && project ? { environmentId: place.id, projectId: project.id, ...(choice && { plan: choice }) } : null;
  const startIsNews = useNews(start && JSON.stringify(start), picked);
  // T3's own pick is on the screen too, and does not go along.
  const planIsNews = useNews(byT3 && plan ? JSON.stringify([start, plan]) : null, picked);
  if (!free) return null;

  const isHere = t3?.machines.find(({ id }) => id === place?.id)?.thisDevice ?? false;
  const open = places.filter(({ closed }) => !closed);
  const problem: SendProblem | null = open.length === 0
    ? { title: 'No computer can start an agent now', description: places.length === 1 ? places[0].closed!.line : 'Connect one in Settings, Connections. What you typed is kept.' }
    : place?.closed ? { title: 'No agent can start there now', description: place.closed.line }
    : !project ? { title: 'Pick a project first', description: 'The agent starts in it. What you typed is kept.' }
    : files && !isHere ? { title: 'Files stay on this computer', description: `Remove them, or let the agent start on this computer and not on ${place!.name}.` }
    : null;

  const isRead = snapshot.readsCardWords === true;
  return {
    places, place, project, start, plan, plans, byT3, readPlans, isRead,
    // Whether the words need an agent is known once they are read. Files always do.
    problem: isRead && !files ? null : problem,
    isNews: () => startIsNews() || planIsNews(),
    elsewhere: place && !isHere ? place.name : null,
    reading: Boolean(place) && !read,
    pickMachine: (id) => {
      const next = places.find((one) => one.id === id);
      // Another machine has other plans.
      if (next) pick({ target: { machineId: id, projectId: projectOn(next, project?.title) } });
    },
    pickProject: (projectId) => {
      if (place) pick({ ...picked, target: { machineId: place.id, projectId } });
    },
    pickPlan: (plan) => pick({ ...picked, plan }),
  };
}
