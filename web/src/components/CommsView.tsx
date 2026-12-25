import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { groupOf } from '@dusk/shared/groups';
import { AnimatePresence, motion } from 'motion/react';
import { AboutLayer } from '@/components/comms/AboutLayer';
import { AboutPanel } from '@/components/comms/AboutPanel';
import { CommsTitleBar, TAB_PREFIX } from '@/components/comms/CommsTitleBar';
import { ConversationColumn } from '@/components/comms/ConversationColumn';
import { PeopleColumn } from '@/components/comms/PeopleColumn';
import { useSayWhose } from '@/components/comms/SenderName';
import { LostConversationPane, Nobody, NoRows, useAccounts } from '@/components/comms/states';
import { useArchive, useDismiss } from '@/components/comms/useArchive';
import { useAskedConversation, type Asked, type CommsJump } from '@/components/comms/useAskedConversation';
import { hasTwoColumns, useCommsLayout } from '@/components/comms/useCommsLayout';
import { useCommsKeys } from '@/components/comms/useCommsKeys';
import { useNextUp } from '@/components/comms/useNextUp';
import { useOpenConversation } from '@/components/comms/useOpenConversation';
import { usePeopleSort } from '@/components/comms/usePeopleSort';
import { useSentReplies } from '@/components/comms/useSentReplies';
import { useShownAbout } from '@/components/comms/useShownAbout';
import { useStoredItems } from '@/components/comms/useStoredItems';
import { useWholePeople } from '@/components/comms/useWholePeople';
import { toast } from '@/components/liquid-glass/glass-toast';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { useAgainWhenBack } from '@/lib/away';
import { isPendingDraft } from '@/lib/comms';
import { settleReplies } from '@/lib/comms-begun-replies';
import { endDraft, heldDrafts, readHolds, subscribeHolds } from '@/lib/comms-held-drafts';
import {
  countChannels,
  countTabs,
  firstShown,
  isClosedDraft,
  listPeople,
  lostConversation,
  onlyWriter,
  PEOPLE_TABS,
  placesOf,
  readDirectory,
  threadWith,
  withHeldDrafts,
  type ChannelFilter,
  type CommsPerson,
  type CommsThread,
  type KeptReply,
  type PeopleTab,
  type PersonHit,
} from '@/lib/comms-people';
import { pruneStaleUncertainCommsRevisions } from '@/lib/comms-revision';
import { aboutLine, shortName } from '@/lib/comms-words';
import { groupNamer, shownGroups } from '@/lib/groups';
import type { CommsPlace } from '@/lib/location-links';
import { notifyEditableContainerUnmounting } from '@/lib/shortcut-guard';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface CommsViewProps {
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  /** The conversation the app remembers as open: a `CommsItem.id`. */
  selectedId?: string | null;
  initialTab?: PeopleTab;
  jumpRequest?: CommsJump | null;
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
  onWorkspaceFilter?: (group: string) => void;
  onOpenConnectors?: () => void;
  /** Leaves for Needs you. */
  onLeave?: () => void;
  /** On a phone the conversation covers the app's own bars. */
  onCover?: (covered: boolean) => void;
  /** Hears what is on the screen, so that a page that is loaded anew comes back to it. */
  onShown?: (place: CommsPlace) => void;
}

/** How many conversations of one flow are read when it opens, and with each step back. */
const READ_AT_ONCE = 60;
const NOT_HERE = 'That message is not here any more';
/** On a phone the conversation slides over the list, unless the browser's own gesture already moved it. */
const SLIDE = {
  here: { x: 0 },
  away: (instant: boolean) => ({ x: '100%', transition: instant ? { duration: 0 } : spring.moderate.exit }),
};

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const nothing = () => {};

/** Where the panel leads: a message, or the first one of a conversation. */
interface Aim {
  itemId: string;
  messageId: string | null;
  nonce: number;
}

/**
 * Comms: the people on the left, the conversation with one of them in the middle, and what is known
 * about them on the right. This container owns who is listed and who is open. The columns own the rest.
 */
