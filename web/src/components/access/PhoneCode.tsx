import type { ReactNode } from 'react';
import { CheckCircle2, ExternalLink, QrCode as QrIcon, RefreshCw } from 'lucide-react';
import { BRAND, signInName, type PhoneAddressProblem, type PhoneCode as Code, type PhoneCodeResponse } from '@dusk/shared';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { CopyAction } from '@/components/rich/CopyAction';
import { Button } from '@/components/ui/button';
import { QrCode } from './QrCode';
import { TimeLeft, usePhoneCode } from './usePhoneCode';

const FRAME = 'size-37 shrink-0 overflow-hidden rounded-xl';
const ROW = 'flex flex-wrap items-start gap-x-4 gap-y-3';
const TEXT = 'min-w-0 flex-[1_1_10rem] space-y-2';
/** Easy to hit with a finger, and as high as the rest of the page's buttons with a mouse. */
const TOUCH = 'pointer-coarse:h-11';

const TAILSCALE = 'https://tailscale.com/download';

/** A code that signs a phone in when its camera reads it, or what is missing before one can work. */
export function PhoneCode() {
  const { shown, make, setUp, settingUp } = usePhoneCode();
  return (
    <div className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]" data-phone-code={shown.is}>
      {shown.is === 'loading' && (
        <div className={ROW} role="status" aria-label="Making a code">
          <SkeletonBone className={FRAME} />
          <div className={TEXT} aria-hidden>
            {['90%', '75%', '40%'].map((width) => <SkeletonBone key={width} className="h-3" style={{ width }} />)}
          </div>
        </div>
      )}
      {shown.is === 'ready' && <Ready code={shown.code} until={shown.until} />}
      {/* It is always there, so that a screen reader says what changes in it. */}
      <div role="status">
        {shown.is === 'used' && (
          <p className="flex items-center gap-2 text-[13.5px] leading-[20px] text-[var(--ink)]">
            <CheckCircle2 className="size-4 shrink-0 text-[var(--ok-ink)]" aria-hidden />
            {signInName(shown.usedBy)} is signed in.
          </p>
        )}
        {shown.is === 'over' && (
          <p>This code does not work any more. Each one works once and for ten minutes, and signing a phone out ends it too.</p>
        )}
        {shown.is === 'failed' && <p>{shown.message}</p>}
        {shown.is === 'missing' && <Missing {...shown.missing} ended={shown.ended} setUp={setUp} settingUp={settingUp} />}
      </div>
      {shown.is === 'used' && <Again label="Add another" onClick={make} />}
      {shown.is === 'over' && <Again label="New code" onClick={make} />}
      {(shown.is === 'failed' || shown.is === 'missing') && <Again label="Check again" onClick={make} disabled={settingUp} />}
    </div>
  );
}

function Again({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <Button
      type="button"
      variant="secondary"
      leadingIcon={label === 'Check again' ? RefreshCw : QrIcon}
      onClick={onClick}
      disabled={disabled}
      className={`mt-3 ${TOUCH}`}
    >
      {label}
    </Button>
  );
}

function Ready({ code, until }: { code: Code; until: number }) {
  const { protocol, hostname, host } = new URL(code.address);
  return (
    <>
      <div className={ROW}>
        <div className={`${FRAME} border border-[var(--hairline)]`}>
          <QrCode rows={code.qr} label={`A code that opens ${host} on a phone`} />
        </div>
        <div className={TEXT}>
          <p>Point your phone&apos;s camera at this code and press the link that shows.</p>
          {hostname.endsWith('.ts.net') && <p>The phone needs the Tailscale app, on and signed in to your account.</p>}
          <p className="text-[var(--ink-tertiary)] tabular-nums">
            Works once, for <TimeLeft until={until} />
          </p>
        </div>
      </div>
      <div className="mt-3 border-t border-[var(--hairline)] pt-2.5">
        Without a camera, open this address in the phone&apos;s browser:
        <Line text={code.address} />
        Then type this code:
        <Line text={code.typed} spaced />
      </div>
      {protocol === 'http:' && <p className="mt-2">Alerts reach a phone only over an address that starts with https.</p>}
    </>
  );
}

/** Something to copy or to type by hand. */
function Line({ text, spaced = false }: { text: string; spaced?: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1">
      <span className={`min-w-0 font-medium text-[var(--ink)] [overflow-wrap:anywhere] select-all ${spaced ? 'font-mono text-[14px] tracking-wide' : ''}`}>
        {text}
      </span>
      <CopyAction label="Copy" getText={() => text} />
    </span>
  );
}

const MISSING: Record<Exclude<PhoneAddressProblem, 'forward'>, ReactNode> = {
  tailscale: (
    <>
      <p>
        A phone needs a way to this computer that nobody else has. Tailscale makes one. Install it here and on the phone, and sign
        in to the same account on both.
      </p>
      <p>
        <a
          href={TAILSCALE}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-medium text-[var(--brand-ink)] pointer-coarse:min-h-11"
        >
          Get Tailscale <ExternalLink className="size-3" aria-hidden />
        </a>
      </p>
    </>
  ),
  connection: <p>Tailscale is on this computer, but it does not answer or is signed out. Open it there and sign in.</p>,
  private: (
    <p>
      Tailscale opens this {BRAND.name} to the whole internet. Run this command on the computer that runs {BRAND.name} to end that:
    </p>
  ),
};

type MissingProps = NonNullable<PhoneCodeResponse['missing']> & { ended?: boolean; setUp: () => void; settingUp: boolean };

function Missing({ problem, command, ...forward }: MissingProps) {
  return (
    <div className="space-y-2" data-phone-missing={problem}>
      {problem === 'forward' ? <Forward command={command ?? ''} {...forward} /> : (
        <>
          {MISSING[problem]}
          {command && <Line text={command} spaced />}
        </>
      )}
      <p className="text-[var(--ink-tertiary)]">
        Another https address works too. The README says how, under “Access from another machine”.
      </p>
    </div>
  );
}

/** Tailscale is ready, and one command away from leading a phone here. */
function Forward({ command, allowAt, ended, refused, setUp, settingUp }: Omit<MissingProps, 'problem' | 'command'> & { command: string }) {
  const again = <Button type="button" variant="secondary" loading={settingUp} onClick={setUp} className={TOUCH}>Set up the address</Button>;
  if (allowAt) {
    return (
      <>
        <p>Tailscale wants you to allow https first. Allow it on its page, {ended ? 'then set up the address here.' : 'and the code shows here.'}</p>
        <Button asChild trailingIcon={ExternalLink} className={TOUCH}>
          <a href={allowAt} target="_blank" rel="noreferrer">Open Tailscale&apos;s page</a>
        </Button>
        {ended && (
          <>
            {again}
            <Line text={command} spaced />
          </>
        )}
      </>
    );
  }
  if (refused !== undefined) {
    return (
      <>
        <p className="text-[var(--u-urgent-ink)] [overflow-wrap:anywhere]">
          Tailscale did not set the address up.{refused && ` It says: ${refused}`}
        </p>
        <p>Run this command on the computer that runs {BRAND.name}, then check again:</p>
        <Line text={command} spaced />
        {again}
      </>
    );
  }
  return (
    <>
      <p>Tailscale is ready, but no address of it leads to {BRAND.name} yet.</p>
      <Button type="button" loading={settingUp} onClick={setUp} className={TOUCH}>Set up the address</Button>
      <p>That runs this command on the computer that runs {BRAND.name}. You can also type it there yourself:</p>
      <Line text={command} spaced />
    </>
  );
}
