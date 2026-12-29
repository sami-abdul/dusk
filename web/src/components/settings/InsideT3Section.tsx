import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { BRAND, isPhone, type InsideT3Here, type InsideT3State } from '@dusk/shared';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { failedWords } from '@/lib/access-api';
import { apiFetch } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { isInsideT3 } from '@/lib/inside-t3';
import { thisDevice } from '@/lib/this-device';

const TOUCH = 'pointer-coarse:h-11';
const WITHIN_MS = 20_000;
/** The words of T3's own menu, letter for letter. */
const Menu = ({ children }: { children: ReactNode }) => <strong className="font-normal text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 560' }}>{children}</strong>;
const megabytes = (bytes: number) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0);

const ask = (method = 'GET', url = '/api/inside-t3', body?: object) =>
  apiFetch<InsideT3State>(url, { method, signal: AbortSignal.timeout(WITHIN_MS), ...(body && { body: JSON.stringify(body) }) });

/** How soon it can be another way without a press here. Null when nothing is under way. */
export function againIn(state: InsideT3State | null): number | null {
  if (!state?.here) return null;
  if (state.busy || state.getting || state.phase === 'getting') return 1_000;
  if (state.phase === 'ready' || state.phase === 'leaving') return 2_500;
  return state.phase === 'waiting' || state.better ? 15_000 : null;
}

function useInsideT3() {
  const [state, setState] = useState<InsideT3State | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pressed, setPressed] = useState(false);
  /** The newest question to the server. An answer to an older one shows what is no longer true. */
  const newest = useRef(0);
  const show = useCallback(async (answer: Promise<InsideT3State>) => {
    const own = ++newest.current;
    try {
      const next = await answer;
      if (own !== newest.current) return;
      setState(next);
      setFailed(null);
    } catch (err) {
      if (own === newest.current) setFailed(failedWords(err));
    }
  }, []);
  const load = useCallback(() => void show(ask()), [show]);
  useEffect(load, [load]);
  useAgainWhenBack(failed !== null, load);
  // The person goes to T3 and comes back.
  useEffect(() => {
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);
  const wait = againIn(state);
  useEffect(() => {
    if (wait === null || failed) return;
    const timer = setTimeout(load, wait);
    return () => clearTimeout(timer);
  }, [state, wait, failed, load]);
  const press = async (...asked: Parameters<typeof ask>) => {
    setPressed(true);
    await show(ask(...asked));
    setPressed(false);
  };
  return { state, failed, pressed, load, press };
}

/** For a computer that this Dusk does not run on: the tool of the public directory sets it up there. */
function OnAnotherComputer({ listing, here }: { listing: string; here: boolean }) {
  const { protocol, hostname, origin } = window.location;
  // From the computer that this one runs on, 127.0.0.1 leads nowhere on the other.
  const opens = protocol === 'https:' || (!here && ['127.0.0.1', 'localhost', '[::1]'].includes(hostname));
  return (
    <div className="mt-3 space-y-2">
      <p>{isInsideT3() ? 'After an update of T3 Code, run this on this computer:' : "On the computer with T3's desktop app, open a terminal and run this. It says what to do in T3:"}</p>
      <CodeBlock data-inside-t3-command code={`npx t3extensions@latest install ${listing}`} language="Shell" size="compact" wrap />
      {!isInsideT3() && (opens ? (
        <>
          <p>Then open {BRAND.name} in T3's sidebar and type this address:</p>
          <CodeBlock data-inside-t3-address code={origin} language="Address" size="compact" wrap />
        </>
      ) : (
        <p>T3's window opens this {BRAND.name} only at an address that begins with https. "Add a phone" above gives it one.</p>
      ))}
    </div>
  );
}

/** What is true on this computer now, in one or two lines. */
function Now({ state }: { state: InsideT3Here }) {
  const { phase, better, version, t3 } = state;
  switch (phase) {
    case 'none':
      return <>Puts {BRAND.name} into T3's own window, with what needs you in the sidebar.</>;
    case 'getting':
      return <>Getting it for T3 Code{state.getting ? ` ${state.getting.version}` : ''}.</>;
    case 'waiting':
      return <>There is no build for T3 Code{t3 ? ` ${t3}` : ''} yet. It mostly takes about an hour after T3 brings out a version. {BRAND.name} gets it by itself.</>;
    case 'ready':
      return <>It is here, for T3 Code {version}. Three steps in T3 are left:</>;
    case 'leaving':
      if (state.busy) return <>Removing its files.</>;
      return <>In T3 Code, choose <Menu>View &gt; Restore Bundled Frontend</Menu>. {state.tells ? `${BRAND.name} then removes its files by itself.` : 'Then remove the files here.'}</>;
    case 'used':
      if (better?.is === 'here') {
        return <>The one for T3 Code {better.version} is here. It goes in when you next open T3. To have it now, press the button. T3's window then loads again, so send what you typed there first.</>;
      }
      if (better) {
        return (
          <>
            {better.is === 'unfit' ? `${BRAND.name} does not fit T3 Code ${better.version} yet.` : `T3 Code is at ${better.version}, and there is no build for it yet.`}{' '}
            T3 goes on with the one for {version}. The new one comes by itself.
          </>
        );
      }
      return <>T3's window shows it, for T3 Code {version}. After an update of T3, {BRAND.name} brings the next one by itself.</>;
  }
}

