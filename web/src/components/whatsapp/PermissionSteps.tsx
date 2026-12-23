import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared/brand';
import type { FullDiskAccessHelp } from '@dusk/shared/whatsapp';
import { CommandToRun, StartByHand } from '@/components/restart/StartByHand';
import { copyText } from '@/components/rich/CopyAction';
import { Button } from '@/components/ui/button';
import { ConfirmDrawing, ListDrawing } from './mac-drawings';
import { useMoment } from './useMoment';
import type { WhatsAppControl } from './useWhatsApp';
import { afterRestartWords, COPY_KEYS, permissionSteps, type StepId, type StepWords } from './whatsapp-words';
import { Words } from './Words';

type Place = 'done' | 'current' | 'next';
const COPIED_MS = 1_600;
/** How long a look the person pressed for shows at least. */
export const LOOKING_MS = 700;

/** Giving macOS's permission, one thing to do at a time. The current step is open, and the others are one line each. */
export function PermissionSteps({ wa, help, here }: { wa: WhatsAppControl; help: FullDiskAccessHelp; here: boolean }) {
  const steps = permissionSteps(help, here);
  const at = Math.max(steps.findIndex((step) => step.id === wa.step), 0);

  const list = useRef<HTMLOListElement>(null);
  const shown = useRef(wa.step);
  useEffect(() => {
    if (shown.current === wa.step) return;
    shown.current = wa.step;
    const card = list.current?.querySelector<HTMLElement>('[aria-current="step"]');
    card?.scrollIntoView({ block: 'nearest' });
    card?.querySelector<HTMLElement>('[data-wa-go]')?.focus({ preventScroll: true });
  }, [wa.step]);

  return (
    <ol ref={list} role="list" className="wa-steps" data-whatsapp-fda>
      {steps.map((step, i) => {
        const place: Place = i < at ? 'done' : i === at ? 'current' : 'next';
        return (
          <li key={step.id} className="wa-step" data-whatsapp-step={step.id} data-state={place} aria-current={place === 'current' ? 'step' : undefined}>
            <span className="wa-num" aria-hidden="true">{place === 'done' ? <Check /> : i + 1}</span>
            <h4 className="wa-step-title">
              <span className="sr-only">{place === 'done' ? 'Done: ' : `Step ${i + 1} of ${steps.length}: `}</span>
              {step.title}
            </h4>
            {place === 'current' && (
              <div className="wa-step-text">
                {step.lines.map((line) => <p key={line}><Words>{line}</Words></p>)}
                {(step.id === 'copy' || (step.id === 'add' && !here)) && <code className="wa-path">{help.path}</code>}
              </div>
            )}
            {place === 'current' && step.id === 'add' && <ListDrawing program={help} mark="plus" />}
            {place === 'current' && step.id === 'confirm' && <ConfirmDrawing />}
            {place === 'current' && step.id === 'switch' && !help.unlisted && <ListDrawing program={help} mark="row" />}
            {step.id === 'back'
              ? place === 'current' && <BackHere wa={wa} help={help} button={step.button} />
              : place !== 'next' && <StepAction step={step} done={place === 'done'} next={steps[i + 1].id} wa={wa} help={help} here={here} />}
          </li>
        );
      })}
    </ol>
  );
}

/** The one button of a step. A done step keeps it, quieter, for when the person needs it again. */
function StepAction({
  step, done, next, wa, help, here,
}: {
  step: StepWords; done: boolean; next: StepId; wa: WhatsAppControl; help: FullDiskAccessHelp; here: boolean;
}) {
  const [copied, sayCopied] = useMoment(COPIED_MS);
  const [notCopied, setNotCopied] = useState(false);
  const look = {
    type: 'button' as const,
    size: 'compact' as const,
    variant: done ? ('ghost' as const) : ('primary' as const),
    'data-wa-go': true,
  };

  if (step.id === 'copy') {
    const press = async () => {
      if (notCopied && !done) return wa.goTo(next);
      const worked = await copyText(help.path);
      setNotCopied(!worked);
      if (worked) sayCopied();
      if (worked && !done) wa.goTo(next);
      // The path to copy by hand is only on the open card.
      if (!worked && done) wa.goTo(step.id);
    };
    return (
      <div className="wa-act">
        {notCopied && !done && (
          <p role="alert" className="wa-problem"><Words>{`Your browser did not copy it. Select the path, press **${COPY_KEYS}** and go on.`}</Words></p>
        )}
        <Button {...look} onClick={() => void press()}>
          {copied ? 'Copied' : done ? step.again : notCopied ? 'Go on' : step.button}
        </Button>
      </div>
    );
  }
  if (step.id === 'open' && here) {
    return (
      <div className="wa-act">
        <Button {...look} asChild trailingIcon={ExternalLink}>
          <a href={help.settingsUrl} onClick={() => !done && wa.goTo(next)}>{done ? step.again : step.button}</a>
        </Button>
      </div>
    );
  }
  const press = () => {
    if (done) return wa.goTo(step.id);
    wa.goTo(next);
    // What the person did may count at once.
    if (next === 'back') void wa.check();
  };
  return (
    <div className="wa-act">
      <Button {...look} onClick={press}>{done ? step.again : step.button}</Button>
    </div>
  );
}

