import { ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { signInLine, type CardSignIn, type SignInField } from '@dusk/shared/t3-sign-ins';
import { MarkdownText } from '@/components/MarkdownText';
import { CopyAction } from '@/components/rich/CopyAction';
import { LinksSayWhere } from '@/components/rich/RichContent';
import { Button } from '@/components/ui/button';
import { safeHttpUrl } from '@/lib/api';
import type { Source } from '@/lib/environments-api';
import type { InboxCard } from '@/lib/types';

/** What T3 wants to have typed. The one value of a request that names none is what the title says already. */
const namedFields = (fields: SignInField[], label: string) =>
  fields.length > 1 || fields.some((one) => one.label !== label || one.placeholder || one.isOptional) ? fields : [];

/**
 * What an agent asks for on T3's own card: a sign-in, a key or a password, or a yes to connect a machine. It shows
 * all that T3 shows of it, and the answer is given there.
 */
export function T3SignIn({ card, signIn, online }: { card: InboxCard; signIn: CardSignIn; online: boolean }) {
  const { kind, label, words } = signIn;
  const source = card.metadata.environment as Source | undefined;
  const away = !online ? BRAND.name : (card as Partial<Source>).stale && source ? source.environmentName : null;
  const page = safeHttpUrl(words?.url);
  const fields = words ? namedFields(words.fields, label) : [];
  return <div data-sign-in={kind} className="space-y-3 text-[13px] leading-[19px] text-[var(--ink)]">
    <p dir="auto" className="text-[14px] leading-[20px] [overflow-wrap:anywhere]" style={{ fontVariationSettings: '"wght" 600' }}>
      {signInLine(signIn)}
    </p>
    {!words && <p data-sign-in-unread className="text-[var(--ink-secondary)]">
      {away ? `${away} cannot be reached right now. The rest shows here once it is back.` : 'The rest of it is not here yet. T3 shows it.'}
    </p>}
    {words?.reason && <LinksSayWhere.Provider value={true}><MarkdownText content={words.reason} /></LinksSayWhere.Provider>}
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
          <span className="[overflow-wrap:anywhere]">Open {new URL(page).host}</span>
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
    {words && !words.isWhole && <p data-sign-in-more className="text-[var(--ink-secondary)]">Not all of it can be shown here. T3 shows the rest.</p>}
  </div>;
}
