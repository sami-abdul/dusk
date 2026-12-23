import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AboutLayer } from '@/components/comms/AboutLayer';
import { AboutPanel } from '@/components/comms/AboutPanel';
import { CommsTitleBar, TAB_PREFIX } from '@/components/comms/CommsTitleBar';
import { ConversationColumn } from '@/components/comms/ConversationColumn';
import type { ArchiveAction } from '@/components/comms/ConversationHeader';
import type { MessageTarget } from '@/components/comms/ConversationHistory';
import { PeopleColumn } from '@/components/comms/PeopleColumn';
import { MissingConversation, Nobody, NoRows } from '@/components/comms/states';
import { useThenNext } from '@/components/comms/ThenNext';
import { hasTwoColumns, useCommsLayout } from '@/components/comms/useCommsLayout';
import { useCommsKeys } from '@/components/comms/useCommsKeys';
import { useOpenConversation } from '@/components/comms/useOpenConversation';
import { usePeopleSort } from '@/components/comms/usePeopleSort';
import { useSentReplies } from '@/components/comms/useSentReplies';
import { useShownAbout } from '@/components/comms/useShownAbout';
import { useStoredItems } from '@/components/comms/useStoredItems';
import { toast } from '@/components/liquid-glass/glass-toast';
import { useBackLayer } from '@/hooks/useBackLayer';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { api } from '@/lib/api';
import { isPendingDraft, isWaitingOnOperator } from '@/lib/comms';
import { commsApi } from '@/lib/comms-api';
import {
  buildCommsChat,
  countChannels,
  countTabs,
  itemsToArchive,
  listPeople,
  missingConversation,
  nextToAnswer,
  PEOPLE_TABS,
  readDirectory,
  threadItemIds,
  threadWith,
  type ChannelFilter,
  type CommsPerson,
  type CommsThread,
  type PeopleTab,
  type PersonHit,
  type SentReply,
} from '@/lib/comms-people';
import { pruneReplyLocks } from '@/lib/comms-reply-lock';
import { clearUncertainCommsRevision, pruneStaleUncertainCommsRevisions } from '@/lib/comms-revision';
import { forgetTyped } from '@/lib/comms-typed';
import { shortName } from '@/lib/comms-words';
import { sha256Hex } from '@/lib/draft-store';
import { notifyEditableContainerUnmounting } from '@/lib/shortcut-guard';
import { spring } from '@/lib/springs';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface CommsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  /** The conversation the app remembers as open: a `CommsItem.id`. */
  selectedId?: string | null;
  initialTab?: PeopleTab;
  jumpRequest?: { commsId: string; nonce: number } | null;
  onJumpHandled?: () => void;
  onSelectId?: (id: string | null) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
  onBusyChange?: (busy: boolean) => void;
  /** The app's clock. It moves twice a minute. */
  nowMs?: number;
  /** The server does not answer. */
  offline?: boolean;
  syncing?: boolean;
  onSync?: () => void;
  onWorkspaceFilter?: (workspace: string) => void;
  onOpenConnectors?: () => void;
  /** Leaves for Needs you. */
  onLeave?: () => void;
  /** On a phone the conversation covers the app's own bars. */
  onCover?: (covered: boolean) => void;
}

/** Messages of a flow that are read at once when it opens. */
const READ_AT_ONCE = 60;
/** The slider shows that it worked before the next person takes its place. */
const MOVE_ON_MS = 450;

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const nothing = () => {};

/**
 * Comms: the people on the left, the conversation with one of them in the middle, and what is known
 * about them on the right. This container owns who is listed and who is open. The columns own the rest.
 */
