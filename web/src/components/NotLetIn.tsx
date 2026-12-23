import { RefreshCw } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { Button } from '@/components/ui/button';

function Command({ children }: { children: string }) {
  return <code className="font-mono text-[12px] break-words text-[var(--ink)]">{children}</code>;
}

/**
 * What somebody sees whose device is not one of the owner's, on a copy that has no access token.
 * `login` is the visitor's own Tailscale login, when Tailscale names one.
 */
export function NotLetIn({ login, onRetry }: { login: string | null; onRetry: () => void }) {
  return (
    <section
      aria-labelledby="not-let-in"
      className="w-full max-w-sm rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)]/95 p-6 text-xs leading-relaxed text-[var(--ink-secondary)] shadow-xl backdrop-blur-md"
    >
      <DuskLogo size={28} className="mb-3" />
      <h2 id="not-let-in" className="font-display text-xl text-[var(--ink)]">This {BRAND.name} is private</h2>
      <p className="mt-1.5">It runs on somebody&apos;s own computer and opens only on their devices.</p>
      {login ? (
        <>
          <p className="mt-3">
            This device is signed in to Tailscale as{' '}
            <strong className="font-medium break-words text-[var(--ink)]">{login}</strong>. If this {BRAND.name} is yours, let
            that login in. Add this line to workspaces.json on the computer it runs on:
          </p>
          <code className="mt-2 block rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[12px] break-words text-[var(--ink)]">
            {`"tailscaleUsers": [${JSON.stringify(login)}]`}
          </code>
        </>
      ) : (
        <p className="mt-3">
          If it is yours, set an access token on the computer it runs on. The README says how, under Access from another
          machine.
        </p>
      )}
      {/* Which of the two it is, and in which folder, is nothing to tell a stranger. */}
      <p className="mt-3">
        Then start {BRAND.name} again there, in its folder. If it runs in a terminal, press Ctrl+C and run{' '}
        <Command>sh scripts/start.sh</Command>. If it starts when you log in, run{' '}
        <Command>scripts/keep-running.sh install</Command>.
      </p>
      <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} onClick={onRetry} className="mt-4">
        Try again
      </Button>
    </section>
  );
}
