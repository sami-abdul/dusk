import { useId, useState, type ReactNode } from 'react';
import { AlertCircle, Check, Copy, ExternalLink, MessageCircle } from 'lucide-react';
import { BRAND, BROUGHT_NAMES, type Brought, type MissingThing } from '@dusk/shared';
import { localClock } from '@/components/chat/grouping';
import { useCopied } from '@/components/rich/CopyAction';
import { formatLocalTime, safeHttpUrl } from '@/lib/api';
import { isToday } from '@/lib/comms-words';
import { cn } from '@/lib/utils';
import { RowButton } from './RowButton';

const BOX = 'mt-2 rounded-[10px] bg-[var(--surface-subtle)] px-3 text-[var(--ink)]';
const WORDS = (roomy: boolean) => cn('whitespace-pre-wrap [overflow-wrap:anywhere]', roomy ? 'text-[15px] leading-[22px]' : 'text-[13.5px] leading-[21px]');

/** Longer than this, a text shows its start, with a button for the rest. */
const isLong = (text: string) => text.length > 1200 || text.split('\n').length > 16;
/** "A. …", "B. …": each of several texts stands apart. */
const partsOf = (text: string) => text.trim().split(/\n+(?=(?:[A-Z]|\d{1,2})[.)]\s)/);

/** Copies words that stand beside it, so when that fails they can be selected there. */
export function CopyButton({ text, roomy, quiet = false }: { text: string; roomy: boolean; quiet?: boolean }) {
  const [copied, copy, failed] = useCopied();
  return (
    <RowButton roomy={roomy} variant={quiet ? 'ghost' : 'tertiary'} data-copy-brought leadingIcon={copied ? Check : failed ? AlertCircle : Copy} onClick={() => void copy(text)}>
      <span aria-live="polite">{copied ? 'Copied' : failed ? 'Not copied' : 'Copy'}</span>
    </RowButton>
  );
}

export function OpenChatButton({ to, roomy, quiet = false, onOpen }: { to: string | null; roomy: boolean; quiet?: boolean; onOpen: () => void }) {
  return (
    <RowButton roomy={roomy} variant={quiet ? 'ghost' : 'tertiary'} data-open-chat leadingIcon={MessageCircle} aria-label={to ? `Open the chat with ${to}` : undefined} onClick={onOpen}>
      Open the chat
    </RowButton>
  );
}

/** Words that the card brings, as they stand in the thread. */
function Words({ text, roomy }: { text: string; roomy: boolean }) {
  const [all, setAll] = useState(false);
  const id = useId();
  const long = isLong(text);
  const parts = partsOf(text);
  return (
    <>
      <div id={id} className={cn(long && !all && 'max-h-[210px] overflow-hidden [mask-image:linear-gradient(#000_calc(100%-40px),transparent)]')}>
        {parts.map((part, place) => (
          <p key={place} className={cn(WORDS(roomy), place > 0 && 'mt-1.5 border-t border-[var(--hairline-strong)] pt-1.5')}>
            {part}
          </p>
        ))}
      </div>
      {long && (
        <RowButton roomy={roomy} variant="ghost" className="-ml-2 mt-1" aria-expanded={all} aria-controls={id} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show the whole text'}
        </RowButton>
      )}
    </>
  );
}

/**
 * What a question points at: the text for somebody, the question itself, a link or a file. It stands here word for word,
 * so nobody has to look for it in an older message.
 */
