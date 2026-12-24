import { ChevronRight, RefreshCw } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import type { Lock } from '@/hooks/useLock';
import { deviceWord, thisDevice } from '@/lib/this-device';
import { CodeForm, SignInCard, WhereToFindIt } from './SignInCard';

/** The band that crosses the page as it opens, on light and on dark. */
const BAND = {
  light: ['#F7F5F0', '#EAEEF7', '#3F5F9A', '#1F7A8C'],
  dark: ['#1A1C1F', '#30333A', '#8FB2EA', '#6CC5D6'],
};

/** What stands in place of the inbox while the server does not let this browser in. */
export function SignInPage({ lock, waits, dark, onSignedIn, onRetry }: {
  lock: Lock;
  /** Tailscale did not say whose device this is, and the page keeps asking. */
  waits: boolean;
  dark: boolean;
  onSignedIn: () => void;
  onRetry: () => void;
}) {
  const { asksForToken: token, login } = lock;
  const word = deviceWord(thisDevice().device);
  return (
    <SignInCard title={token ? `Sign in to ${BRAND.name}` : `This ${BRAND.name} is private`}>
      <p className="mt-1.5">
        {token
          ? `This ${word} is not signed in.`
          : `It runs on somebody's own computer and opens only on their devices. If it is yours, sign this ${word} in.`}
      </p>
      {waits && (
        <p role="status" className="mt-3 rounded-xl bg-[var(--u-high-soft)] px-3 py-2 text-[var(--u-high-ink)]">
          Tailscale has not said yet whose {word} this is. {BRAND.name} keeps asking and opens by itself.
        </p>
      )}
      <CodeForm token={token} sweep={dark ? BAND.dark : BAND.light} onSignedIn={onSignedIn} />
      <WhereToFindIt token={token} />
      {login && <WithoutCode login={login} word={word} onRetry={onRetry} />}
    </SignInCard>
  );
}

const Command = ({ children }: { children: string }) => (
  <code className="font-mono text-[12px] break-words text-[var(--ink)]">{children}</code>
);

/** The other way in, folded away because it needs a file changed on the computer. `login` is the visitor's own at Tailscale. */
function WithoutCode({ login, word, onRetry }: { login: string; word: string; onRetry: () => void }) {
  return (
    <details className="group mt-1.5 text-[12.5px] leading-[18px]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg text-[var(--ink)] outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)] [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 [overflow-wrap:anywhere]">Let {login} in without a code</span>
        <ChevronRight
          className="size-3.5 shrink-0 text-[var(--ink-tertiary)] motion-safe:transition-transform group-open:rotate-90"
          aria-hidden
        />
      </summary>
      <div className="space-y-2">
        <p>
          That is who Tailscale says uses this {word}. Add this line to workspaces.json on the computer that runs {BRAND.name}:
        </p>
        <code className="block rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[12px] break-words text-[var(--ink)]">
          {`"tailscaleUsers": [${JSON.stringify(login)}]`}
        </code>
        {/* Which of the two it is, and in which folder, is nothing to tell a stranger. */}
        <p>
          Then start {BRAND.name} again there, in its folder. If it runs in a terminal, press Ctrl+C and run{' '}
          <Command>sh scripts/start.sh</Command>. If it starts when you log in, run <Command>sh scripts/keep-running.sh start</Command>.
        </p>
        <Button type="button" variant="secondary" leadingIcon={RefreshCw} onClick={onRetry} className="mt-1 pointer-coarse:h-11">
          Try again
        </Button>
      </div>
    </details>
  );
}
