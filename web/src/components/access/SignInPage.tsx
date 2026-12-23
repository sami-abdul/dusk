import { RefreshCw } from 'lucide-react';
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
      {login && (
        <div className="mt-2 text-[12.5px] leading-[18px]">
          <p>
            Tailscale knows this {word} as <strong className="font-medium break-words text-[var(--ink)]">{login}</strong>. To
            let that login in without a code, add this line to workspaces.json on the computer that runs {BRAND.name}, then
            restart {BRAND.name}:
          </p>
          <code className="mt-2 block rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[12px] break-words text-[var(--ink)]">
            {`"tailscaleUsers": [${JSON.stringify(login)}]`}
          </code>
          <Button type="button" variant="secondary" leadingIcon={RefreshCw} onClick={onRetry} className="mt-3 pointer-coarse:h-11">
            Try again
          </Button>
        </div>
      )}
    </SignInCard>
  );
}
