import type { ReactNode } from 'react';
import { Share } from 'lucide-react';
import { BRAND, isPhone } from '@dusk/shared';
import { CopyAction } from '@/components/rich/CopyAction';
import { Button } from '@/components/ui/button';
import { deviceWord, thisDevice } from '@/lib/this-device';
import { TimeLeft, usePhoneCode } from './usePhoneCode';

const Name = ({ children }: { children: ReactNode }) => <strong className="font-medium text-[var(--ink)]">{children}</strong>;

/** Whether this is a phone or tablet whose browser can put the page on its Home Screen. */
export function canGoHome(): boolean {
  const { device, browser } = thisDevice();
  return isPhone(device) && browser !== 'home';
}

/** How this page gets on the Home Screen of the phone it is open on. */
export function HomeScreenSteps() {
  const android = thisDevice().device === 'android';
  // No phone shows an alert from a page over plain http.
  const secure = window.location.protocol === 'https:';
  return (
    <>
      <ol className="list-decimal space-y-1.5 pl-5 marker:text-[var(--ink-tertiary)]" data-home-screen-steps>
        {android ? (
          <li>
            Open the browser&apos;s menu and press <Name>Add to Home screen</Name> or <Name>Install app</Name>.
          </li>
        ) : (
          <>
            <li>
              Press <Name>Share</Name> <Share className="inline size-4 align-[-2px] text-[var(--ink)]" aria-hidden /> in the
              browser&apos;s bar. Newer ones keep it behind the three dots.
            </li>
            <li>
              Press <Name>Add to Home Screen</Name>, then <Name>Add</Name>.
            </li>
          </>
        )}
        <li>
          Open {BRAND.name} from there{secure && ' and turn on alerts in Settings'}.
        </li>
      </ol>
      {!android && <HomeScreenCode />}
    </>
  );
}

/** An iPhone may open the page from its Home Screen as one of its own, which has to sign in as well. */
function HomeScreenCode() {
  const { shown, make } = usePhoneCode();
  const box = 'mt-3 rounded-xl bg-[var(--surface-subtle)] px-3 py-2.5';
  if (shown.is === 'used') {
    return <p role="status" className={box}>{BRAND.name} on your Home Screen is signed in.</p>;
  }
  if (shown.is === 'over') {
    return (
      <div className={`${box} flex flex-wrap items-center justify-between gap-2`}>
        <span>If it asks for a code there, make one here.</span>
        <Button type="button" variant="secondary" onClick={make} className="pointer-coarse:h-11">New code</Button>
      </div>
    );
  }
  // Without one here, there is still the code that the computer shows.
  if (shown.is !== 'ready') return null;
  const { typed } = shown.code;
  return (
    <div className={box} data-home-screen-code>
      If it asks for a code there, type this one:
      <span className="mt-1 flex flex-wrap items-center gap-x-2">
        <strong className="font-mono text-[17px] tracking-wide text-[var(--ink)] select-all">{typed}</strong>
        <CopyAction label="Copy" getText={() => typed} />
        <span className="text-[var(--ink-tertiary)]">Works once, for <TimeLeft until={shown.until} /></span>
      </span>
    </div>
  );
}

/** What there is to do on the phone that shows this page. */
export function OnThisPhone() {
  const word = deviceWord(thisDevice().device);
  return canGoHome() ? (
    <>
      <p className="mb-2">Put {BRAND.name} on the Home Screen of this {word}. It then opens like an app.</p>
      <HomeScreenSteps />
    </>
  ) : (
    <p>You opened {BRAND.name} from the Home Screen of this {word}. Turn on alerts in Settings, and it can reach you.</p>
  );
}
