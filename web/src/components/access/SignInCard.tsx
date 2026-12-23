import { useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { GlassActionButton } from '@/components/liquid-glass/glass-action-button';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { accessApi, failedWords, looksLikeCode, newTryId } from '@/lib/access-api';
import { thisDevice } from '@/lib/this-device';

/** What somebody sees before this copy lets them in. It scrolls where a keyboard leaves little room. */
export function SignInCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="flex min-h-full items-center justify-center p-4 sm:p-8">
        <section
          aria-labelledby="sign-in-title"
          className="w-full max-w-sm rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)]/95 p-6 text-[13.5px] leading-[20px] text-[var(--ink-secondary)] shadow-xl backdrop-blur-md"
        >
          <DuskLogo size={28} className="mb-3" />
          <h1 id="sign-in-title" className="font-display text-xl text-[var(--ink)]">{title}</h1>
          {children}
        </section>
      </div>
    </div>
  );
}

/** A code is shown as it is typed. Nobody should read an access token off the screen. */
const HIDDEN = { WebkitTextSecurity: 'disc' } as CSSProperties;

/** One field for a code, which also takes the access token where there is one. */
export function CodeForm({ token, sweep, onTry, onSignedIn }: {
  token: boolean;
  /** The colours of the band that crosses the page as it opens. Without them the page just turns. */
  sweep?: readonly string[];
  onTry?: () => void;
  onSignedIn: () => void;
}) {
  const id = useId();
  const phone = usePhoneLayout();
  const [typed, setTyped] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const tried = useRef({ text: '', tryId: '' });
  const text = typed.trim();

  const signIn = async () => {
    setFailed(null);
    onTry?.();
    // The same text again is the same try, in case the answer to the first one got lost.
    if (tried.current.text !== text) tried.current = { text, tryId: newTryId() };
    try {
      await accessApi.signIn({ typed: text, tryId: tried.current.tryId, ...thisDevice() });
    } catch (err) {
      setFailed(failedWords(err));
      throw err;
    }
    if (!sweep) onSignedIn();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLButtonElement>('[data-sign-in]')?.click();
      }}
      className="mt-4"
    >
      <label htmlFor={id} className="text-[12.5px] font-medium text-[var(--ink)]">{token ? 'Code or access token' : 'Code'}</label>
      <input
        id={id}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setFailed(null);
        }}
        placeholder="ABCD-EFGH"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        aria-invalid={failed !== null}
        aria-describedby={failed ? `${id}-failed` : undefined}
        style={token && !looksLikeCode(text) ? HIDDEN : undefined}
        className="mt-1.5 h-11 w-full rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 text-[16px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-tertiary)] focus:border-[var(--brand)]"
      />
      {failed && <p id={`${id}-failed`} role="alert" className="mt-2 text-[var(--u-urgent-ink)]">{failed}</p>}
      <GlassActionButton
        type="button"
        size={phone ? 'lg' : 'md'}
        onAction={signIn}
        sweep={sweep ? { from: 'center', colors: sweep, change: onSignedIn } : false}
        pendingLabel="Signing in"
        successLabel="Signed in"
        disabled={!text}
        data-sign-in
        className="mt-4 w-full justify-center"
      >
        Sign in
      </GlassActionButton>
    </form>
  );
}

const Name = ({ children }: { children: ReactNode }) => <strong className="font-medium text-[var(--ink)]">{children}</strong>;

/** Where a person finds what the field asks for. */
export function WhereToFindIt({ token }: { token: boolean }) {
  return (
    <div className="mt-5 space-y-2 border-t border-[var(--hairline)] pt-4 text-[12.5px] leading-[18px]">
      <p>
        <Name>A code</Name> comes from where you are signed in already, such as your computer. Open Settings in {BRAND.name}{' '}
        there and press <Name>Add a phone</Name>.
      </p>
      {token && (
        <p>
          <Name>The access token</Name> is the one you set on the computer that runs {BRAND.name}, as{' '}
          <code className="font-mono text-[12px]">apiToken</code> in workspaces.json or as{' '}
          <code className="font-mono text-[12px] break-words">COMMAND_INBOX_API_TOKEN</code>.
        </p>
      )}
    </div>
  );
}
