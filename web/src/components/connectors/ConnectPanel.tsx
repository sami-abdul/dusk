import { useState, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ApiKeyField, ConnectorSetupService, ConnectRequest } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { BrowserSignIn } from './BrowserSignIn';
import { asksForCode } from './tool-words';
import { ZohoForm } from './ZohoForm';

/** What the user typed into a key form, by field. */
export type ConnectValues = Partial<Record<ApiKeyField['id'], string>>;
type Values = ConnectValues;

/** The ways to connect one service, best first, inside its row. */
export function ConnectPanel({
  id,
  service,
  values,
  onValues,
  busy,
  error,
  onConnect,
  onSignIn,
  onSignedIn,
}: {
  id: string;
  service: ConnectorSetupService;
  values: Values;
  onValues: (values: Values) => void;
  busy: boolean;
  error: string | null;
  onConnect: (request: ConnectRequest) => void;
  /** Signs in with this install's own client ID. */
  onSignIn: () => void;
  /** A sign-in on the company's page is done and stored. */
  onSignedIn: () => void;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onConnect({ method: 'api_key', values });
  };
  const { methods } = service;
  const takesCode = methods.includes('api_key') && asksForCode(service);
  const signsIn = methods.includes('sign_in') || methods.includes('oauth');
  // A key is the second way where there is a sign-in. What was typed before stays in view.
  const [keyAsked, setKeyAsked] = useState(false);
  const [keyTyped] = useState(() => Object.values(values).some(Boolean));
  const keyOpen = !signsIn || keyAsked || keyTyped;
  return (
    <div className="onb-svc-panel" id={id} data-onb-connect-panel={service.id}>
      {methods.length === 0 && <p className="onb-svc-sub">Sign-in for {service.name} is not available yet.</p>}
      {service.noSignIn && <p className="onb-svc-sub" data-onb-no-sign-in>{service.noSignIn}</p>}
      {methods.includes('sign_in') && <BrowserSignIn service={service} onSignedIn={onSignedIn} />}
      {methods.includes('oauth') && (
        <button type="button" className="onb-btn" data-size="xs" data-variant="ink" data-onb-method="oauth" disabled={busy} onClick={onSignIn}>
          Sign in with {service.name}
        </button>
      )}
      {methods.includes('gh_cli') && (
        <button type="button" className="onb-btn" data-size="xs" data-variant={signsIn ? undefined : 'ink'} data-onb-method="gh_cli" disabled={busy} onClick={() => onConnect({ method: 'gh_cli' })}>
          Use the GitHub CLI{service.ghLogin ? `, signed in as ${service.ghLogin}` : "'s sign-in"}
        </button>
      )}
      {methods.includes('settings_file') && (
        <button
          type="button"
          className="onb-btn"
          data-size="xs"
          data-variant={signsIn ? undefined : 'ink'}
          data-onb-method="settings_file"
          disabled={busy}
          onClick={() => onConnect({ method: 'settings_file' })}
        >
          Use the key in {service.id}.env
        </button>
      )}
      {methods.includes('api_key') && !keyOpen && (
        <button type="button" className="onb-link" data-onb-use-key onClick={() => setKeyAsked(true)}>
          Use a key instead
        </button>
      )}
      {takesCode && (
        <ZohoForm
          service={service}
          values={values}
          onValues={onValues}
          busy={busy}
          error={error}
          onConnect={(sent) => onConnect({ method: 'api_key', values: sent })}
        />
      )}
      {methods.includes('api_key') && service.apiKey && !takesCode && keyOpen && (
        <form className="onb-svc-form" data-onb-method="api_key" onSubmit={submit}>
          {(signsIn || methods.some((m) => m === 'gh_cli' || m === 'settings_file')) && <p className="onb-svc-sub">Or paste a key:</p>}
          {service.apiKey.fields.map((field, at) => (
            <label key={field.id} className="onb-svc-field">
              <span>
                {field.label}
                {field.optional ? ' (optional)' : ''}
              </span>
              <input
                className="onb-input"
                type={field.secret ? 'password' : 'text'}
                // The button that opened the form is gone, so its first field takes the keyboard.
                autoFocus={keyAsked && at === 0}
                name={field.id}
                autoComplete="off"
                spellCheck={false}
                placeholder={field.placeholder}
                value={values[field.id] ?? ''}
                data-onb-key-field={field.id}
                onChange={(event) => onValues({ ...values, [field.id]: event.target.value })}
              />
            </label>
          ))}
          <p className="onb-svc-help">
            {service.apiKey.helpText}{' '}
            <a href={service.apiKey.helpUrl} target="_blank" rel="noopener noreferrer">
              Make a key <ExternalLink aria-hidden="true" />
            </a>
          </p>
          <button type="submit" className="onb-btn" data-size="xs" data-variant="ink" data-onb-submit-key disabled={busy || !values.apiKey?.trim()}>
            {busy ? 'Checking the key…' : 'Connect with this key'}
          </button>
        </form>
      )}
      {error && !takesCode && (
        <p className="onb-status" data-tone="warn" role="alert" data-onb-connect-error>
          {error}
        </p>
      )}
    </div>
  );
}
