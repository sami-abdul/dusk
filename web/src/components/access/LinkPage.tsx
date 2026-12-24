import { useRef, useState } from 'react';
import { BRAND } from '@dusk/shared';
import { Button } from '@/components/ui/button';
import { accessApi, failedWords, isAnswer, newTryId } from '@/lib/access-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { dropLinkCode } from '@/lib/sign-in-link';
import { deviceWord, thisDevice } from '@/lib/this-device';
import { canGoHome, HomeScreenSteps } from './HomeScreenSteps';
import { CodeForm, SignInCard, WhereToFindIt } from './SignInCard';

const WIDE = 'mt-5 h-11 w-full text-[15px]';

/**
 * What a scanned code opens. It stands before the app and asks the server nothing until somebody
 * presses the button, because a camera or a chat may open a link only to show what is behind it.
 */
export function LinkPage({ code }: { code: string }) {
  const word = deviceWord(thisDevice().device);
  // The same for every press, so that one whose answer got lost signs in once.
  const tryId = useRef('');
  const [signingIn, setSigningIn] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** The link's code does not work any more, so the person needs another one. */
  const [isOver, setIsOver] = useState(false);

  // On a computer, and in an app that opened from the Home Screen, there is nothing more to do.
  const done = () => (canGoHome() ? setSignedIn(true) : dropLinkCode());
  const signIn = async () => {
    setSigningIn(true);
    setFailed(null);
    try {
      await accessApi.signIn({ link: code, tryId: (tryId.current ||= newTryId()), ...thisDevice() });
      done();
    } catch (err) {
      setFailed(failedWords(err));
      setIsOver(isAnswer(err) && err.status === 401);
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <FluidProvider>
      <main data-link-page className="ha-shell h-dvh flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-[var(--ink)]">
        {signedIn ? (
          <SignInCard title={`This ${word} is signed in`}>
            <p className="mt-1.5 mb-3">Now put {BRAND.name} on its Home Screen. It then opens like an app.</p>
            <HomeScreenSteps />
            <Button type="button" onClick={dropLinkCode} className={WIDE}>
              Open {BRAND.name}
            </Button>
          </SignInCard>
        ) : (
          <SignInCard title={`Sign in on this ${word}`}>
            {isOver ? (
              <>
                {failed && <p role="alert" className="mt-1.5 text-[var(--u-urgent-ink)]">{failed}</p>}
                <CodeForm token={false} onTry={() => setFailed(null)} onSignedIn={done} />
                <WhereToFindIt token={false} />
                <p className="mt-4">
                  If this {word} is signed in already,{' '}
                  <button
                    type="button"
                    onClick={dropLinkCode}
                    className="relative cursor-pointer font-medium text-[var(--brand-ink)] underline underline-offset-2 outline-none pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-3 focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
                  >
                    open {BRAND.name}
                  </button>
                  .
                </p>
              </>
            ) : (
              <>
                <p className="mt-1.5">
                  {BRAND.name} opens here without a code from then on, until you sign this {word} out in Settings or do not use it
                  for 90 days.
                </p>
                {failed && <p role="alert" className="mt-3 text-[var(--u-urgent-ink)]">{failed}</p>}
                <Button type="button" onClick={() => void signIn()} loading={signingIn} disabled={signingIn} className={WIDE}>
                  Sign in
                </Button>
              </>
            )}
          </SignInCard>
        )}
      </main>
    </FluidProvider>
  );
}
