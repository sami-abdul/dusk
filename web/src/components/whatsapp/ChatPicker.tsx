import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { WhatsAppChat, WhatsAppSelection } from '@dusk/shared/whatsapp';
import { Button } from '@/components/ui/button';
import { addPicks, NO_PICKS, searchChats, searchTexts, togglePick } from './chat-picks';
import { chatsWord, hasPicks } from './whatsapp-words';

/** A shorter list needs no search. */
const SEARCH_FROM = 9;
/** Rows drawn at once. More follow as the list is scrolled, so thousands of chats open at once too. */
export const ROWS_AT_ONCE = 200;

const count = (n: number) => n.toLocaleString();

function lastActive(chat: WhatsAppChat): string | null {
  if (!chat.lastMessageAt) return null;
  const date = new Date(chat.lastMessageAt);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

const Row = memo(function Row({
  chat, picked, inTabOrder, onToggle, onReach,
}: {
  chat: WhatsAppChat; picked: boolean; inTabOrder: boolean; onToggle: (id: string) => void; onReach: (id: string) => void;
}) {
  const when = lastActive(chat);
  return (
    <li>
      <label className="wa-chat" data-whatsapp-chat={chat.id}>
        <input
          type="checkbox"
          checked={picked}
          tabIndex={inTabOrder ? 0 : -1}
          onChange={() => onToggle(chat.id)}
          onFocus={() => onReach(chat.id)}
        />
        <span className="wa-chat-name">
          <span>{chat.name}</span>
          {chat.alias && <span className="wa-chat-alias">{chat.alias}</span>}
        </span>
        {chat.kind === 'group' && <span className="wa-chat-note">Group</span>}
        {chat.archived && <span className="wa-chat-note">Archived</span>}
        {when && <span className="wa-chat-note tabular-nums">{when}</span>}
      </label>
    </li>
  );
});

/** The chats to read: all of them with new ones, what a search found, or one by one. */
export function ChatPicker({
  chats, picks, saved, unsaved, saving, onPick, onSave,
}: {
  chats: WhatsAppChat[];
  picks: WhatsAppSelection;
  saved: WhatsAppSelection;
  unsaved: boolean;
  saving: boolean;
  onPick: (picks: WhatsAppSelection) => void;
  onSave: () => void;
}) {
  const [query, setQuery] = useState('');
  const searched = useDeferredValue(query);
  const [limit, setLimit] = useState(ROWS_AT_ONCE);
  const [reached, setReached] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const texts = useMemo(() => searchTexts(chats), [chats]);
  const found = useMemo(() => searchChats(texts, searched), [texts, searched]);
  const picked = useMemo(() => new Set(picks.chatIds), [picks]);
  const drawn = found.slice(0, limit);
  const searching = searched.trim() !== '';

  const pickedCount = picks.allChats ? chats.length : chats.reduce((n, chat) => n + (picked.has(chat.id) ? 1 : 0), 0);
  const foundLeft = picks.allChats ? 0 : found.reduce((n, chat) => n + (picked.has(chat.id) ? 0 : 1), 0);
  const leaves = !picks.allChats && (saved.allChats || saved.chatIds.some((id) => !picked.has(id)));

  useEffect(() => {
    setLimit(ROWS_AT_ONCE);
    list.current?.scrollTo?.({ top: 0 });
  }, [searched]);

  // Rows keep one handler each, so a tick draws one row and not all of them.
  const now = useRef({ picks, chats, onPick });
  now.current = { picks, chats, onPick };
  const toggle = useCallback((id: string) => now.current.onPick(togglePick(now.current.picks, id, now.current.chats)), []);

  // One Tab stop for the whole list, so the button below it is one Tab away. The arrows move inside.
  const tabStop = drawn.some((chat) => chat.id === reached) ? reached : drawn[0]?.id;
  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('input')];
    const at = rows.indexOf(event.target as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    rows[Math.min(Math.max(to, 0), rows.length - 1)]?.focus();
  };

  // The pressed button goes with what it did, so the list takes the keyboard. Setup would take the next
  // Enter for Continue, and the next Escape for Skip. A press of the mouse does not scroll the list.
  const toList = (event: MouseEvent) =>
    list.current?.querySelector<HTMLElement>('input[tabindex="0"]')?.focus({ preventScroll: event.detail > 0 });

  // The end of what is drawn came into view.
  const more = useRef<HTMLLIElement>(null);
  const hasMore = found.length > drawn.length;
  useEffect(() => {
    if (!hasMore || !more.current || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(
      (seen) => seen.some((entry) => entry.isIntersecting) && setLimit((n) => n + ROWS_AT_ONCE),
      { root: list.current, rootMargin: '400px' }
    );
    watch.observe(more.current);
    return () => watch.disconnect();
  }, [hasMore, limit, searched]);

  return (
    <div data-whatsapp-picker className="wa-picker">
      <label className="wa-all">
        <input
          type="checkbox"
          data-whatsapp-all
          checked={picks.allChats}
          onChange={(event) => onPick(event.target.checked ? { allChats: true, chatIds: [] } : NO_PICKS)}
        />
        <span>
          <strong>All chats</strong>
          <span>{picks.allChats ? 'New chats are read too.' : 'With every new chat that starts later.'}</span>
        </span>
      </label>

      {/* A search that is on keeps its field when the list gets shorter, so it can be cleared. */}
      {(chats.length >= SEARCH_FROM || query !== '') && (
        <input
          ref={search}
          type="search"
          className="wa-search"
          value={query}
          placeholder="Search by name or number"
          aria-label="Search chats"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // The first Escape empties the search. What is behind it has to wait for the next one.
            if (event.key !== 'Escape' || !query) return;
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }}
        />
      )}

      <div className="wa-count">
        <span data-whatsapp-count role="status">
          {searching ? `${count(found.length)} found, ` : ''}
          {`${count(pickedCount)} of ${count(chats.length)} chosen`}
        </span>
        <span className="wa-buttons">
          {searching && foundLeft > 0 && (
            <Button
              type="button"
              size="compact"
              variant="secondary"
              data-whatsapp-pick-found
              onClick={(event) => {
                onPick(addPicks(picks, found));
                toList(event);
              }}
            >
              {found.length === 1 ? 'Choose it' : `Choose all ${count(found.length)}`}
            </Button>
          )}
          {/* Also for chosen chats that WhatsApp no longer lists: nothing else takes those out. */}
          {!searching && hasPicks(picks) && (
            <Button
              type="button"
              size="compact"
              variant="ghost"
              data-whatsapp-clear
              onClick={(event) => {
                onPick(NO_PICKS);
                toList(event);
              }}
            >
              Clear
            </Button>
          )}
        </span>
      </div>

      {found.length === 0 ? (
        <div className="wa-none">
          <p>{`No chat has “${searched.trim()}” in its name or number.`}</p>
          <Button
            type="button"
            size="compact"
            variant="secondary"
            onClick={() => {
              setQuery('');
              search.current?.focus();
            }}
          >
            Show all chats
          </Button>
        </div>
      ) : (
        <ul ref={list} role="list" className="wa-list" aria-label="Chats. The arrow keys move through them." onKeyDown={onListKey}>
          {drawn.map((chat) => (
            <Row
              key={chat.id}
              chat={chat}
              picked={picks.allChats || picked.has(chat.id)}
              inTabOrder={chat.id === tabStop}
              onToggle={toggle}
              onReach={setReached}
            />
          ))}
          {hasMore && (
            <li ref={more} className="wa-more">
              <Button type="button" size="compact" variant="ghost" tabIndex={-1} onClick={() => setLimit((n) => n + ROWS_AT_ONCE)}>
                {`Show more of ${count(found.length)}`}
              </Button>
            </li>
          )}
        </ul>
      )}

      <div className="wa-save">
        {leaves && unsaved && <p>Chats you take out leave Comms.</p>}
        <Button type="button" size="compact" variant="primary" data-whatsapp-save loading={saving} disabled={!unsaved || saving} onClick={onSave}>
          {picks.allChats ? 'Read all chats' : pickedCount > 0 ? `Read ${chatsWord(pickedCount)}` : unsaved ? 'Read no chats' : 'Choose chats first'}
        </Button>
      </div>
    </div>
  );
}
