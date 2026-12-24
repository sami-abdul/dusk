import { ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { signInLine, type CardSignIn, type SignInAnswer, type SignInField } from '@dusk/shared/t3-sign-ins';
import { SignInForm } from '@/components/inbox/SignInForm';
import { MarkdownText } from '@/components/MarkdownText';
import { CopyAction } from '@/components/rich/CopyAction';
import { PlainWords } from '@/components/rich/RichContent';
import { Button } from '@/components/ui/button';
import { answerT3 } from '@/lib/answer-t3';
import { api, safeHttpUrl, siteOf } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import type { Source } from '@/lib/environments-api';
import type { DashboardSnapshot, InboxCard, ReplyFailure } from '@/lib/types';

/** What T3 wants to have typed. The one value of a request that names none is what the title says already. */
const namedFields = (fields: SignInField[], label: string) =>
  fields.length > 1 || fields.some((one) => one.label !== label || one.placeholder || one.isOptional) ? fields : [];

/**
 * What an agent asks for on T3's own card: a sign-in, a key or a password, or a yes to connect a machine. It shows
 * all that T3 shows of it. While T3 takes an answer from here, it has the fields too.
 */
export function T3SignIn({ card, signIn, online, onSnapshot }: {
  card: InboxCard; signIn: CardSignIn; online: boolean; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const { kind, words } = signIn;
  const label = words?.label ?? signIn.label;
  const source = card.metadata.environment as Source | undefined;
  const isAway = signIn.isAway || ((card as Partial<Source>).stale && source);
  const away = !online ? BRAND.name : isAway ? source?.environmentName ?? 'T3' : null;
  const page = safeHttpUrl(words?.url);
  const way = card.status === 'open' ? signIn.form : undefined;
  const fields = words && !way ? namedFields(words.fields, label) : [];
  const place = source ? `T3 on ${source.environmentName}` : 'T3';
  const answer = (given: SignInAnswer) => answerT3(card, api.answerSignIn(card.id, { id: signIn.id, mark: way!.mark }, given),
    `${given.type === 'save' ? 'Saved' : 'Declined'} in ${place}`, onSnapshot);
  const missed = ({ error, mayHaveArrived }: ReplyFailure) => cardToast.error(
    mayHaveArrived ? 'Not known yet whether your answer arrived' : 'Not sent', { ...cardToastRef(card), description: error });
  return <div data-sign-in={kind} className="space-y-3 text-[13px] leading-[19px] text-[var(--ink)]">
    <p dir="auto" className="text-[14px] leading-[20px] [overflow-wrap:anywhere]" style={{ fontVariationSettings: '"wght" 600' }}>
      {signInLine({ kind, label })}
    </p>
    {(!words || (signIn.isAway && !signIn.form && card.status === 'open')) && <p data-sign-in-unread className="text-[var(--ink-secondary)]">
      {!away ? 'The rest of it is not here yet. T3 shows it.'
        // What cannot be shown here at all does not come with it either.
        : `${away} cannot be reached right now.${words?.isWhole === false ? '' : ' The rest shows here once it is back.'}`}
    </p>}
    {words?.reason && <PlainWords value={true}><MarkdownText content={words.reason} /></PlainWords>}
    {words?.code && <div data-sign-in-code className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">Code</span>
      <code className="font-mono text-[15px] leading-[22px] font-semibold tracking-[0.1em] select-all">{words.code}</code>
      <CopyAction label="Copy code" getText={() => words.code!} />
    </div>}
    {page && (kind === 'machine'
      ? <p className="[overflow-wrap:anywhere]"><span className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">Address</span> {page}</p>
      // The end of a host says whose page it is, so a long one goes on in the next line.
      : <Button asChild trailingIcon={ExternalLink} className="h-auto min-h-9 max-w-full py-2 text-left whitespace-normal pointer-coarse:min-h-11">
        <a href={page} target="_blank" rel="noopener noreferrer" title={page} data-sign-in-link>
          <span className="[overflow-wrap:anywhere]">Open {siteOf(new URL(page))}</span>
        </a>
      </Button>)}
    {fields.length > 0 && <div data-sign-in-fields>
      <p className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">T3 asks for</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-[18px] marker:text-[var(--ink-muted)]">
        {fields.map((one, index) => <li key={index} dir="auto" className="[overflow-wrap:anywhere]">
          {one.label}
          {(one.isOptional || one.placeholder) && <span className="text-[var(--ink-tertiary)]">
            {[one.isOptional && 'optional', one.placeholder].filter(Boolean).map((more) => ` · ${more}`)}
          </span>}
        </li>)}
      </ul>
    </div>}
    {words && way && <SignInForm key={signIn.id} title={label} fields={words.fields} way={way} place={place} onAnswer={answer} onMissed={missed}
      blocked={away ? `${away} cannot be reached right now. You can answer this once it is back.` : null} />}
    {words && !words.isWhole && <p data-sign-in-more className="text-[var(--ink-secondary)]">Not all of it can be shown here. T3 shows the rest.</p>}
  </div>;
}
