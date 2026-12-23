import type { FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ApiKeyField, ConnectorSetupService, ConnectRequest } from '@dusk/shared';
import '../onboarding/onboarding.css';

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
}: {
  id: string;
  service: ConnectorSetupService;
  values: Values;
  onValues: (values: Values) => void;
  busy: boolean;
  error: string | null;
  onConnect: (request: ConnectRequest) => void;
  onSignIn: () => void;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onConnect({ method: 'api_key', values });
  };
  const { methods } = service;
  return (
    <div className="onb-svc-panel" id={id} data-onb-connect-panel={service.id}>
      {methods.length === 0 && <p className="onb-svc-sub">Sign-in for {service.name} is not available yet.</p>}
      {methods.includes('gh_cli') && (
        <button type="button" className="onb-btn" data-size="xs" data-variant="ink" data-onb-method="gh_cli" disabled={busy} onClick={() => onConnect({ method: 'gh_cli' })}>
          Use the GitHub CLI{service.ghLogin ? `, signed in as ${service.ghLogin}` : "'s sign-in"}
        </button>
      )}
      {methods.includes('settings_file') && (
        <button
          type="button"
          className="onb-btn"
          data-size="xs"
          data-variant="ink"
          data-onb-method="settings_file"
          disabled={busy}
          onClick={() => onConnect({ method: 'settings_file' })}
        >
          Use the key in {service.id}.env
        </button>
      )}
      {methods.includes('api_key') && service.apiKey && (
        <form className="onb-svc-form" data-onb-method="api_key" onSubmit={submit}>
          {methods.some((m) => m === 'gh_cli' || m === 'settings_file') && <p className="onb-svc-sub">Or paste a key:</p>}
          {service.apiKey.fields.map((field) => (
            <label key={field.id} className="onb-svc-field">
              <span>
                {field.label}
                {field.optional ? ' (optional)' : ''}
              </span>
              <input
                className="onb-input"
                type={field.secret ? 'password' : 'text'}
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
      {methods.includes('oauth') && (
        <button type="button" className="onb-btn" data-size="xs" data-onb-method="oauth" disabled={busy} onClick={onSignIn}>
          Sign in with {service.name}
        </button>
      )}
      {error && (
        <p className="onb-status" data-tone="warn" role="alert" data-onb-connect-error>
          {error}
        </p>
      )}
    </div>
  );
}
