import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, Smartphone } from 'lucide-react';
import { BRAND, signInName, type AccessState, type SignIn } from '@dusk/shared';
import { useSignInChanges } from '@/components/access/usePhoneCode';
import { PhoneDialog } from '@/components/onboarding/PhoneReminder';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { accessApi, failedWords } from '@/lib/access-api';
import { formatLocalTime, localDateOffset } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';

const TOUCH = 'pointer-coarse:h-11';

/** The day only: the server notes the use of a sign-in once an hour, so an exact time would not be true. */
function lastUsed(iso: string): string {
  const day = localDateOffset(0, Date.parse(iso));
  if (day >= localDateOffset(0)) return 'today';
  if (day === localDateOffset(-1)) return 'yesterday';
  return `on ${formatLocalTime(iso).split(',')[0]}`;
}

/** One row of the list. Its button asks once before it does what it says. */
interface Row {
  id: string;
  name: string;
  /** The browser this page is open in. */
  current: boolean;
  says: string;
  /** What the person reads before they say yes. */
  warns: string;
  button: string;
  label?: string;
  no: string;
  yes: string;
  end: () => Promise<AccessState>;
}

const signInRow = (signIn: SignIn, tailscaleOpens: boolean): Row => {
  const { id, current, signedInAt, usedAt } = signIn;
  const name = signInName(signIn);
  return {
    id, name, current,
    says: `Signed in ${formatLocalTime(signedInAt)}. Last used ${lastUsed(usedAt)}.`,
    warns: current
      ? 'You sign out the browser you are using now. It may need a new code to get back in.'
      : `It gets no more alerts. As soon as it reaches ${BRAND.name} again, it drops everything it holds and asks for a code.${
          tailscaleOpens ? ' If it is lost, remove it in Tailscale too.' : ''}`,
    button: 'Sign out', label: `Sign out ${name}`, no: 'Keep it', yes: 'Sign it out',
    end: () => accessApi.signOut(id),
  };
};

const oldAlertsRow = (count: number): Row => ({
  id: 'old-alerts', name: 'Alerts from before the update', current: false,
  says: count === 1
    ? 'A browser that signed in before the update still gets alerts. Once it signs in again, this list shows it by name.'
    : `${count} browsers that signed in before the update still get alerts. Once one signs in again, this list shows it by name.`,
  warns: `${count === 1 ? 'It gets' : 'They get'} no more alerts until ${count === 1 ? 'it signs' : 'they sign'} in again.`,
  button: 'End these alerts', no: 'Keep them', yes: 'End them',
  end: accessApi.endOldAlerts,
});

/** The phones and browsers that are signed in, with a way to add one and to sign each of them out. */
export function SignedInSection() {
  const [state, setState] = useState<AccessState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The one the person is asked about, whether they said yes, and why that did not work. */
  const [asked, setAsked] = useState<{ id: string; sent: boolean; failed?: string } | null>(null);
  /** The newest question to the server. An answer to an older one shows a list that is no longer true. */
  const newest = useRef(0);

  const show = useCallback(async (answer: Promise<AccessState>) => {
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
  const load = useCallback(() => void show(accessApi.state()), [show]);
  useEffect(load, [load]);
  useSignInChanges(load);
  useAgainWhenBack(failed !== null, load);
  // A browser that signs in again takes its alerts along a moment later, and nothing tells this page.
  const showsOld = Boolean(state?.oldAlerts);
  useEffect(() => {
    if (!showsOld) return;
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [showsOld, load]);

  const end = async (row: Row) => {
    setAsked({ id: row.id, sent: true });
    const answer = row.end();
    try {
      await answer;
    } catch (err) {
      // The phone may be lost, so the question stays and says why, whatever the list is asked meanwhile.
      setAsked({ id: row.id, sent: false, failed: failedWords(err) });
      return;
    }
    await show(answer);
    setAsked(null);
    // This browser is signed out itself now. The next question to the server says what that means here.
    if (row.current) load();
  };

  return (
    <section
      aria-labelledby="signed-in-title"
      data-settings-signed-in
      className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 py-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2
            id="signed-in-title"
            className="text-[14px] leading-[20px] text-[var(--ink)]"
            style={{ fontVariationSettings: '"wght" 600' }}
          >
            Phones and browsers
          </h2>
          <p className="mt-0.5">
            The ones that are signed in to {BRAND.name}. Each stays signed in until you sign it out here, or until nobody has used
            it for 90 days.
          </p>
        </div>
        <Button
          type="button"
          size="compact"
          variant="secondary"
          leadingIcon={Smartphone}
          data-add-phone
          aria-haspopup="dialog"
          className={`shrink-0 ${TOUCH}`}
          onClick={() => setAdding(true)}
        >
          Add a phone
        </Button>
      </div>

      {failed && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-5 py-3 text-[var(--u-urgent-ink)]"
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            {failed}
          </span>
          <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} className={TOUCH} onClick={load}>
            Try again
          </Button>
        </div>
      )}

      {state && (
        <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
          {state.signIns.length === 0 && <li className="px-5 py-3.5">No phone or browser has signed in yet.</li>}
          {[
            ...state.signIns.map((signIn) => signInRow(signIn, state.tailscaleOpens)),
            ...(state.oldAlerts > 0 ? [oldAlertsRow(state.oldAlerts)] : []),
          ].map((row) => {
            const mine = asked?.id === row.id ? asked : null;
            return (
              <li key={row.id} data-sign-in-row className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-5 py-3.5">
                <div className="min-w-0 flex-[1_1_14rem]">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="text-[13.5px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 560' }}>
                      {row.name}
                    </h3>
                    {row.current && <ToneBadge>This one</ToneBadge>}
                  </div>
                  <p className="mt-0.5">{mine ? row.warns : row.says}</p>
                  {mine?.failed && <p role="alert" className="mt-1 text-[var(--u-urgent-ink)]">{mine.failed}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {mine ? (
                    <>
                      <Button type="button" size="compact" variant="ghost" className={TOUCH} disabled={mine.sent} onClick={() => setAsked(null)}>
                        {row.no}
                      </Button>
                      <Button
                        type="button"
                        size="compact"
                        variant="destructive"
                        // The library's own reds are too faint to read with the mouse on them, and in the dark.
                        className={`${TOUCH} text-red-800 dark:text-[var(--u-urgent-ink)]`}
                        loading={mine.sent}
                        disabled={mine.sent}
                        onClick={() => void end(row)}
                      >
                        {row.yes}
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="compact"
                      variant="tertiary"
                      className={TOUCH}
                      aria-label={row.label}
                      disabled={asked?.sent}
                      onClick={() => setAsked({ id: row.id, sent: false })}
                    >
                      {row.button}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
          {state.tailscaleOpens && (
            <li className="px-5 py-3.5">
              Devices of your own Tailscale account open {BRAND.name} without a code, and those are not listed here. Remove a lost
              one in Tailscale. Whoever signed in with a code stays signed in until you sign them out here, also after you take
              their Tailscale login off your list in workspaces.json.
            </li>
          )}
        </ul>
      )}

      {adding && <PhoneDialog onClose={() => setAdding(false)} />}
    </section>
  );
}