function Steps({ state }: { state: InsideT3Here }) {
  return (
    <ol data-inside-t3-steps className="mt-3 list-decimal space-y-2 pl-5 marker:text-[var(--ink-tertiary)]">
      <li>
        Open <Menu>View &gt; Use Custom Frontend…</Menu>{state.menuHides && ' Tap Alt in T3 to see the menu.'}
      </li>
      <li className="space-y-2">
        <span>Paste this:</span>
        <CodeBlock data-inside-t3-path code={state.path!} language="Folder" size="compact" wrap />
      </li>
      <li>
        Choose <Menu>Trust and Use</Menu>. T3's window loads again, so send what you typed there first.
      </li>
    </ol>
  );
}

/** "Dusk in T3" in Settings: sets it up, says how it is, and takes it away. One thing to press at a time. */
export function InsideT3Section() {
  const { state, failed, pressed, load, press } = useInsideT3();
  const section = useRef<HTMLElement>(null);
  const wasPressed = useRef(false);
  // The button that was pressed is gone or cannot be used, and the keyboard would begin at the top of the page.
  useEffect(() => {
    if (wasPressed.current && !pressed && document.activeElement === document.body) section.current?.focus({ preventScroll: true });
    wasPressed.current = pressed;
  }, [pressed]);
  // T3's desktop app runs on no phone.
  const { device } = thisDevice();
  if (!state?.here && isPhone(device)) return null;
  const here = state?.here && (state.app || state.phase !== 'none') ? state : null;
  const problem = failed ?? here?.problem ?? null;
  const working = Boolean(here && (here.phase === 'getting' || here.getting));
  const waits = pressed || Boolean(here?.busy);
  const button = (label: string, onClick: () => void, variant: 'primary' | 'secondary' | 'tertiary' = 'secondary', icon?: typeof RefreshCw, stops = false) => (
    <Button type="button" size="compact" variant={variant} leadingIcon={icon} className={`shrink-0 ${TOUCH}`} loading={stops ? pressed : waits} disabled={pressed || (!stops && (waits || working))} onClick={onClick}>
      {label}
    </Button>
  );
  const setUp = () => void press('POST');

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-labelledby="inside-t3-title"
      data-settings-inside-t3
      className="overflow-hidden rounded-2xl border outline-none border-[var(--hairline)] bg-[var(--surface)] text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 py-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="inside-t3-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
              {BRAND.name} in T3
            </h2>
            {here?.phase === 'used' && <ToneBadge tone="ok">In use</ToneBadge>}
          </div>
          {!state && !failed && <p className="mt-0.5">One moment.</p>}
          {here && <p data-inside-t3-now className="mt-0.5 max-w-[68ch]" aria-live="polite"><Now state={here} /></p>}
          {here && (here.phase === 'none' || here.phase === 'ready') && (
            <p className="mt-1 max-w-[68ch]">Unofficial: not affiliated with, endorsed by or maintained by T3 Tools, Inc.</p>
          )}
        </div>
        {here && !failed && (
          <div className="flex shrink-0 items-center gap-2">
            {here.phase === 'none' && !problem && button('Set it up', setUp, 'primary')}
            {here.phase === 'used' && here.better?.is === 'here' && !problem && button('Load it now', setUp)}
            {here.phase === 'leaving' && button('Keep it', () => void press('POST', '/api/inside-t3/leaving', { leaving: false }), 'tertiary', undefined, true)}
            {here.phase === 'leaving' && !here.tells && !problem && button('Remove the files', () => void press('DELETE'))}
            {['ready', 'waiting', 'used'].includes(here.phase) && button('Take it away', () => void press('POST', '/api/inside-t3/leaving', { leaving: true }), 'tertiary')}
          </div>
        )}
      </div>

      {problem && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-5 py-3 text-[var(--u-urgent-ink)]">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 break-words [overflow-wrap:anywhere]">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {problem}
          </span>
          {button('Try again', failed ? load : here?.phase === 'leaving' ? () => void press('DELETE') : setUp, 'secondary', RefreshCw)}
        </div>
      )}

      {here?.getting && (
        <div className="px-5 pb-4">
          <div
            role="progressbar" aria-label={`Getting ${BRAND.name} for T3`} aria-valuemin={0} aria-valuemax={here.getting.of} aria-valuenow={here.getting.done}
            className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-subtle)]"
          >
            <div className="h-full rounded-full bg-[var(--brand)] motion-safe:transition-[width]" style={{ width: `${(100 * here.getting.done) / here.getting.of}%` }} />
          </div>
          <p className="mt-1.5 tabular-nums">{megabytes(here.getting.done)} of {megabytes(here.getting.of)} MB</p>
        </div>
      )}
      {here?.phase === 'ready' && <div className="px-5 pb-4 -mt-3"><Steps state={here} /></div>}
      {state && !here && <div className="px-5 pb-4 -mt-3"><OnAnotherComputer listing={state.listing} here={state.here} /></div>}
    </section>
  );
}