export function CommsView({
  snapshot, workspaceFilter, selectedId = null, initialTab = 'waiting_on_you', jumpRequest = null, onJumpHandled,
  onSelectId = nothing, onSnapshot, onBusyChange, nowMs: appClock, offline = false, syncing = false, onSync,
  onWorkspaceFilter, onOpenConnectors, onLeave, onCover,
}: CommsViewProps) {
  const layout = useCommsLayout();
  const twoColumns = hasTwoColumns(layout);
  const phone = layout === 'phone';
  const nowMs = appClock ?? Date.now();
  const stamp = snapshot.syncedAt;

  // ---- Who is listed ----
  const directory = useMemo(() => readDirectory(snapshot, workspaceFilter), [snapshot, workspaceFilter]);
  const [missing, setMissing] = useState(() => (jumpRequest ? missingConversation(directory, jumpRequest.commsId) : null));
  const [tab, setTab] = useState<PeopleTab>(jumpRequest && !missing ? 'all' : initialTab);
  const [channel, setChannel] = useState<ChannelFilter>('all');
  const [sort, setSort] = usePeopleSort();
  const [query, setQuery] = useState('');
  const shownQuery = useDeferredValue(query);
  const stored = useStoredItems(directory.items);
  const searchable = useMemo(() => ({ ...directory, items: stored.items }), [directory, stored.items]);
  const counts = useMemo(() => countTabs(directory), [directory]);
  const channels = useMemo(() => countChannels(directory, tab), [directory, tab]);
  const hits = useMemo(() => listPeople(searchable, { tab, channel, query: shownQuery, sort }), [searchable, tab, channel, shownQuery, sort]);

  // ---- Who is open ----
  const open = useOpenConversation({ directory, items: stored.items, hits, tab, selectedId, onSelectId, openFirst: twoColumns });
  const { view, openHit, openItem, openPerson, openThread, settleIn } = open;
  /** One column at a time: whether the conversation is in front of the list. */
  const [detailOpen, setDetailOpen] = useState(Boolean(jumpRequest));
  const detailShown = !twoColumns && detailOpen && (view !== null || missing !== null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [target, setTarget] = useState<MessageTarget | null>(null);
  const [wanted, setWanted] = useState<{ itemId: string; nonce: number } | null>(
    () => (jumpRequest && !missing ? { itemId: jumpRequest.commsId, nonce: jumpRequest.nonce } : null)
  );
  const nonce = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  // Slack files one conversation per message, and older ones are not in the snapshot
  const { read } = stored;
  const thread = view?.thread ?? null;
  const shownConversations = useMemo(
    () => (thread ? [...thread.entries.slice(-READ_AT_ONCE), ...thread.drafts, ...(thread.sent ? [thread.sent] : [])].map(({ conversation }) => conversation) : []),
    [thread]
  );
  useEffect(() => read(shownConversations), [read, shownConversations]);

  // A card, a link or the search over everything asked for a conversation. It works once per request
  // and never opens another one in its place.
  const handledJump = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpRequest || handledJump.current === jumpRequest.nonce) return;
    handledJump.current = jumpRequest.nonce;
    const { commsId } = jumpRequest;
    const lost = missingConversation(directory, commsId);
    setMissing(lost);
    setDetailOpen(true);
    setAboutOpen(false);
    setTarget(null);
    if (lost) {
      toast.warning('Conversation unavailable', { description: 'It was archived or is no longer stored.' });
      if (!lost.person) {
        commsApi.item(commsId).then(
          ({ person }) => person && setMissing((now) => (now?.itemId === commsId ? { itemId: commsId, person } : now)),
          () => undefined
        );
      }
    } else {
      setTab('all');
      setChannel('all');
      setQuery('');
      openItem(commsId);
      setWanted({ itemId: commsId, nonce: jumpRequest.nonce });
    }
    onJumpHandled?.();
  }, [jumpRequest, directory, openItem, onJumpHandled]);

  // The app's workspace switch changes the list from outside
  const lastWorkspace = useRef(workspaceFilter);
  useEffect(() => {
    if (lastWorkspace.current === workspaceFilter) return;
    lastWorkspace.current = workspaceFilter;
    if (!jumpRequest) settleIn(hits, tab);
  }, [workspaceFilter, jumpRequest, hits, tab, settleIn]);

  const showPerson = useCallback(
    (hit: PersonHit) => {
      setMissing(null);
      setWanted(null);
      setTarget(hit.found?.messageId ? { messageId: hit.found.messageId, nonce: (nonce.current += 1) } : null);
      openHit(hit);
      setDetailOpen(true);
    },
    [openHit]
  );
  const showList = (next: { tab?: PeopleTab; channel?: ChannelFilter }) => {
    const [nextTab, nextChannel] = [next.tab ?? tab, next.channel ?? channel];
    setMissing(null);
    setTab(nextTab);
    setChannel(nextChannel);
    settleIn(listPeople(searchable, { tab: nextTab, channel: nextChannel, query, sort }), nextTab);
  };
  const showThread = useCallback(
    (next: CommsThread) => {
      setTarget(null);
      setWanted(null);
      openThread(next);
    },
    [openThread]
  );
  /** A press in the panel: the message a point came from, a draft or a call. */
  const showPoint = useCallback(
    (itemId: string, messageId: string | null) => {
      setAboutOpen(false);
      if (!openItem(itemId)) {
        toast.warning('That message is not here any more', { description: 'It was archived or is no longer stored.' });
        return;
      }
      setDetailOpen(true);
      const item = stored.items.get(itemId);
      const aim = messageId ?? (item && !isPendingDraft(item) ? buildCommsChat(item)[0]?.id : undefined);
      const at = (nonce.current += 1);
      setWanted({ itemId, nonce: at });
      setTarget(aim ? { messageId: aim, nonce: at } : null);
      if (!aim && window.matchMedia?.('(pointer: fine)').matches) {
        requestAnimationFrame(() => detailRef.current?.querySelector<HTMLElement>('[data-composer-field]')?.focus());
      }
    },
    [openItem, stored.items]
  );
  const targetDone = useCallback((found: boolean) => {
    setTarget(null);
    if (!found) toast.warning('That message is not here any more', { description: 'It is older than what is stored of this conversation.' });
  }, []);

  /** Whether the keys walk while a row has the focus, so the focus goes along. */
  const rowHadFocus = useRef(false);
  const step = useCallback(
    (by: 1 | -1) => {
      rowHadFocus.current = Boolean(listRef.current?.contains(document.activeElement));
      setMissing(null);
      setTarget(null);
      setWanted(null);
      open.step(by);
    },
    [open]
  );
  const openPersonId = missing ? null : view?.person.id ?? null;
  useEffect(() => {
    const rows = openPersonId && listRef.current?.querySelectorAll ? [...listRef.current.querySelectorAll<HTMLElement>('[data-comms-row]')] : [];
    const row = rows.find((el) => el.dataset.personId === openPersonId);
    row?.scrollIntoView({ block: 'nearest' });
    if (rowHadFocus.current) row?.focus({ preventScroll: true });
    rowHadFocus.current = false;
  }, [openPersonId]);
  useCommsKeys({ step: twoColumns || detailShown ? step : null, listRef, detailRef });

  // ---- After an answer ----
  const next = useMemo(() => nextToAnswer(hits, view?.person.id ?? null, open.lastPlace), [hits, view, open.lastPlace]);
  const [thenNext, setThenNext] = useThenNext();
  const openId = useRef<string | null>(null);
  openId.current = view?.person.id ?? null;
  const moveOn = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(moveOn.current), []);
  const showNext = useCallback((person: CommsPerson) => {
    setMissing(null);
    setTarget(null);
    setWanted(null);
    openPerson(person);
  }, [openPerson]);
  /**
   * Opens who comes next, when the operator wants that. It runs only after the server confirmed, and
   * names the person the choice named at that moment. Someone who moved on already stays where they are.
   */
  const goOn = useCallback(() => {
    const from = view?.person.id;
    if (!thenNext || !next || !from) return;
    clearTimeout(moveOn.current);
    moveOn.current = setTimeout(() => openId.current === from && showNext(next), MOVE_ON_MS);
  }, [thenNext, next, view, showNext]);

  const { repliesIn, add: addReply } = useSentReplies();
  const sentReply = useCallback(
    (reply: SentReply) => {
      const answered = view && (threadWith(view.threads, reply.itemId) ?? view.thread);
      if (answered) addReply(answered.key, reply);
      goOn();
    },
    [view, addReply, goOn]
  );

  // ---- Archive ----
  const [archiving, setArchiving] = useState(false);
  const putAway = async (items: readonly CommsItem[], name: string) => {
    if (archiving) return;
    setArchiving(true);
    try {
      for (const item of items) {
        const res = await api.confirmComms(item.id, 'archive', undefined, {
          expectedBodyHash: sha256Hex(item.fullText),
          expectedEventId: item.sourceMessageId ?? null,
          expectedLastInboundAt: item.lastInboundAt ?? item.lastActivityAt ?? item.createdAt ?? null,
        });
        clearUncertainCommsRevision(item.workspace, item.id);
        if (isPendingDraft(item)) forgetTyped(item);
        onSnapshot(res.snapshot);
      }
      if (items.every(isPendingDraft)) toast('Draft put away', { description: `Nothing was sent to ${name}.` });
      else toast('Archived', { description: `${name} comes back with the next message.` });
      goOn();
    } catch (err) {
      toast.error('Not archived', { description: (err as Error).message });
    } finally {
      setArchiving(false);
    }
  };
  let archive: ArchiveAction | null = null;
  if (view && view.status === 'open') {
    const { messages, drafts } = itemsToArchive(view.thread);
    const name = shortName(view.person);
    if (messages.length + drafts.length > 0) {
      archive = {
        busy: archiving,
        onAll: () => void putAway([...messages, ...drafts], name),
        onDrafts: messages.length > 0 && drafts.length > 0 ? () => void putAway(drafts, name) : null,
      };
    }
  }

  // ---- What the browser keeps ----
  useEffect(() => {
    pruneStaleUncertainCommsRevisions(snapshot.comms);
    const waits = new Map(snapshot.comms.map((item) => [item.id, isWaitingOnOperator(item)]));
    pruneReplyLocks((itemId) => waits.get(itemId) ?? true);
  }, [snapshot.comms]);
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => onBusyChange?.(unsaved), [unsaved, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  // A field that goes away under the operator's fingers must not turn the next letters into shortcuts
  const openKey = view && !missing ? `${view.person.id}:${view.thread.key}` : null;
  useIsoLayoutEffect(() => {
    const node = detailRef.current;
    return () => notifyEditableContainerUnmounting(node);
  }, [openKey]);

  // ---- Layers ----
  /** The browser slid the page itself during the back gesture. */
  const [slid, setSlid] = useState(false);
  const closeDetail = useCallback((instant = false) => {
    setSlid(instant);
    setAboutOpen(false);
    setMissing(null);
    setDetailOpen(false);
  }, []);
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  const aboutLayerOpen = aboutOpen && layout !== 'wide' && view !== null && missing === null && (twoColumns || detailShown);
  useBackLayer(0, !twoColumns && Boolean(onLeave), () => onLeave?.());
  useBackLayer(1, detailShown, closeDetail);
  useBackLayer(2, aboutLayerOpen, closeAbout);
  const covered = phone && detailShown;
  useEffect(() => onCover?.(covered), [covered, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  const area = useVisualViewport(covered);
  useEffect(() => {
    if (detailShown) {
      setSlid(false);
      detailRef.current?.focus({ preventScroll: true });
    }
  }, [detailShown]);

  // ---- The panel ----
  const about = useShownAbout(missing ? null : view, stamp);
  const facts = layout === 'wide' ? null : about.about?.facts.slice(0, 2).map(({ value }) => value).join(' · ') || null;
  const labelOf = (id: string) => snapshot.workspaces.find((workspace) => workspace.id === id)?.label ?? null;
  const manyWorkspaces = snapshot.workspaces.length > 1;

  const narrowed = query.trim() !== '' || channel !== 'all';
  const nobody = hits.length === 0 && !narrowed && missing === null && (twoColumns ? view === null : !detailShown);
  const tabIndex = PEOPLE_TABS.indexOf(tab);
  const panelId = `${TAB_PREFIX}-panel-${tabIndex}`;
  const tabId = `${TAB_PREFIX}-tab-${tabIndex}`;
  const panel = view && !missing && about.about && (
    <motion.div key={view.person.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate}>
      <AboutPanel person={view.person} about={about.about} state={about.state} nowMs={nowMs} onRetry={about.retry} onOpen={showPoint} bare={layout !== 'wide'} />
    </motion.div>
  );

  return (
    <div data-comms-view data-comms-tab={tab} data-comms-layout={layout} className="flex h-full min-h-0 flex-col">
      {!(layout === 'single' && detailShown) && (
        <CommsTitleBar
          tab={tab}
          counts={counts}
          onTab={(key) => showList({ tab: key })}
          readAt={snapshot.syncedAt}
          nowMs={nowMs}
          offline={offline}
          syncing={syncing}
          onSync={onSync}
          stacked={phone}
        />
      )}
      {nobody ? (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId} className="flex min-h-0 flex-1 flex-col">
          <Nobody
            tab={tab}
            counts={counts}
            anyone={directory.everyone.length > 0}
            workspaceLabel={workspaceFilter !== 'all' && manyWorkspaces ? labelOf(workspaceFilter) : null}
            inNeedsYou={directory.inNeedsYou.size}
            syncing={syncing}
            onSync={onSync}
            onTab={(key) => showList({ tab: key })}
            onEveryWorkspace={onWorkspaceFilter && (() => onWorkspaceFilter('all'))}
            onOpenConnectors={onOpenConnectors}
            onOpenNeedsYou={onLeave}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside
            aria-label="People"
            inert={covered || undefined}
            className={cn(
              'min-h-0 flex-col',
              twoColumns ? 'flex w-[clamp(276px,25%,340px)] shrink-0 border-r border-[var(--hairline)]' : 'w-full flex-1',
              !twoColumns && (layout === 'single' && detailShown ? 'hidden' : 'flex')
            )}
          >
            <PeopleColumn
              hits={hits}
              openPersonId={openPersonId}
              nowMs={nowMs}
              query={query}
              onQuery={setQuery}
              sort={sort}
              onSort={setSort}
              channel={channel}
              channels={channels}
              onChannel={(key) => showList({ channel: key })}
              workspace={workspaceFilter}
              workspaces={snapshot.workspaces}
              onWorkspace={onWorkspaceFilter}
              inNeedsYou={directory.inNeedsYou}
              onOpen={showPerson}
              panelId={panelId}
              tabId={tabId}
              listRef={listRef}
              empty={
                <NoRows
                  query={query}
                  filter={channel === 'all' ? null : channel}
                  tab={tab}
                  onClearQuery={() => setQuery('')}
                  onClearFilter={() => showList({ channel: 'all' })}
                  onTab={(key) => showList({ tab: key })}
                />
              }
            />
          </aside>
          <AnimatePresence initial={false}>
            {(twoColumns || detailShown) && (
              <motion.section
                key="conversation"
                ref={detailRef}
                aria-label="Conversation"
                tabIndex={-1}
                data-comms-detail
                data-comms-id={missing ? undefined : open.itemId ?? undefined}
                onPointerDownCapture={open.pin}
                onTouchStartCapture={open.pin}
                onFocusCapture={open.pin}
                initial={phone ? { x: '100%' } : false}
                animate={{ x: 0 }}
                exit={phone && !slid ? { x: '100%', transition: spring.moderate.exit } : { x: 0, transition: { duration: 0 } }}
                transition={spring.moderate}
                style={phone && area ? { top: area.top, height: area.height } : undefined}
                className={cn(
                  'flex min-h-0 min-w-0 flex-col overflow-hidden outline-none',
                  phone ? 'fixed inset-x-0 top-0 z-40 h-dvh bg-[var(--surface)]' : 'relative flex-1'
                )}
              >
                {missing ? (
                  <MissingConversation
                    personName={missing.person ? shortName(missing.person) : null}
                    onOpenPerson={missing.person ? () => showPerson({ person: missing.person!, found: null }) : null}
                    onEveryone={() => {
                      showList({ tab: 'all', channel: 'all' });
                      closeDetail();
                    }}
                  />
                ) : view ? (
                  <ConversationColumn
                    view={view}
                    layout={layout}
                    workspaceLabel={workspaceFilter === 'all' && manyWorkspaces ? labelOf(view.person.workspace) : null}
                    facts={facts}
                    place={open.place}
                    total={hits.length}
                    canStep={open.canStep}
                    onStep={step}
                    onBack={twoColumns ? null : closeDetail}
                    onAbout={layout === 'wide' ? null : () => setAboutOpen(true)}
                    aboutOpen={aboutLayerOpen}
                    onOpenThread={showThread}
                    archive={archive}
                    nowMs={nowMs}
                    offline={offline}
                    stamp={stamp}
                    read={stored.stateOf(shownConversations.map(({ itemId }) => itemId))}
                    onReadAgain={stored.retry}
                    replies={repliesIn(view.thread.key)}
                    target={target}
                    onTargetDone={targetDone}
                    wanted={wanted}
                    next={next}
                    thenNext={thenNext}
                    onThenNext={setThenNext}
                    onOpenPerson={showNext}
                    onSnapshot={onSnapshot}
                    onConfirmed={goOn}
                    onSentReply={sentReply}
                    onUnsaved={setUnsaved}
                  />
                ) : (
                  <p data-comms-detail-empty className="m-auto px-6 text-center text-[13px] leading-[19px] text-[var(--ink-tertiary)]">
                    No conversation is open.
                  </p>
                )}
              </motion.section>
            )}
          </AnimatePresence>
          {layout === 'wide' && (
            <aside
              key={openPersonId}
              aria-label={view && !missing ? `About ${view.person.name}` : 'About'}
              data-about-column
              className="w-[clamp(272px,26%,340px)] shrink-0 overflow-y-auto overscroll-contain border-l border-[var(--hairline)] px-3 pt-4 pb-6"
            >
              {panel}
            </aside>
          )}
        </div>
      )}
      {PEOPLE_TABS.map((key, index) =>
        key === tab ? null : (
          <div key={key} id={`${TAB_PREFIX}-panel-${index}`} role="tabpanel" aria-labelledby={`${TAB_PREFIX}-tab-${index}`} hidden />
        )
      )}
      {layout !== 'wide' && view && (
        <AboutLayer open={aboutLayerOpen} sheet={phone} title={`About ${shortName(view.person)}`} onClose={closeAbout}>
          {panel}
        </AboutLayer>
      )}
    </div>
  );
}