export function BroughtBox({ thing, roomy, onOpenComms }: { thing: Brought; roomy: boolean; onOpenComms?: (id: string) => void }) {
  const { what, to, via, text, writtenAt, commsId, who, from, isNotes } = thing;
  const written = writtenAt && `written ${isToday(writtenAt, Date.now()) ? localClock(writtenAt) : formatLocalTime(writtenAt)}`;
  const link = what === 'link' ? safeHttpUrl(text) : null;
  const message = what === 'message';
  // What somebody else said is no text to send.
  const copies = message || ((what === 'link' || what === 'file') && !who);
  const source = from && safeHttpUrl(from.url ?? '');
  const place = from && `${from.title ? `${from.title} in ` : ''}${from.place}`;
  const note = cn('text-[var(--ink-tertiary)] [overflow-wrap:anywhere]', roomy ? 'text-[13px] leading-[19px]' : 'text-[12px] leading-[18px]');
  return (
    <div data-brought={what} className={cn(BOX, 'grid gap-x-3 pt-2 pb-2.5 @md:grid-cols-[minmax(0,1fr)_auto]')}>
      {message && (
        <p className={cn(note, '@md:self-center')}>
          <b className="font-[560] text-[var(--ink)]">{to ? `To ${to}` : 'The text to send'}</b>
          {[via, written].filter(Boolean).map((words, place) => <span key={words}>{place > 0 ? ' · ' : ' '}{words}</span>)}
        </p>
      )}
      {(isNotes || who) && (
        <p data-brought-lead className={cn(note, '@md:col-span-2')}>
          <b className="font-[560] text-[var(--ink)]">{who ? `${who} wrote` : `What ${to ?? 'they'} ${to ? 'is' : 'are'} to be asked`}</b>
          {written && <span> {written.replace(/^written /, '· ')}</span>}
        </p>
      )}
      <div className={cn('min-w-0', (isNotes || who) && 'mt-1', message ? 'mt-1 @md:col-span-2 @md:row-start-2' : copies ? '@md:self-center' : '@md:col-span-2')}>
        {link ? (
          <a href={link} target="_blank" rel="noreferrer noopener" className={cn(WORDS(roomy), 'text-[var(--brand-ink)] underline underline-offset-2')}>
            {text}
            <ExternalLink size={12} className="ml-1 inline" aria-hidden />
          </a>
        ) : <Words text={text} roomy={roomy} />}
      </div>
      {copies && (
        <div className={cn('flex gap-2 pt-2.5 @md:col-start-2 @md:row-start-1 @md:-mr-1.5 @md:gap-0.5 @md:pt-0', roomy && '[&>button]:flex-1')}>
          <CopyButton text={text} roomy={roomy} quiet={!roomy} />
          {message && commsId && onOpenComms && <OpenChatButton to={to} roomy={roomy} quiet={!roomy} onOpen={() => onOpenComms(commsId)} />}
        </div>
      )}
      {place && (
        <p data-brought-from className={cn(note, 'mt-1 @md:col-span-2')}>
          From {source ? <a href={source} target="_blank" rel="noreferrer noopener" className="text-[var(--brand-ink)] underline underline-offset-2">{place}</a> : place}
        </p>
      )}
    </div>
  );
}

/** What nobody found, and where it was looked for. */
export function missingWords({ what, to, looked }: MissingThing, hasNotes: boolean): string[] {
  const thing = `${BROUGHT_NAMES[what]}${to ? ` for ${to}` : ''}`;
  if (hasNotes) return [`${BRAND.name} found no finished ${thing}.`];
  if (!looked) return [`${BRAND.name} found no ${thing} in the messages it read.`];
  const places = ['this conversation', ...looked.searched];
  return [
    `${BRAND.name} found no ${thing} in ${places.length > 1 ? `${places.slice(0, -1).join(', ')} or ${places.at(-1)}` : places[0]}.`,
    ...looked.unread.map((place) => `${place} could not be read.`),
    ...looked.incomplete.map((one) => `In ${one.entry} it could not read ${one.what}.`),
  ];
}

/** What the reader could not find, with the button that asks for it. While it is looked for, one quiet line stands there. */
export function MissingBox({ missing, hasNotes = false, roomy, children }: { missing: MissingThing; hasNotes?: boolean; roomy: boolean; children: ReactNode }) {
  const { what, says, to, isLookedFor } = missing;
  if (isLookedFor) {
    return (
      <p data-looking={what} role="status" className={cn('mt-2 text-[var(--ink-tertiary)] [overflow-wrap:anywhere]', roomy ? 'text-[13px] leading-[19px]' : 'text-[12px] leading-[18px]')}>
        {BRAND.name} is looking for the {BROUGHT_NAMES[what]}{to ? ` for ${to}` : ''}.
      </p>
    );
  }
  return (
    <div data-missing={what} className={cn(BOX, 'flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 py-2.5', roomy && '[&>button]:w-full')}>
      <p className={cn('min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]', roomy ? 'text-[14px] leading-[20px]' : 'text-[12.5px] leading-[19px]')}>
        {missingWords(missing, hasNotes).join(' ')}
        <span className={cn('block text-[var(--ink-tertiary)]', roomy ? 'text-[13px]' : 'text-[12px]')}>Ask with “{says}”</span>
      </p>
      {children}
    </div>
  );
}
