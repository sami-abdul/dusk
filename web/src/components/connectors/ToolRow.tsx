import { Check, ExternalLink } from 'lucide-react';
import { Fragment, useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { ConnectorSetupService } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { ConnectPanel } from './ConnectPanel';
import { ToolLogo } from '../logos/Logo';
import { disconnectWords, panelMethods, signsInAtOnce, toolWords, type ToolWords } from './tool-words';
import './tool-rows.css';
import type { ToolRowState, Tools } from './useTools';

/** One tool in the list: its logo, its name with its state, what to know, and what to press. */
export function ToolRow({
  id, name, state, status, pill = null, children, action, below, rowRef, onKeyDown,
}: {
  id: string;
  name: string;
  state: ToolWords['state'];
  status?: ConnectorSetupService['status'];
  pill?: ToolWords['pill'];
  /** The lines under the name. */
  children?: ReactNode;
  action?: ReactNode;
  /** What opens under the row, such as the way to connect it. */
  below?: ReactNode;
  rowRef?: Ref<HTMLLIElement>;
  onKeyDown?: (event: KeyboardEvent<HTMLLIElement>) => void;
}) {
  return (
    <li ref={rowRef} tabIndex={-1} className="onb-svc" data-onb-service={id} data-status={status} data-state={state} onKeyDown={onKeyDown}>
      <div className="onb-svc-row">
        <ToolLogo id={id} name={name} />
        <div className="onb-svc-text">
          <span className="tool-name">
            <strong>{name}</strong>
            {pill && (
              <span className="onb-pill" data-tone={pill.tone} data-onb-state title={pill.text}>
                {pill.tone === 'ok' && <Check aria-hidden="true" />}
                <span>{pill.text}</span>
              </span>
            )}
          </span>
          {children}
        </div>
        {action && <div className="tool-act">{action}</div>}
      </div>
      {below}
    </li>
  );
}

/** A tool of the catalog in its row, with everything that can be done with it there. */
export function ServiceRow({
  service, row, place, tools,
}: {
  service: ConnectorSetupService;
  row: ToolRowState;
  /** Where Dusk runs, from `computerWords`. */
  place: string;
  tools: Pick<Tools, 'connect' | 'signIn' | 'signedIn' | 'disconnect' | 'toggle' | 'ask' | 'type' | 'replay'>;
}) {
  const { id, name, intake, leftover } = service;
  const words = toolWords(service, place);
  const connected = words.state === 'connected';
  const atOnce = signsInAtOnce(service) && !tools.replay;
  const panelOpen = (row.open || atOnce) && !connected;
  const asking = row.asking && connected;
  const panelId = `tool-panel-${id}`;
  const questionId = `tool-question-${id}`;

  const rowRef = useRef<HTMLLIElement>(null);
  /** The button that opens the panel, and the quiet Disconnect. Closing either gives the keyboard back to it. */
  const openerRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    // The button that was pressed is gone from the row, so the row itself takes the keyboard.
    if (row.landed) rowRef.current?.focus({ preventScroll: true });
  }, [row.landed]);
  useEffect(() => {
    if (asking) keepRef.current?.focus();
    else if (asked.current && connected) openerRef.current?.focus();
    asked.current = asking;
  }, [asking, connected]);
  const hadPanel = useRef(false);
  useEffect(() => {
    // The list can say that the tool is connected before the panel does, and the panel goes away with
    // the button that had the keyboard. Who went on to something else is left there.
    const page = globalThis.document;
    if (hadPanel.current && connected && page && (page.activeElement ?? page.body) === page.body) rowRef.current?.focus({ preventScroll: true });
    hadPanel.current = panelOpen;
  }, [connected, panelOpen]);

  const press = () => {
    const what = words.main?.press;
    if (!what || row.busy) return;
    if (what.kind === 'open') tools.toggle(id);
    else if (what.kind === 'sign_in') void tools.signIn(service);
    else void tools.connect(service, { method: what.method });
  };
  // Escape closes what is open in this row, and nothing behind it.
  const onKeyDown = (event: KeyboardEvent<HTMLLIElement>) => {
    if (event.key !== 'Escape' || ((atOnce || !panelOpen) && !asking)) return;
    event.preventDefault();
    event.stopPropagation();
    if (asking) return row.busy ? undefined : tools.ask(null);
    tools.toggle(id);
    openerRef.current?.focus();
  };

  const opensPanel = words.main?.press.kind === 'open';
  const left = leftover ?? (connected ? null : row.note);
  const waiting = row.signInUrl !== null && !connected;
  const working = row.busy && !panelOpen;
  // An answer that says it is disconnected can come before the Disconnect pressed here is done.
  const workingText = row.asking ? 'Disconnecting…' : words.main?.press.kind === 'sign_in' ? 'Opening…' : 'Connecting…';
  const action = connected ? (
    !asking && (
      <button ref={openerRef} type="button" className="onb-link" data-onb-disconnect={id} aria-label={`Disconnect ${name}`} aria-disabled={row.busy || undefined} onClick={() => !row.busy && tools.ask(id)}>
        {row.busy ? 'Disconnecting…' : 'Disconnect'}
      </button>
    )
  ) : (
    words.main && !atOnce && (
      <>
        <button
          ref={opensPanel ? openerRef : undefined}
          type="button"
          className="onb-btn"
          data-size="xs"
          data-variant={opensPanel ? undefined : 'ink'}
          data-onb-connect={id}
          aria-label={opensPanel && row.open ? `Close ${name}` : `${words.main.text}: ${name}`}
          aria-expanded={opensPanel ? row.open : undefined}
          aria-controls={opensPanel ? panelId : undefined}
          aria-disabled={row.busy || undefined}
          onClick={press}
        >
          {opensPanel && row.open ? 'Close' : !working ? words.main.text : workingText}
        </button>
        {words.other && (
          <button
            ref={opensPanel ? undefined : openerRef}
            type="button"
            className="onb-link tool-other"
            data-onb-other={id}
            aria-label={row.open ? `Close ${name}` : `${words.other}: ${name}`}
            aria-expanded={row.open}
            aria-controls={panelId}
            onClick={() => tools.toggle(id)}
          >
            {row.open ? 'Close' : words.other}
          </button>
        )}
      </>
    )
  );

  return (
    <ToolRow
      id={id}
      name={name}
      state={words.state}
      status={service.status}
      pill={words.pill}
      rowRef={rowRef}
      onKeyDown={onKeyDown}
      action={action}
      below={
        <>
          {asking && (
            <div className="tool-ask" role="group" aria-labelledby={questionId} data-onb-asking={id}>
              <p id={questionId}>{disconnectWords(service)}</p>
              <button ref={keepRef} type="button" className="onb-btn" data-size="xs" data-onb-keep={id} aria-disabled={row.busy || undefined} onClick={() => !row.busy && tools.ask(null)}>
                Keep it
              </button>
              <button type="button" className="onb-btn" data-size="xs" data-variant="warn" data-onb-disconnect-now={id} aria-disabled={row.busy || undefined} onClick={() => void tools.disconnect(service)}>
                {row.busy ? 'Disconnecting…' : 'Disconnect'}
              </button>
            </div>
          )}
          {waiting && (
            <p className="tool-wait" role="status" data-onb-waiting={id}>
              Finish on the page that opened. This row changes by itself.{' '}
              <a href={row.signInUrl!} target="_blank" rel="noopener noreferrer">
                Open it again <ExternalLink aria-hidden="true" />
              </a>
            </p>
          )}
          {panelOpen && (
            <ConnectPanel
              id={panelId}
              // The ways in that no button of the row covers.
              service={{ ...service, methods: panelMethods(service) }}
              values={row.values}
              onValues={(next) => tools.type(id, next)}
              busy={row.busy}
              error={row.error}
              onConnect={(request) => void tools.connect(service, request)}
              onSignIn={() => void tools.signIn(service)}
              onSignedIn={() => void tools.signedIn()}
            />
          )}
          {left && (
            <p className="onb-status tool-left" role="status" data-onb-left={id}>
              {left}
            </p>
          )}
          {row.error && !panelOpen && (
            <p className="onb-status tool-error" data-tone="warn" role="alert" data-onb-connect-error>
              {row.error}
            </p>
          )}
        </>
      }
    >
      {words.line && <span className="onb-svc-sub">{words.line}</span>}
      {connected && intake && (
        <span className="tool-intake" role="status" data-onb-intake={id} data-state={intake.state}>
          {intake.line}
        </span>
      )}
      {words.note && <span className="tool-note">{words.note}</span>}
    </ToolRow>
  );
}

/** Every tool in one list. `slot` places a row that another part of Dusk draws, such as WhatsApp's. */
export function ToolList({
  tools, place, slot,
}: {
  tools: Tools;
  place: string;
  slot?: { before: string | null; node: ReactNode };
}) {
  const { services } = tools;
  if (!services) {
    return (
      <ul className="onb-svc-list" aria-busy="true" aria-label="Loading your tools" data-onb-tools-loading>
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <li key={n} className="onb-svc tool-blank" aria-hidden="true">
            <span className="onb-skeleton" />
            <span className="onb-skeleton" />
          </li>
        ))}
      </ul>
    );
  }
  const rows = services.map((service) => <ServiceRow key={service.id} service={service} row={tools.row(service.id)} place={place} tools={tools} />);
  if (slot) {
    const at = services.findIndex((s) => s.id === slot.before);
    rows.splice(at < 0 ? rows.length : at, 0, <Fragment key="slot">{slot.node}</Fragment>);
  }
  return (
    <ul className="onb-svc-list" aria-label="Your tools">
      {rows}
    </ul>
  );
}
