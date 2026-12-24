import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BRAND, isGitName } from '@dusk/shared';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight, Mic, MicOff, X } from 'lucide-react';
import {
  buildFallbackProviderCatalog, ModelEffortPicker, planWords, reconcileSelectionWithCatalog,
} from '@/components/composer/ModelEffortPicker';
import { usePlanRooms } from '@/components/composer/usePlanRooms';
import { toast } from '@/components/liquid-glass/glass-toast';
import { findTarget, HERE, projectOn, shownTarget, startPlaces, t3Plan, type StartPlace } from '@/components/new-thread/places';
import {
  EMPTY_FORM, finishStart, hasText, joined, newStartId, pendingStart, readDraft, readOutcomes, send, takeBack, writeDraft,
  type PendingStart, type ThreadForm,
} from '@/components/new-thread/starts';
import { useMachinePlans } from '@/components/new-thread/useMachinePlans';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { subscribeBlockedChunkReload } from '@/lib/chunk-recovery';
import { whyNoRecording } from '@/lib/dictation';
import { followGroups } from '@/lib/draft-store';
import { groupNamer } from '@/lib/groups';
import type { ModelEffortSelection, ProviderCatalogEntry } from '@/lib/pr11-types';
import { unreachable, useCanReach } from '@/lib/reach';
import { spring } from '@/lib/springs';
import { fieldTouchClass } from '@/lib/type-scale';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

/** The server takes no longer message. */
const MAX_MESSAGE = 12_000;

const LABEL = 'mb-1 block text-[12px] leading-[16px] font-medium text-[var(--ink-secondary)]';
const HINT = 'text-[12px] leading-[16px]';
const FIELD = cn(
  'h-9 w-full min-w-0 rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface-raised)] px-2.5 text-[13px] text-[var(--ink)] outline-none',
  'placeholder:text-[var(--ink-muted)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:opacity-60',
  fieldTouchClass
);

interface Shown {
  /** The filter the window was opened under, a group or `all`. Its text is kept under it. */
  scope: string;
  form: ThreadForm;
  pending: PendingStart | null;
  /** Why the last start made no thread. */
  refusal: string | null;
}

/** What an opening shows. A start that is not settled comes first, whatever group is in view, and never the text kept for that one. */
function opening(workspaceFilter: string): Shown {
  const pending = pendingStart();
  const scope = pending?.scope ?? workspaceFilter;
  return { scope, form: pending?.form ?? readDraft(scope) ?? EMPTY_FORM, pending, refusal: null };
}

/** A picked plan as the list has it now. T3 has the choice again when it is gone. */
function stillListed(picked: ModelEffortSelection | null, plans: ProviderCatalogEntry[]): ModelEffortSelection | null {
  if (!picked) return null;
  const { providerRemoved, providerId, model, effort, effortOptionId } = reconcileSelectionWithCatalog(plans, picked);
  return providerRemoved || !model ? null : { providerId, model, effort, effortOptionId };
}

/** Whether something has been going on for a second. A start takes a tenth of one, and words that flash past say nothing. */
function useLasts(going: boolean): boolean {
  const [lasts, setLasts] = useState(false);
  useEffect(() => {
    if (!going) return;
    const timer = setTimeout(() => setLasts(true), 1_000);
    return () => {
      clearTimeout(timer);
      setLasts(false);
    };
  }, [going]);
  return lasts;
}

function Labelled({ htmlFor, label, children }: { htmlFor: string; label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className={LABEL}>{label}</label>
      {children}
    </div>
  );
}

