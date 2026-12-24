import { useState, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { BRAND, type ConnectorSetupService } from '@dusk/shared';
import { pasteSteps, signInWords } from './sign-in-words';
import { useBrowserSignIn, type BrowserSignInApi } from './useBrowserSignIn';
import './browser-sign-in.css';

/**
 * Signing in to a tool on the company's own page. The button is a plain link, so no browser holds the
 * new tab back. On a device that the company cannot send the browser back to, the person brings the
 * address of the last page here.
 */
export function BrowserSignIn({
  service, onSignedIn, api,
}: {
  service: Pick<ConnectorSetupService, 'id' | 'name'>;
  /** The account is stored, so the row can change. */
  onSignedIn: () => void;
  api?: BrowserSignInApi;
}) {
  const { id, name } = service;
  const { openPath, state, back, problem, sending, press, paste, retry } = useBrowserSignIn({ id, onSignedIn, api });
  const { company, before } = signInWords(id, name);
  const [address, setAddress] = useState('');
  /** The person said that the last page did not come back to Dusk. */
  const [lost, setLost] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (address.trim() && !sending) void paste(address);
  };
  if (!openPath && problem) {
    return (
      <div className="sign-in" data-onb-sign-in="no_link">
        <p className="onb-status" data-tone="warn" role="alert">
          {problem}
        </p>
        <button type="button" className="onb-btn" data-size="xs" onClick={() => void retry()}>
          Try again
        </button>
      </div>
    );
  }

  const waiting = state === 'waiting';
  const ending = state === 'finishing' || state === 'connected';
  const byHand = back === 'paste';
  const label = ending ? 'Signing in…' : waiting ? `Open ${company} again` : `Sign in with ${name}`;
  const lines = ending
    ? [`${BRAND.name} is reading your ${name} items.`]
    : !waiting
      ? byHand ? [...before, `On the computer ${BRAND.name} runs on, one press is enough.`] : before
      : byHand ? [] : ['Finish on the page that opened. This row changes by itself.'];
  return (
    <div className="sign-in" data-onb-sign-in={state}>
      {byHand && !ending && (
        <>
          <p className="sign-in-lead">On this device it takes three steps:</p>
          <ol className="sign-in-steps">
            {pasteSteps(company).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </>
      )}
      {/* One element in every state, so the keyboard stays on it. */}
      <a
        className="onb-btn"
        data-size="xs"
        data-variant={waiting ? undefined : 'ink'}
        data-onb-method="sign_in"
        href={openPath ?? undefined}
        target="_blank"
        rel="noreferrer"
        aria-disabled={!openPath || ending || undefined}
        onClick={(event) => (openPath && !ending ? press() : event.preventDefault())}
      >
        {label} {!ending && <ExternalLink aria-hidden="true" />}
      </a>
      <div role="status" className="sign-in-lines">
        {lines.map((line) => (
          <p key={line} className="onb-svc-help">
            {line}
          </p>
        ))}
      </div>
      {waiting && !byHand && !lost && (
        <button type="button" className="onb-link" data-onb-no-return onClick={() => setLost(true)}>
          The page did not come back?
        </button>
      )}
      {waiting && (byHand || lost) && (
        <form className="sign-in-paste" onSubmit={submit}>
          <label className="onb-svc-field">
            <span>{byHand ? 'Address of the page that did not open' : 'Copy the address of the last page you got, and paste it here'}</span>
            <input
              className="onb-input"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              // The button that opened this field is gone, so the field takes the keyboard.
              autoFocus={lost}
              placeholder="http://127.0.0.1…"
              value={address}
              data-onb-sign-in-address
              onChange={(event) => setAddress(event.target.value)}
            />
          </label>
          {/* Not `disabled`, which would take the keyboard away while the address is checked. */}
          <button type="submit" className="onb-btn" data-size="xs" data-variant="ink" data-onb-finish-sign-in aria-disabled={sending || !address.trim() || undefined}>
            {sending ? 'Checking…' : 'Finish'}
          </button>
          <p className="onb-svc-help">That address is for {BRAND.name} alone. Give it to nobody else.</p>
        </form>
      )}
      {problem && (
        <p className="onb-status" data-tone="warn" role="alert" data-onb-connect-error>
          {problem}
        </p>
      )}
    </div>
  );
}
