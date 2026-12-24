import { Check, ExternalLink } from 'lucide-react';
import { Fragment, useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { ConnectorSetupService } from '@dusk/shared';
import '../onboarding/onboarding.css';
import { ConnectPanel } from './ConnectPanel';
import { ToolLogo } from '../logos/Logo';
import { closedWords, disconnectWords, panelMethods, signsInAtOnce, toolWords, type ToolWords } from './tool-words';
import './tool-rows.css';
import { NEW_FILE, type ToolRowState, type Tools } from './useTools';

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
  service, row, place, tools, children,
}: {
  service: ConnectorSetupService;
  row: ToolRowState;
  /** Where Dusk runs, from `computerWords`. */
  place: string;
  tools: Pick<Tools, 'connect' | 'signIn' | 'signedIn' | 'disconnect' | 'check' | 'toggle' | 'ask' | 'type' | 'replay'>;
  /** What a page adds under the lines of a connected tool. */
  children?: ReactNode;
}) {
  const { id, name, intake, leftover } = service;
  const words = toolWords(service, place);
  const connected = words.state === 'connected';
  // An account whose sign-in stopped working can be dropped too.
  const canLeave = connected || words.state === 'sign_in_again';
  const asking = row.asking && canLeave;
  const atOnce = signsInAtOnce(service) && !tools.replay;
  // The ways in can go while the panel is open, as when the saved keys cannot be opened any more.
  const noWayIn = panelMethods(service).length === 0;
  const panelOpen = (row.open || atOnce) && !connected && !asking && !noWayIn;
  const panelId = `tool-panel-${id}`;
  const questionId = `tool-question-${id}`;

  const rowRef = useRef<HTMLLIElement>(null);
  /** The button that opens the panel, and the quiet Disconnect. What each opened gives the keyboard back to it. */
  const openerRef = useRef<HTMLButtonElement>(null);
  const leaveRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const hadPanel = useRef(false);
  /** When the button that was pressed is gone, and the keyboard with it, the row itself takes it. */
  const takeKeyboard = () => {
    const li = rowRef.current;
    if (li && li.ownerDocument.activeElement === li.ownerDocument.body) li.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (row.landed) takeKeyboard();
  }, [row.landed]);
  useEffect(() => {
    // The list can say that the tool is connected before the panel does, and the panel goes with its button.
    if (hadPanel.current && (connected || noWayIn)) takeKeyboard();
    hadPanel.current = panelOpen;
  }, [connected, noWayIn, panelOpen]);
  useEffect(() => {
    if (asking) keepRef.current?.focus();
    else if (asked.current && canLeave) leaveRef.current?.focus();
    asked.current = asking;
  }, [asking, canLeave]);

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
  const action = !asking && (
    <>
      {connected && (service.status === 'error' || intake?.state === 'failed') && (
        <button type="button" className="onb-btn" data-size="xs" data-onb-check-tool={id} aria-label={`Check ${name} again`} aria-disabled={row.busy || undefined} onClick={() => void tools.check(service)}>
          {row.busy ? 'Checking…' : 'Check again'}
        </button>
      )}
      {words.main && !atOnce && (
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
      )}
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
      {canLeave && (
        <button ref={leaveRef} type="button" className="onb-link" data-onb-disconnect={id} aria-label={`Disconnect ${name}`} aria-disabled={row.busy || undefined} onClick={() => !row.busy && tools.ask(id)}>
          Disconnect
        </button>
      )}
    </>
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
      {connected && children}
    </ToolRow>
  );
}

/** Says why the saved keys and sign-ins cannot be opened, and how to go on. It goes away by itself once they can. */
export function ClosedNotice({ tools, place }: { tools: Pick<Tools, 'setup' | 'services' | 'row' | 'startNewFile'>; place: string }) {
  const { setup, services, startNewFile } = tools;
  if (!setup?.closed) return null;
  const { title, what, back, anew } = closedWords(setup.closed, services ?? [], place);
  const { busy, error } = tools.row(NEW_FILE);
  return (
    <section className="tools-closed" aria-labelledby="tools-closed-title" data-tools-closed={setup.closed.reason}>
      <strong id="tools-closed-title" role="alert">
        {title}
      </strong>
      <p>{what}</p>
      <p>
        {back.before}
        <code>{back.folder}</code>
        {back.after}
      </p>
      <p>{anew}</p>
      <button type="button" className="onb-btn" data-size="xs" data-new-file aria-disabled={busy || undefined} onClick={() => void startNewFile()}>
        {busy ? 'Starting…' : 'Start a new file'}
      </button>
      {error && (
        <p className="onb-status" data-tone="warn" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Every tool in one list. `slot` places a row that another part of Dusk draws, such as WhatsApp's.
 * `more` adds something to the row of a connected tool.
 */
export function ToolList({
  tools, place, slot, more,
}: {
  tools: Tools;
  place: string;
  slot?: { before: string | null; node: ReactNode };
  more?: (service: ConnectorSetupService) => ReactNode;
}) {
  const { services, loadError } = tools;
  const rows = services?.map((service) => (
    <ServiceRow key={service.id} service={service} row={tools.row(service.id)} place={place} tools={tools}>
      {more?.(service)}
    </ServiceRow>
  ));
  if (rows && slot) {
    const at = services!.findIndex((s) => s.id === slot.before);
    rows.splice(at < 0 ? rows.length : at, 0, <Fragment key="slot">{slot.node}</Fragment>);
  }
  return (
    <>
      {loadError && (
        <div className="tools-lost" role="alert" data-onb-connectors-error>
          <p className="onb-status" data-tone="warn">
            {loadError}
          </p>
          <button type="button" className="onb-btn" data-size="xs" onClick={() => void tools.start()}>
            Try again
          </button>
        </div>
      )}
      {rows && <ClosedNotice tools={tools} place={place} />}
      {rows ? (
        <ul className="onb-svc-list" aria-label="Your tools">
          {rows}
        </ul>
      ) : (
        !loadError && (
          <ul className="onb-svc-list" aria-busy="true" aria-label="Loading your tools" data-onb-tools-loading>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <li key={n} className="onb-svc tool-blank" aria-hidden="true">
                <span className="onb-skeleton" />
                <span className="onb-skeleton" />
              </li>
            ))}
          </ul>
        )
      )}
    </>
  );
}