export function NewWorkstreamModal({
  open, onClose, snapshot, workspaceFilter, providerCatalog, onRefreshCatalog, onSnapshot,
}: {
  open: boolean;
  onClose: () => void;
  snapshot: DashboardSnapshot;
  workspaceFilter: string;
  /** The plans of this computer, for a thread that starts through its `t3` command. */
  providerCatalog?: ProviderCatalogEntry[];
  onRefreshCatalog?: (force?: boolean) => void;
  onSnapshot: (snap: DashboardSnapshot) => void;
}) {
  const [shown, setShown] = useState(() => opening(workspaceFilter));
  // The same for several changes in one go, and for an answer that comes later.
  const now = useRef(shown);
  const show = (next: Shown) => {
    now.current = next;
    setShown(next);
  };
  const latest = useRef({ open, onClose });
  latest.current = { open, onClose };
  const { scope, form, pending, refusal } = shown;
  const locked = pending !== null;

  const [more, setMore] = useState(false);
  const [updated, setUpdated] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const pressedBeside = useRef(false);
  useFocusTrap(open, dialogRef, { autoFocus: false });

  const listed = useRef<StartPlace[]>([]);
  const { projects, t3, contextVisibility } = snapshot;
  const places = useMemo(
    () => (listed.current = startPlaces({ projects, t3, contextVisibility }, listed.current)),
    [projects, t3, contextVisibility]
  );
  const target = shownTarget(places, form, scope, locked || hasText(form));
  const { place: found, project } = findTarget(places, target);
  const place = found ?? places.find(({ closed }) => !closed) ?? places[0] ?? null;

  // Without a connection to it, a thread on this computer starts through the `t3` command, with the plans that one knows.
  const environmentId = place?.projects.find((one) => one.environmentId)?.environmentId;
  const onMachine = useMachinePlans(open, environmentId);
  const live = environmentId ? onMachine.plans : providerCatalog?.length ? providerCatalog : null;
  const { subscriptions } = snapshot;
  const plans = useMemo(() => live ?? (environmentId ? [] : buildFallbackProviderCatalog(subscriptions)), [live, environmentId, subscriptions]);
  const picked = live ? stillListed(form.plan, live) : form.plan;
  const plan = picked ?? t3Plan(project, plans);
  const rooms = usePlanRooms(open, environmentId);
  const entry = plans.find(({ providerId }) => providerId === plan?.providerId);
  const room = entry ? planWords(entry, rooms) : null;

  const change = (part: Partial<ThreadForm>) => {
    const { scope, form } = now.current;
    // The project on the screen stays with the words typed for it, whatever T3 lists later.
    const next: ThreadForm = { ...form, ...shownTarget(places, form, scope, hasText(form)), ...part,
      startId: Object.keys(part).length ? undefined : form.startId };
    writeDraft(scope, next);
    show({ ...now.current, form: next, refusal: null });
  };

  function focusForm() {
    // On a phone the keyboard would cover the machine and the project before anybody saw them.
    const finger = window.matchMedia?.('(pointer: coarse)').matches;
    if (finger || now.current.pending) return dialogRef.current?.focus();
    const field = messageRef.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }

  // The words of a recording belong to the group it was spoken in, with what was picked there, wherever the
  // person has gone by the time they are written down.
  const recorded = useRef(new Map<string, ThreadForm>());
  const takeWords = (words: string, from = scope) => {
    const withWords = ({ message }: ThreadForm) => (message.trim() ? `${message} ${words}` : words);
    if (latest.current.open && now.current.scope === from && !now.current.pending) {
      change({ message: withWords(now.current.form) });
      setTimeout(focusForm, 30);
      return;
    }
    const kept = readDraft(from) ?? { ...(recorded.current.get(from) ?? now.current.form), title: '', message: '' };
    writeDraft(from, { ...kept, message: withWords(kept), startId: undefined });
    toast.info('What you said is kept for the new thread', { description: words.slice(0, 90) });
  };
  const sayNoWords = (why: string) => { toast.error('Voice note not captured', { description: why }); };
  const voice = useVoiceRecorder(takeWords, {
    place: `new-thread:${scope}`, targetKey: scope, onBackgroundTranscript: takeWords, onBackgroundError: sayNoWords,
  });
  const { error: noWords, clearError } = voice;
  // A closed window shows no reason, so one that comes then is told outside it.
  useEffect(() => {
    if (!noWords || latest.current.open) return;
    sayNoWords(noWords);
    clearError();
  }, [noWords, clearError]);
  const speaking = voice.recording || voice.transcribing;

  // Only an opening reads what is kept. The group in view may change behind an open window, such as by a notice.
  useLayoutEffect(() => {
    if (!open) return;
    // A start that was refused since the last news left its text where its group was before.
    followGroups(snapshot);
    const next = opening(workspaceFilter);
    show(next);
    const { title, useWorktree, worktreeRef, branchName } = next.form;
    setMore(Boolean(title || useWorktree || worktreeRef || branchName));
    setUpdated(false);
    return () => {
      // Also when the page takes the window away. What comes after that is kept for the next one.
      latest.current.open = false;
      // The words so far are written down, for the project that was picked last where they were said.
      recorded.current.set(now.current.scope, now.current.form);
      voice.stop();
      voice.clearError();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) focusForm();
  }, [open, locked]);

  useEffect(() => readOutcomes((outcome) => {
    if (!latest.current.open) return false;
    if (outcome.kind === 'started') latest.current.onClose();
    else if (outcome.kind === 'refused') show({ ...now.current, form: outcome.form, pending: null, refusal: outcome.why });
    else show({ ...now.current, pending: outcome.start });
    return true;
  }), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      latest.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    const leave = subscribeBlockedChunkReload(() => setUpdated(hasText(now.current.form)));
    return () => {
      window.removeEventListener('keydown', onKey);
      leave();
    };
  }, [open]);

  // A start that is out keeps what it went out with, whatever T3 is set to since.
  const inWorktree = pending?.inWorktree ?? form.useWorktree ?? project?.worktree ?? false;
  const badName = inWorktree && [form.worktreeRef, form.branchName].map((name) => name.trim()).find((name) => name && !isGitName(name));
  const over = form.message.trim().length - MAX_MESSAGE;
  const gone = Boolean(target.projectId) && !project;
  const canReach = useCanReach();
  const problem = !canReach ? `${unreachable()} Your text stays here until ${BRAND.name} answers again.`
    : !place ? 'No machine is connected. Connect one in Settings, Connections.'
    : place.closed ? place.closed.line
    : gone ? 'That project is not in the list any more. Pick another one.'
    : !project && hasText(form) ? 'Pick a project.'
    : over > 0 ? `The message is ${over.toLocaleString()} ${over === 1 ? 'character' : 'characters'} too long. Shorten it before you start.`
    : badName ? `A branch cannot be named “${badName}”. Use letters, digits and . _ / - only.`
    : null;
  const canStart = Boolean(!locked && project && !problem && form.message.trim() && !speaking);
  const waitsLong = useLasts(Boolean(pending?.running));

  const start = () => {
    if (!canStart || !place || !project || now.current.pending) return;
    const { startId, ...asked } = form;
    const sent: PendingStart = {
      id: startId ?? newStartId(), scope, environmentId: project.environmentId, running: true, further: startId !== undefined,
      project: project.title, machine: place.id === HERE ? null : place.name, inWorktree,
      form: {
        ...asked, machineId: place.id, projectId: project.id, title: form.title.trim(), message: form.message.trim(), plan: picked,
        worktreeRef: form.worktreeRef.trim(), branchName: form.branchName.trim(),
      },
    };
    show({ ...now.current, form: sent.form, pending: sent, refusal: null });
    void send(sent, onSnapshot);
  };

  const tryAgain = () => {
    if (!now.current.pending || now.current.pending.running) return;
    const sent: PendingStart = { ...now.current.pending, running: true };
    show({ ...now.current, pending: sent });
    void send(sent, onSnapshot, true);
  };

  /** Empties the title and the message. The project, the plan and the branch stay as picked. */
  const clearText = () => {
    const { scope, form: cleared } = now.current;
    change({ title: '', message: '' });
    focusForm();
    toast.info('Text cleared', {
      action: {
        label: 'Undo',
        onAction: () => {
          // What was typed since stays below it. Text that is on its way to T3 is not unsent, so it is left out.
          const onScreen = latest.current.open && now.current.scope === scope && !now.current.pending;
          const since = onScreen ? now.current.form : pendingStart()?.scope === scope ? null : readDraft(scope);
          const both: ThreadForm = { ...(since ?? cleared), ...joined(cleared, since), startId: undefined };
          writeDraft(scope, both);
          if (onScreen) show({ ...now.current, form: both, refusal: null });
        },
      },
    });
  };

  const groupOf = useMemo(() => groupNamer(snapshot), [snapshot]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.fast.exit }}
          transition={spring.fast}
          // A drag that marks text may end beside the window. That is no press beside it.
          onPointerDown={(e) => { pressedBeside.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (pressedBeside.current && e.target === e.currentTarget) onClose(); }}
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/30 [--gap:12px] pt-[max(var(--gap),var(--edge-top,env(safe-area-inset-top)))] pr-[max(var(--gap),env(safe-area-inset-right))] pb-[max(var(--gap),env(safe-area-inset-bottom))] pl-[max(var(--gap),env(safe-area-inset-left))] backdrop-blur-[2px] sm:[--gap:16px]"
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="nw-heading"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 4, transition: spring.fast.exit }}
            transition={spring.moderate}
            className="my-auto w-full max-w-xl rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] shadow-2xl outline-none"
          >
            <div className="flex items-center justify-between border-b border-[var(--hairline)] py-3 pr-3 pl-5">
              <h2 id="nw-heading" className="text-[15px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
                Start a new thread
              </h2>
              <Button type="button" variant="ghost" size="icon-compact" aria-label="Close" onClick={onClose}>
                <X />
              </Button>
            </div>

            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                start();
              }}
            >
              <fieldset disabled={locked} className="min-w-0 space-y-4 px-5 py-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {places.length > 1 && (
                    <Labelled htmlFor="nw-machine" label="Machine">
                      <select
                        id="nw-machine"
                        value={place?.id}
                        onChange={(e) => {
                          const next = places.find(({ id }) => id === e.target.value);
                          // Another machine has other plans.
                          if (next) change({ machineId: next.id, projectId: projectOn(next, project?.title), plan: null });
                        }}
                        className={FIELD}
                      >
                        {places.map(({ id, name, closed }) => (
                          <option key={id} value={id} disabled={closed !== null}>{closed ? `${name} · ${closed.state}` : name}</option>
                        ))}
                      </select>
                    </Labelled>
                  )}
                  <Labelled htmlFor="nw-project" label="Project">
                    <select
                      id="nw-project"
                      value={project || pending ? target.projectId : ''}
                      onChange={(e) => change({ machineId: place?.id ?? '', projectId: e.target.value })}
                      className={FIELD}
                    >
                      {!project && (pending
                        ? <option value={target.projectId}>{pending.project}</option>
                        : <option value="" disabled>Pick a project</option>)}
                      {place?.projects.map((one) => {
                        const group = groupOf(one);
                        return <option key={one.id} value={one.id}>{group ? `${one.title} (${group})` : one.title}</option>;
                      })}
                    </select>
                  </Labelled>
                  <div className={cn('min-w-0', places.length > 1 && 'sm:col-span-2')}>
                    <span className={LABEL}>Plan</span>
                    <ModelEffortPicker
                      entries={plans}
                      providerId={plan?.providerId ?? ''}
                      model={plan?.model ?? ''}
                      effort={plan?.effort ?? null}
                      triggerVariant="field"
                      side="bottom"
                      align="end"
                      disabled={locked}
                      rooms={rooms}
                      reading={Boolean(environmentId) && !live}
                      onRefreshCatalog={() => (environmentId ? onMachine.read() : onRefreshCatalog?.(false))}
                      t3Default={{ picked: !picked, onPick: () => change({ plan: null }) }}
                      onSelect={(next) => change({ plan: next })}
                    />
                    {room?.tone === 'none' && !locked && (
                      <p data-plan-cannot className={cn(HINT, 'mt-1.5 text-[var(--u-high-ink)]')}>{room.full}. Pick another plan.</p>
                    )}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex min-h-7 items-center justify-between gap-2">
                    <label htmlFor="nw-message" className={cn(LABEL, 'mb-0')}>First message</label>
                    <div className="flex items-center gap-1">
                      {hasText(form) && !locked && (
                        <Button type="button" variant="ghost" size="compact" data-clear-text onClick={clearText}>
                          Clear text
                        </Button>
                      )}
                      {snapshot.voiceStatus.available && whyNoRecording() === null && (
                        <Button
                          type="button"
                          variant={voice.recording ? 'destructive' : 'ghost'}
                          size="compact"
                          leadingIcon={voice.recording ? MicOff : Mic}
                          disabled={voice.transcribing}
                          onClick={() => {
                            if (voice.recording) return voice.stop();
                            // The words belong to the project on the screen, as typed ones do.
                            change({});
                            void voice.start();
                          }}
                        >
                          {voice.transcribing ? 'Writing it down…' : voice.recording ? 'Stop' : 'Dictate'}
                        </Button>
                      )}
                    </div>
                  </div>
                  <textarea
                    id="nw-message"
                    ref={messageRef}
                    rows={6}
                    value={form.message}
                    aria-invalid={over > 0 || undefined}
                    onChange={(e) => change({ message: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      start();
                    }}
                    placeholder="Say what the agent should do."
                    className={cn(FIELD, 'h-auto min-h-28 resize-y py-2.5 text-[14px] leading-[21px]')}
                  />
                  {voice.transcribing && (
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <p role="status" className={cn(HINT, 'text-[var(--ink-secondary)]')}>
                        {voice.waiting && `Your recording waits until ${BRAND.name} answers. `}The thread can start once it is written down.
                      </p>
                      <Button type="button" variant="ghost" size="compact" className="shrink-0" onClick={voice.cancel}>Discard recording</Button>
                    </div>
                  )}
                  {voice.error && <p role="alert" className={cn(HINT, 'mt-1 text-[var(--u-urgent-ink)]')}>{voice.error}</p>}
                </div>

                <details className="group" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
                  <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-lg text-[13px] text-[var(--ink)] outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                    <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--ink-tertiary)] group-open:rotate-90 motion-safe:transition-transform" />
                    More options
                    <span className="text-[12px] text-[var(--ink-tertiary)] group-open:hidden">
                      {inWorktree ? 'In a new worktree' : "In the project's folder"}
                    </span>
                  </summary>
                  <div className="space-y-3 pt-2">
                    <Labelled htmlFor="nw-title" label="Title">
                      <input
                        id="nw-title"
                        type="text"
                        maxLength={160}
                        value={form.title}
                        onChange={(e) => change({ title: e.target.value })}
                        placeholder="T3 picks one from your message"
                        className={FIELD}
                      />
                    </Labelled>
                    <label className="flex cursor-pointer items-start gap-2.5 py-1 pointer-coarse:py-2.5">
                      <input
                        id="nw-in-worktree"
                        type="checkbox"
                        checked={inWorktree}
                        onChange={(e) => change({ useWorktree: e.target.checked })}
                        className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]"
                      />
                      <span className="min-w-0">
                        <span className="block text-[13px] leading-[20px] text-[var(--ink)]">Work in a new worktree</span>
                        <span className={cn(HINT, 'block text-[var(--ink-tertiary)]')}>
                          The agent gets its own copy of the project, so it does not touch your files.
                        </span>
                      </span>
                    </label>
                    {inWorktree && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Labelled htmlFor="nw-worktree" label="Start from">
                          <input
                            id="nw-worktree"
                            type="text"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            value={form.worktreeRef}
                            onChange={(e) => change({ worktreeRef: e.target.value })}
                            placeholder="The branch the project is on"
                            className={FIELD}
                          />
                        </Labelled>
                        <Labelled htmlFor="nw-branch" label="Name of the new branch">
                          <input
                            id="nw-branch"
                            type="text"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            value={form.branchName}
                            onChange={(e) => change({ branchName: e.target.value })}
                            placeholder="T3 picks one"
                            className={FIELD}
                          />
                        </Labelled>
                      </div>
                    )}
                  </div>
                </details>
              </fieldset>

              <div className="space-y-3 px-5 pb-4 empty:hidden">
                {problem && !(locked && canReach) && (
                  <p role="status" data-start-problem={gone ? 'gone' : 'other'} className={cn(HINT, 'text-[var(--u-high-ink)]')}>{problem}</p>
                )}
                {!locked && !problem && refusal && (
                  <p role="alert" data-start-refused className={cn(HINT, 'text-[var(--u-urgent-ink)]')}>{refusal}</p>
                )}
                {pending?.running && waitsLong && (
                  <p role="status" data-pending-launch className={cn(HINT, 'text-[var(--ink-secondary)]')}>
                    {pending.machine ? `Starting it on ${pending.machine}.` : 'Starting it.'} You can close this window, a notice tells you when it runs.
                  </p>
                )}
                {pending && !pending.running && (
                  <Banner status="warning" size="compact" data-uncertain-launch>
                    <BannerTitle>It is not known whether the thread started</BannerTitle>
                    <BannerDescription>
                      {pending.why ?? 'This page was loaded again before the answer came.'}{' '}
                      {pending.environmentId
                        ? 'Trying again never starts a second thread. If you change the message, the first one may run too.'
                        : pending.twice ? 'Look in T3 whether the thread is there.'
                        : 'Look in T3 first. If the thread is not there, try again.'}
                    </BannerDescription>
                    <BannerActions>
                      {!pending.twice && (
                        <BannerAction variant="primary" data-retry-launch disabled={!canReach} onClick={tryAgain}>
                          Try again
                        </BannerAction>
                      )}
                      {!pending.environmentId && (
                        <BannerAction
                          data-start-is-there
                          onClick={() => {
                            finishStart(pending);
                            onClose();
                          }}
                        >
                          It is there
                        </BannerAction>
                      )}
                      <BannerAction
                        variant="ghost"
                        data-discard-uncertain-launch
                        onClick={() => show({ ...now.current, form: takeBack(pending, true), pending: null })}
                      >
                        Change the message
                      </BannerAction>
                    </BannerActions>
                  </Banner>
                )}
                {updated && (
                  <Banner status="info" size="compact" data-chunk-reload-notice>
                    <BannerTitle>{BRAND.name} was updated</BannerTitle>
                    <BannerDescription>Your text stays when you reload.</BannerDescription>
                    <BannerActions>
                      <BannerAction data-chunk-reload onClick={() => window.location.reload()}>Reload</BannerAction>
                      <BannerAction variant="ghost" onClick={() => setUpdated(false)}>Later</BannerAction>
                    </BannerActions>
                  </Banner>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-[var(--hairline)] px-5 py-3">
                <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
                <Button type="submit" loading={Boolean(pending?.running)} disabled={!canStart}>Start thread</Button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
