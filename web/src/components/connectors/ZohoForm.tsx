import { BRAND, isZohoRegion, ZOHO_REGIONS, ZOHO_RIGHTS, zohoConsole, type ApiKeyField, type ConnectorSetupService } from '@dusk/shared';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { copyText } from '@/lib/copy-text';
import type { ConnectValues } from './ConnectPanel';

const RIGHTS = ZOHO_RIGHTS.join(',');

/** The rights as Zoho's field Scope takes them, to select or to copy with one press. */
function Rights() {
  const id = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    const isCopied = await copyText(RIGHTS);
    setCopied(isCopied);
    if (!isCopied) fieldRef.current?.select();
  };
  return (
    <div className="zoho-rights">
      <label htmlFor={id}>Scope</label>
      <textarea id={id} ref={fieldRef} className="onb-input" readOnly rows={3} value={RIGHTS} data-zoho-rights onFocus={(event) => event.target.select()} />
      <button type="button" className="onb-btn" data-size="xs" data-zoho-copy onClick={() => void copy()}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy'}
      </button>
      <p role="status" className="onb-svc-help">{copied === false ? 'Could not copy it. Select the text and copy it yourself.' : ''}</p>
    </div>
  );
}

/**
 * Connects a Zoho mailbox. Zoho lets no app register itself, so the person makes a client in Zoho's console once, and
 * a code for each sign-in. The steps stand in the order in which the console shows them.
 */
export function ZohoForm({ service, values, onValues, busy, error, onConnect }: {
  service: ConnectorSetupService;
  values: ConnectValues;
  onValues: (values: ConnectValues) => void;
  busy: boolean;
  /** Why the last try did not work. It stands beside the field for the next code, or a phone would not show it. */
  error: string | null;
  onConnect: (values: ConnectValues) => void;
}) {
  const [another, setAnother] = useState(Boolean(values.clientId || values.clientSecret));
  const onlyCode = service.needsOnlyCode === true && !another;
  // Until one is picked, it is the region where the mailbox was connected before
  const before = service.needsOnlyCode ? ZOHO_REGIONS.find((one) => zohoConsole(one) === service.apiKey?.helpUrl) : undefined;
  const region = isZohoRegion(values.region) ? values.region : before ?? ZOHO_REGIONS[0];
  const { clientId = '', clientSecret = '', code = '' } = values;
  const isFull = [code, ...(onlyCode ? [] : [clientId, clientSecret])].every((value) => value.trim());

  // The code is gone after a try that failed, so the keyboard goes to where the next one belongs
  const codeRef = useRef<HTMLInputElement>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && error) codeRef.current?.focus();
    wasBusy.current = busy;
  }, [busy, error]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isFull && !busy) onConnect(onlyCode ? { code } : { region, clientId, clientSecret, code });
  };
  const field = (id: ApiKeyField['id'], label: string, value: string, more: { secret?: boolean; placeholder?: string; ref?: Ref<HTMLInputElement> } = {}) => (
    <label className="onb-svc-field">
      <span>{label}</span>
      <input
        ref={more.ref}
        className="onb-input"
        type={more.secret ? 'password' : 'text'}
        name={id}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        placeholder={more.placeholder}
        value={value}
        data-onb-key-field={id}
        onChange={(event) => onValues({ ...values, [id]: event.target.value })}
      />
    </label>
  );
  const consoleLink = (text: ReactNode) => (
    <a href={onlyCode ? service.apiKey?.helpUrl : zohoConsole(region)} target="_blank" rel="noopener noreferrer" data-zoho-console>
      {text} <ExternalLink aria-hidden="true" />
    </a>
  );
  const makeCode = (
    <li>
      <p>
        {onlyCode ? <>Open your Self Client in {consoleLink('Zoho’s API console')} and the tab <b>Generate Code</b>.</> : <>Open the tab <b>Generate Code</b>.</>}{' '}
        Paste these rights, pick <b>10 minutes</b>, write any description and press <b>Create</b>.
      </p>
      <Rights />
    </li>
  );
  const pasteCode = (
    <li>
      <p>Paste the code and press Connect right away. It works once, and only for those 10 minutes.</p>
      {error && <p className="onb-status" data-tone="warn" role="alert" data-onb-connect-error>{error}</p>}
      {field('code', 'Code', code, { secret: true, placeholder: '1000.…', ref: codeRef })}
    </li>
  );
  return (
    <form className="onb-svc-form" data-onb-method="api_key" data-zoho-form={onlyCode ? 'code' : 'client'} onSubmit={submit}>
      <ol className="zoho-steps">
        {!onlyCode && (
          <>
            <li>
              <label className="onb-svc-field">
                <span>Where do you open Zoho Mail?</span>
                <select
                  className="onb-input"
                  name="region"
                  value={region}
                  data-onb-key-field="region"
                  onChange={(event) => onValues({ ...values, region: event.target.value })}
                >
                  {ZOHO_REGIONS.map((one) => <option key={one} value={one}>{`mail.${one}`}</option>)}
                </select>
              </label>
            </li>
            <li>
              <p>
                Open {consoleLink('Zoho’s API console')} with the account you read your mail with. Choose <b>Self Client</b> and press <b>Create</b>.
                Copy both values from the tab <b>Client Secret</b>.
              </p>
              {field('clientId', 'Client ID', clientId, { placeholder: '1000.…' })}
              {field('clientSecret', 'Client secret', clientSecret, { secret: true })}
            </li>
          </>
        )}
        {makeCode}
        {pasteCode}
      </ol>
      <div className="zoho-foot">
        <button type="submit" className="onb-btn" data-size="xs" data-variant="ink" data-onb-submit-key disabled={busy || !isFull}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        {service.needsOnlyCode && (
          <button type="button" className="onb-link" data-zoho-another onClick={() => setAnother(!another)}>
            {another ? 'Use the same Self Client' : 'Use another Self Client'}
          </button>
        )}
      </div>
      <p className="onb-svc-help">
        {BRAND.name} reads your mail and sends only the replies that you send off here. On a second computer, use the same Self Client with a new code.
      </p>
    </form>
  );
}