export function CommsView({
  snapshot,
  workspaceFilter,
  selectedId = null,
  initialTab = 'waiting_on_you',
  jumpRequest = null,
  onJumpHandled,
  onSelectId = nothing,
  onSnapshot,
  onBusyChange,
  nowMs: appClock,
  offline = false,
  syncing = false,
  onSync,
  onWorkspaceFilter,
  onOpenConnectors,
  onLeave,
  onCover,
  onShown,
}: CommsViewProps) {
  const layout = useCommsLayout();
  const twoColumns = hasTwoColumns(layout);
  const phone = layout === 'phone';
  const nowMs = appClock ?? Date.now();
  const stamp = snapshot.syncedAt;

  // ---- Who is listed ----
  const listed = useMemo(() => readDirectory(snapshot, workspaceFilter), [snapshot, workspaceFilter]);
  const whole = useWholePeople(listed.everyone);
  const stored = useStoredItems(listed.items);
  const known = useMemo(
    () => ({ ...listed, everyone: whole.everyone, items: stored.items }),
    [listed, whole.everyone, stored.items]
  );
  const holds = useSyncExternalStore(subscribeHolds, readHolds, readHolds);
  const hidden = snapshot.contextVisibility?.hiddenContextIds;
  const directory = useMemo(
    () => withHeldDrafts(known, heldDrafts(holds).filter(({ item }) => !hidden?.includes(groupOf(item) ?? ''))),
    [known, holds, hidden]
  );
  // Confirmed on another device, so nobody has to say it here
  useEffect(() => {
    for (const [itemId, { unheard }] of holds) if (!unheard && known.items.get(itemId)?.state === 'approved') endDraft(itemId);
  }, [known, holds]);
  const [tab, setTab] = useState<PeopleTab>(() =>
    jumpRequest && !lostConversation(directory, jumpRequest.commsId) ? jumpRequest.tab ?? 'all' : initialTab
  );
  const [channel, setChannel] = useState<ChannelFilter>('all');
  const [sort, setSort] = usePeopleSort();
  const [query, setQuery] = useState('');
  const shownQuery = useDeferredValue(query);
  const counts = useMemo(() => countTabs(directory), [directory]);
  const channels = useMemo(() => countChannels(directory, tab), [directory, tab]);
  const hits = useMemo(
    () => listPeople(directory, { tab, channel, query: shownQuery, sort }),
    [directory, tab, channel, shownQuery, sort]
  );

  // ---- Who is open ----
  const open = useOpenConversation({ directory, items: directory.items, hits, tab, channel, selectedId, onSelectId, openFirst: twoColumns });
  const { view, openHit, openItem, openPerson, openThread, settleIn } = open;
  /** One column at a time: whether the conversation is in front of the list. */
  const [detailOpen, setDetailOpen] = useState(Boolean(jumpRequest));
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aim, setAim] = useState<Aim | null>(null);
  const [wanted, setWanted] = useState<{ itemId: string; nonce: number } | null>(() =>
    jumpRequest ? { itemId: jumpRequest.commsId, nonce: 0 } : null
  );
  const nonce = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);

  /** A card, a link or a point about the person named a conversation, and it is here. */
  const onFound = useCallback(
    ({ itemId, messageId, from, tab: list = 'all' }: Asked) => {
      const at = (nonce.current += 1);
      if (from === 'link') {
        setTab(list);
        setChannel('all');
        setQuery('');
      }
      openItem(itemId);
      setWanted({ itemId, nonce: at });
      setAim(from === 'panel' ? { itemId, messageId, nonce: at } : null);
      setAboutOpen(false);
      setDetailOpen(true);
    },
    [openItem]
  );
  const onPointLost = useCallback(() => {
    toast.warning(NOT_HERE, { description: 'It was archived or is no longer stored.' });
  }, []);
  const asked = useAskedConversation({ jumpRequest, onJumpHandled, directory, ask: whole.ask, onFound, onPointLost });
  const { lost, clear: clearLost, askFor } = asked;
  useAgainWhenBack(lost?.why === 'unread', asked.tryAgain);
  useEffect(() => {
    if (lost) setDetailOpen(true);
  }, [lost]);
  const detailShown = !twoColumns && detailOpen && (view !== null || lost !== null);

  // The app's filter by group changes the list from outside
  const lastWorkspace = useRef(workspaceFilter);
  useEffect(() => {
    if (lastWorkspace.current === workspaceFilter) return;
    lastWorkspace.current = workspaceFilter;
    if (!jumpRequest) settleIn(hits, tab, channel);
  }, [workspaceFilter, jumpRequest, hits, tab, channel, settleIn]);

  /** Another conversation is about to show: nothing that was asked for before counts any more. */
  const forgetAsked = useCallback(() => {
    clearLost();
    setWanted(null);
    setAim(null);
  }, [clearLost]);
  const showPerson = useCallback(
    (hit: PersonHit) => {
      forgetAsked();
      if (hit.found?.messageId) setAim({ itemId: hit.found.itemId, messageId: hit.found.messageId, nonce: (nonce.current += 1) });
      openHit(hit);
      setDetailOpen(true);
    },
    [forgetAsked, openHit]
  );
  const showNext = useCallback(
    (person: CommsPerson) => {
      forgetAsked();
      openPerson(person);
    },
    [forgetAsked, openPerson]
  );
  const showThread = useCallback(
    (thread: CommsThread) => {
      forgetAsked();
      openThread(thread);
    },
    [forgetAsked, openThread]
  );
  const showList = (next: { tab?: PeopleTab; channel?: ChannelFilter }) => {
    const [nextTab, nextChannel] = [next.tab ?? tab, next.channel ?? channel];
    clearLost();
    setTab(nextTab);
    setChannel(nextChannel);
    settleIn(listPeople(directory, { tab: nextTab, channel: nextChannel, query, sort }), nextTab, nextChannel);
  };

  // ---- What of the open conversation is read ----
  const thread = view?.thread ?? null;
  const [back, setBack] = useState<{ key: string; count: number } | null>(null);
  const reach = thread && back?.key === thread.key ? back.count : READ_AT_ONCE;
  const shown = useMemo(() => {
    if (!thread) return [];
    const entries = thread.entries.filter(
      ({ conversation }, i) => i >= thread.entries.length - reach || conversation.itemId === aim?.itemId
    );
    // A closed draft stands as it last looked. What the server has of it now is not asked
    const drafts = thread.drafts.filter(({ conversation }) => !isClosedDraft(conversation));
    return [...entries, ...drafts, ...(thread.sent ? [thread.sent] : [])].map(({ conversation }) => conversation);
  }, [thread, reach, aim]);
  const { read } = stored;
  useEffect(() => read(shown), [read, shown]);
  const { readAll } = whole;
  useEffect(() => {
    if (view) readAll(view.person);
  }, [view, readAll]);
  const states = view ? [whole.stateOf(view.person), stored.stateOf(shown.map(({ itemId }) => itemId))] : [];
  const readState = states.includes('failed') ? 'failed' : states.includes('loading') ? 'loading' : 'ready';

  /** The message to show: the one that was named, or the one the conversation stands for once it is read. */
  const target = useMemo(() => {
    if (!aim) return null;
    if (aim.messageId) return { messageId: aim.messageId, nonce: aim.nonce };
    const item = directory.items.get(aim.itemId);
    const messageId = item && !isPendingDraft(item) ? firstShown(item) : null;
    return messageId ? { messageId, nonce: aim.nonce } : null;
  }, [aim, directory.items]);
  const targetDone = useCallback((found: boolean) => {
    setAim(null);
    if (!found) toast.warning(NOT_HERE, { description: 'It is older than what is stored of this conversation.' });
  }, []);
  // A draft in the panel leads to its field
  const aimsAtDraft =
    aim !== null && aim.messageId === null && Boolean(thread?.drafts.some(({ conversation }) => conversation.itemId === aim.itemId));
  useEffect(() => {
    if (!aimsAtDraft) return;
    setAim(null);
    if (window.matchMedia?.('(pointer: fine)').matches) {
      detailRef.current?.querySelector<HTMLElement>('[data-composer-field]')?.focus();
    }
  }, [aimsAtDraft]);

  // ---- Walking ----
  /** Whether the keys walk while a row has the focus, so the focus goes along. */
  const rowHadFocus = useRef(false);
  const { step: stepTo } = open;
  const step = useCallback(
    (by: 1 | -1) => {
      rowHadFocus.current = Boolean(listRef.current?.contains(document.activeElement));
      forgetAsked();
      stepTo(by);
    },
    [forgetAsked, stepTo]
  );
  const openPersonId = lost ? null : view?.person.id ?? null;
  useEffect(() => {
    const rows = openPersonId && listRef.current?.querySelectorAll ? [...listRef.current.querySelectorAll<HTMLElement>('[data-comms-row]')] : [];
    const row = rows.find((el) => el.dataset.personId === openPersonId);
    row?.scrollIntoView({ block: 'nearest' });
    if (rowHadFocus.current) row?.focus({ preventScroll: true });
    rowHadFocus.current = false;
  }, [openPersonId]);
  // ---- After an answer ----
  const { next, thenNext, setThenNext, goOn } = useNextUp({
    hits,
    openPersonId,
    lastPlace: open.lastPlace,
    inNeedsYou: directory.inNeedsYou,
    onOpen: showNext,
  });
  const { repliesIn, add: addReply } = useSentReplies();
  const sentReply = useCallback(
    (reply: KeptReply) => {
      const answered = view && (threadWith(view.threads, reply.itemId) ?? view.thread);
      if (answered) addReply(answered.key, reply);
      goOn();
    },
    [view, addReply, goOn]
  );
  const activeView = lost ? null : view;
  const archive = useArchive({ view: activeView, onSnapshot, onArchived: goOn });
  const dismiss = useDismiss({ view: activeView, directory, tab, group: workspaceFilter, channel, onSnapshot, onDismissed: goOn });
  const dismissByKey = useCallback(() => {
    const focused = document.activeElement?.closest<HTMLElement>('[data-comms-row], [data-comms-dismiss="row"]');
    const id = focused?.dataset.personId;
    if (id && (id !== openPersonId || !(twoColumns || detailShown))) {
      const person = hits.find((hit) => hit.person.id === id)?.person;
      if (!person || !dismiss.canDismissPerson(person)) return false;
      dismiss.dismissPerson(person);
      return true;
    }
    if (twoColumns || detailShown) {
      if (!dismiss.conversation) return false;
      dismiss.conversation.onDismiss();
      return true;
    }
    return false;
  }, [twoColumns, detailShown, openPersonId, dismiss, hits]);
  useCommsKeys({ step: twoColumns || detailShown ? step : null, dismiss: dismissByKey, listRef, detailRef });

  // ---- What the browser keeps ----
  // With every state, also one in which no message is new: a reply can be marked as not sure to have
  // arrived after the state that shows it.
  useEffect(() => {
    pruneStaleUncertainCommsRevisions(snapshot.comms);
    settleReplies(snapshot.comms);
  }, [snapshot]);
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => onBusyChange?.(unsaved), [unsaved, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  // A field that goes away under the operator's fingers must not turn the next letters into shortcuts
  const openKey = view && !lost ? `${view.person.id}:${view.thread.key}` : null;
  useIsoLayoutEffect(() => {
    const node = detailRef.current;
    return () => notifyEditableContainerUnmounting(node);
  }, [openKey]);

  // ---- Layers ----
  /** The browser slid the page itself during the back gesture. */
  const [slid, setSlid] = useState(false);
  const closeDetail = useCallback(
    (instant = false) => {
      setSlid(instant);
      setAboutOpen(false);
      setDetailOpen(false);
      clearLost();
    },
    [clearLost]
  );
  const closeAbout = useCallback(() => setAboutOpen(false), []);
  const aboutButton = useMemo(() => ({
    get current() {
      return detailRef.current?.querySelector<HTMLElement>('[data-open-about]') ?? null;
    },
  }), []);
  const aboutLayerOpen = aboutOpen && layout !== 'wide' && view !== null && !lost && (twoColumns || detailShown);
  useBackLayer(BACK.detail, detailShown, closeDetail);
  // On a phone the panel is a sheet, which has an entry of its own.
  useBackLayer(BACK.about, aboutLayerOpen && !phone, closeAbout);
  const covered = phone && detailShown;
  useEffect(() => onCover?.(covered), [covered, onCover]);
  useEffect(() => () => onCover?.(false), [onCover]);
  const shownId = lost ? lost.itemId : twoColumns || detailShown ? open.itemId : null;
  useEffect(() => onShown?.({ tab, itemId: shownId }), [tab, shownId, onShown]);
  useEffect(() => () => onShown?.({ itemId: null }), [onShown]);
  const area = useVisualViewport(covered);
  useEffect(() => {
    if (!detailShown) return;
    setSlid(false);
    detailRef.current?.focus({ preventScroll: true });
  }, [detailShown]);

  // ---- The panel ----
  const about = useShownAbout(lost ? null : view, stamp);
  useAgainWhenBack(about.state === 'failed', about.retry);
  const { readAgain: readItemsAgain } = stored;
  const { readAgain: readPeopleAgain } = whole;
  const { retry: readAboutAgain } = about;
  const sayWhose = useSayWhose(useCallback((after: DashboardSnapshot) => {
    // No message is new, so nothing else tells the page that what it read by itself stands otherwise now
    readItemsAgain();
    readPeopleAgain();
    readAboutAgain();
    onSnapshot(after);
  }, [readItemsAgain, readPeopleAgain, readAboutAgain, onSnapshot]));
  const alone = useMemo(() => view && onlyWriter(view.person, view.thread), [view]);
  const facts = layout === 'wide' ? null : aboutLine(about.about);
  const groups = useMemo(() => shownGroups(snapshot), [snapshot]);
  const nameOf = useMemo(() => groupNamer(snapshot), [snapshot]);
  const panel = view && !lost && about.about && (
    <motion.div key={view.person.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate}>
      <AboutPanel
        person={view.person}
        about={about.about}
        state={about.state}
        nowMs={nowMs}
        onRetry={about.retry}
        onOpen={askFor}
        onThisIsMe={alone ? () => sayWhose(alone, true) : null}
        bare={layout !== 'wide'}
      />
    </motion.div>
  );

  const narrowed = query.trim() !== '' || channel !== 'all';
  const nobody = hits.length === 0 && !narrowed && !lost && (twoColumns ? view === null : !detailShown);
  const accounts = useAccounts(directory.everyone.length === 0);
  const hasCommsAccount = directory.everyone.length > 0 || accounts.works.length > 0 || accounts.stuck.length > 0;
  const tabIndex = PEOPLE_TABS.indexOf(tab);
  const panelId = `${TAB_PREFIX}-panel-${tabIndex}`;
  const tabId = `${TAB_PREFIX}-tab-${tabIndex}`;

  return (
    <div data-comms-view data-comms-tab={tab} data-comms-layout={layout} className="flex h-full min-h-0 flex-col">
      {!(layout === 'single' && detailShown) && (
        <CommsTitleBar
          tab={tab}
          counts={counts}
          onTab={(key) => showList({ tab: key })}
          readAt={snapshot.syncedAt}
          nowMs={nowMs}
          syncing={syncing}
          onSync={onSync}
          showFreshness={hasCommsAccount}
          stacked={!twoColumns}
        />
      )}
      {nobody ? (
        <div id={panelId} role="tabpanel" aria-labelledby={tabId} className="flex min-h-0 flex-1 flex-col">
          <Nobody
            tab={tab}
            counts={counts}
            anyone={directory.everyone.length > 0}
            groupLabel={groups.find(({ contextId }) => contextId === workspaceFilter)?.label ?? null}
            inNeedsYou={directory.inNeedsYou.size}
            accounts={accounts}
            syncing={syncing}
            onSync={onSync}
            onTab={(key) => showList({ tab: key })}
            onEveryGroup={onWorkspaceFilter && (() => onWorkspaceFilter('all'))}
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
              group={workspaceFilter}
              groups={groups}
              onGroup={onWorkspaceFilter}
              nameOf={nameOf}
              inNeedsYou={directory.inNeedsYou}
              items={directory.items}
              onOpen={showPerson}
              onDismiss={dismiss.dismissRow}
              canDismiss={dismiss.canDismissPerson}
              isDismissing={dismiss.isBusy}
              onOpenFirst={() => {
                // The rows follow the words a moment later, so they can still be those of a shorter search
                const [first] = query === shownQuery ? hits : listPeople(directory, { tab, channel, query, sort });
                if (first) showPerson(first);
              }}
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
          <AnimatePresence initial={false} custom={slid || !phone}>
            {(twoColumns || detailShown) && (
              <motion.section
                key="conversation"
                ref={detailRef}
                aria-label="Conversation"
                tabIndex={-1}
                data-comms-detail
                data-comms-id={lost ? undefined : open.itemId ?? undefined}
                onPointerDownCapture={open.pin}
                onTouchStartCapture={open.pin}
                onFocusCapture={open.pin}
                custom={slid || !phone}
                variants={SLIDE}
                initial={phone ? 'away' : false}
                animate="here"
                exit="away"
                transition={spring.moderate}
                style={phone && area ? { top: area.top, height: area.height } : undefined}
                // `clip` and not `hidden`: a focus or a jump must never scroll the column itself
                className={cn(
                  'flex min-h-0 min-w-0 flex-col overflow-clip outline-none',
                  phone
                    ? 'fixed inset-x-0 top-0 z-40 h-dvh bg-[var(--surface)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] [container:comms/size]'
                    : 'relative flex-1'
                )}
              >
                {lost ? (
                  <LostConversationPane
                    lost={lost}
                    name={lost.person && shortName(lost.person)}
                    onOpenPerson={() => lost.person && showPerson({ person: lost.person, found: null })}
                    onEveryone={() => {
                      showList({ tab: 'all', channel: 'all' });
                      closeDetail();
                    }}
                    onTryAgain={asked.tryAgain}
                  />
                ) : view ? (
                  <ConversationColumn
                    view={view}
                    layout={layout}
                    groupLabel={workspaceFilter === 'all' ? nameOf(...placesOf(view.person, view.thread)) : null}
                    facts={facts}
                    place={open.place}
                    total={hits.length}
                    canStep={open.canStep}
                    onStep={step}
                    onBack={twoColumns ? null : () => closeDetail()}
                    onAbout={layout === 'wide' ? null : () => setAboutOpen(true)}
                    aboutOpen={aboutLayerOpen}
                    onOpenThread={showThread}
                    archive={archive}
                    dismiss={dismiss.conversation}
                    nowMs={nowMs}
                    offline={offline}
                    stamp={stamp}
                    read={readState}
                    onReadAgain={() => {
                      stored.retry();
                      whole.retry();
                    }}
                    onReadEarlier={
                      view.thread.entries.length > reach
                        ? () => setBack({ key: view.thread.key, count: reach + READ_AT_ONCE })
                        : null
                    }
                    onSayWhose={sayWhose}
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
              aria-label={view && !lost ? `About ${view.person.name}` : 'About'}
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
        <AboutLayer open={aboutLayerOpen} sheet={phone} from={aboutButton} title={`About ${shortName(view.person)}`} onClose={closeAbout}>
          {panel}
        </AboutLayer>
      )}
    </div>
  );
}