/** The last step: Dusk looks by itself, and starts again when macOS keeps refusing it. */
function BackHere({ wa, help, button }: { wa: WhatsAppControl; help: FullDiskAccessHelp; button: string }) {
  const { restarting } = wa;
  const phase = restarting?.phase;
  const [pressed, sayPressed] = useMoment(LOOKING_MS);
  const looking = pressed || wa.busy === 'check';
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // While Dusk starts again the pressed button is gone, so the step itself takes the keyboard.
    if (phase === 'restarting') box.current?.focus({ preventScroll: true });
    // What stands here grows by itself. It stays in sight for a person who is at it.
    if (box.current?.contains(document.activeElement)) box.current.closest('li')?.scrollIntoView({ block: 'nearest' });
  }, [phase, wa.stillNo, wa.restartOffered]);
  const act = { ref: box, className: 'wa-act', tabIndex: -1 };
  const check = (
    <Button
      type="button"
      size="compact"
      variant={wa.restartOffered || phase ? 'secondary' : 'primary'}
      data-whatsapp-check
      data-wa-go={!wa.restartOffered || undefined}
      onClick={() => {
        sayPressed();
        void wa.check();
      }}
    >
      {button}
    </Button>
  );
  const restart = (label: string) => (
    <Button type="button" size="compact" variant="primary" data-whatsapp-restart data-wa-go onClick={wa.restart}>
      {label}
    </Button>
  );

  if (phase === 'restarting') {
    return (
      <div {...act} role="status">
        <p className="wa-live" data-on>{`Restarting ${BRAND.name}. This page stays open and goes on here by itself.`}</p>
      </div>
    );
  }
  if (restarting?.phase === 'away' || restarting?.phase === 'blocked') {
    return (
      <div {...act} role="status">
        <p>{restarting.phase === 'away' ? `${BRAND.name} has not come back yet.` : restarting.status.problem}</p>
        <StartByHand status={restarting.status} />
      </div>
    );
  }
  if (restarting?.phase === 'failed') {
    return (
      <div {...act}>
        <p role="alert">{`Could not restart ${BRAND.name}. ${restarting.problem}`}</p>
        {restart('Try again')}
      </div>
    );
  }
  if (restarting?.phase === 'back' && wa.stillNo) {
    return (
      <div {...act} role="status">
        <p className="wa-live" data-on={looking || undefined}>{looking ? 'Looking now' : `${BRAND.name} started again, and macOS still says no.`}</p>
        <p><Words>{afterRestartWords(help)}</Words></p>
        {help.kind === 'app' && <CommandToRun command={restarting.status.command} />}
        <span className="wa-buttons">
          {help.kind === 'program' && (
            <Button type="button" size="compact" variant="primary" onClick={() => wa.goTo('copy')}>Start with step 1</Button>
          )}
          {check}
        </span>
      </div>
    );
  }
  return (
    <div {...act}>
      <p className="wa-live" data-on role="status">
        {looking ? 'Looking now' : wa.stillNo ? `macOS still says no. Check that the switch of ${help.name} is on.` : 'Looking every few seconds'}
      </p>
      {wa.restartOffered && phase !== 'back' && (
        <p>{`Is the switch on? Then ${BRAND.name} has to start again before macOS lets it read. This page stays open and goes on here.`}</p>
      )}
      <span className="wa-buttons">
        {wa.restartOffered && phase !== 'back' && restart(`Restart ${BRAND.name}`)}
        {check}
      </span>
    </div>
  );
}
