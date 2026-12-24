import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, ArrowRight, Check, Circle, EyeOff, Mic, RotateCcw } from 'lucide-react';
import { SignalMeter } from '@/components/SignalMeter';
import { spring } from '@/lib/springs';
import {
  completedCount,
  nextTask,
  SAMPLE_CARDS,
  SAMPLE_DRAFT,
  SAMPLE_INCOMING,
  SAMPLE_QUESTION,
  SAMPLE_THREAD_COUNT,
  SIMILAR_NOISE,
  type SampleInboxAction,
  type SampleInboxState,
} from './sample-inbox';

const CONFETTI = ['#EE6018', '#F59E0B', '#8B5CF6', '#3F5F9A', '#2E8540', '#EE6018', '#F59E0B', '#8B5CF6', '#1F7A8C', '#D97706'];

const TASK_LABELS = [
  ['approve', 'Approve'],
  ['voice', 'Voice'],
  ['teach', 'Teach'],
] as const;

/** Approve · Voice · Teach, ticking off as the operator tries each one. */
export function SampleProgress({ state }: { state: SampleInboxState }) {
  const count = completedCount(state);
  return (
    <div className="onb-progress" data-demo-progress={count} aria-label={`${count} of 3 tried`}>
      {TASK_LABELS.map(([id, label], i) => (
        <span key={id} className="inline-flex items-center gap-1.5">
          {i > 0 && <span aria-hidden="true">·</span>}
          <span className="onb-progress-item" data-done={state.done[id] || undefined}>
            {state.done[id] ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
            {label}
          </span>
        </span>
      ))}
      <span className="onb-progress-count">{count}/3</span>
    </div>
  );
}

function Cap({ children }: { children: string }) {
  return (
    <kbd className="onb-cap" aria-hidden="true">
      {children}
    </kbd>
  );
}

export function Led({ tone, label, value, sub, on }: { tone: 'emerald' | 'coral' | 'sky'; label: string; value: string; sub: string; on: number }) {
  return (
    <div className="onb-led" data-tone={tone}>
      <div className="onb-led-label">{label}</div>
      <div className="onb-led-num">{value}</div>
      <div className="onb-led-sub">{sub}</div>
      <div className="onb-led-bars" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} data-on={i < on || undefined} />
        ))}
      </div>
    </div>
  );
}

function Confetti({ burst }: { burst: number }) {
  return (
    <span className="onb-confetti" aria-hidden="true">
      {CONFETTI.map((color, i) => {
        const angle = (i / CONFETTI.length) * Math.PI * 2;
        const distance = 46 + (i % 3) * 14;
        return (
          <motion.span
            key={`${burst}-${i}`}
            style={{ backgroundColor: color }}
            initial={{ x: 0, y: 0, scale: 0.4, opacity: 1, rotate: 0 }}
            animate={{
              x: Math.cos(angle) * distance,
              y: Math.sin(angle) * distance - 10,
              scale: 1,
              opacity: 0,
              rotate: 160 + i * 20,
            }}
            transition={{ type: 'spring', duration: 0.9, bounce: 0.25 }}
          />
        );
      })}
    </span>
  );
}

function BackToQueue({ dispatch }: { dispatch: (a: SampleInboxAction) => void }) {
  return (
    <button type="button" className="onb-link" data-demo-back onClick={() => dispatch({ type: 'back' })}>
      <ArrowLeft className="size-3" aria-hidden="true" />
      Queue
    </button>
  );
}

/**
 * The sample inbox card: a queue of three asks distilled from twelve threads, and one card each
 * for approving, replying by voice and teaching a rule. Presentational: state comes from
 * `useSampleInbox`.
 */
export function DuskDemoCard({
  state,
  dispatch,
  touch = false,
}: {
  state: SampleInboxState;
  dispatch: (action: SampleInboxAction) => void;
  touch?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const enter = reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.985 };
  const shown = { opacity: 1, y: 0, scale: 1 };
  const done = completedCount(state);
  const hiddenCount = state.done.teach ? 1 + SIMILAR_NOISE : 0;

  return (
    <div className="onb-float" data-demo-view={state.view}>
      <AnimatePresence mode="wait" initial={false}>
        {state.view === 'list' && (
          <motion.div key="list" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <div className="onb-float-head">
              <span className="onb-float-serif">Needs you</span>
              <span className="onb-pill" data-tone="brand">
                {SAMPLE_THREAD_COUNT} running · {3 - done} open
              </span>
            </div>
            <div className="onb-distill" aria-label={`${SAMPLE_THREAD_COUNT} threads, 3 need you`}>
              <span className="onb-distill-dots" aria-hidden="true">
                {Array.from({ length: SAMPLE_THREAD_COUNT }, (_, i) => {
                  const tone = i === 0 ? 'urgent' : i === 4 ? 'high' : i === 9 ? 'low' : undefined;
                  const hidden = state.done.teach && (i === 9 || (i >= 5 && i < 5 + SIMILAR_NOISE));
                  return <span key={i} data-tone={tone} style={{ opacity: hidden ? 0.25 : 1 }} />;
                })}
              </span>
              <span>{hiddenCount ? `${hiddenCount} noisy updates hidden` : 'Distilled from 12 threads'}</span>
            </div>
            <div className="onb-queue" role="list">
              {SAMPLE_CARDS.map((card, index) => (
                <div role="listitem" key={card.id}>
                  <button
                    type="button"
                    className="onb-row"
                    data-demo-card={card.id}
                    data-wash={card.level === 'urgent' ? 'urgent' : undefined}
                    data-selected={state.selected === index || undefined}
                    data-done={state.done[card.id] || undefined}
                    onClick={() => dispatch({ type: 'open', view: card.id })}
                  >
                    <SignalMeter level={card.level} pulse={card.level === 'urgent' && !state.done.approve} className="mt-[3px]" />
                    <span className="onb-row-body">
                      <span className="onb-row-top">
                        <span>{card.workspace}</span>
                        <span className="onb-row-time">{card.age}</span>
                      </span>
                      <span className="onb-row-title" style={{ display: 'block' }}>
                        {card.title}
                      </span>
                      <span className="onb-row-tags">
                        <span className="onb-pill" data-tone={state.done[card.id] ? 'ok' : card.level === 'urgent' ? 'urgent' : card.level === 'high' ? 'high' : undefined}>
                          {state.done[card.id] && <Check aria-hidden="true" />}
                          {state.done[card.id] ? card.doneTag : card.tag}
                        </span>
                      </span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
            <div className="onb-float-foot">
              <span className="onb-note">Nothing here gets sent</span>
              {done === 3 ? (
                <button type="button" className="onb-btn" data-size="xs" data-demo-reset onClick={() => dispatch({ type: 'reset' })}>
                  <RotateCcw aria-hidden="true" /> Start over
                </button>
              ) : (
                <button
                  type="button"
                  className="onb-btn"
                  data-variant="glow"
                  data-demo-open-next
                  onClick={() => dispatch({ type: 'open', view: nextTask(state) })}
                >
                  Open next ask {!touch && <Cap>↵</Cap>}
                </button>
              )}
            </div>
          </motion.div>
        )}

        {state.view === 'approve' && (
          <motion.div key="approve" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <div className="onb-float-head">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                <SignalMeter level="urgent" pulse={!state.done.approve} /> Payments API
              </span>
              <BackToQueue dispatch={dispatch} />
            </div>
            <div className="mt-1.5 text-[14.5px] font-semibold leading-snug">{SAMPLE_QUESTION}</div>
            <div className="onb-led-strip">
              <Led tone="emerald" label="Tests" value="238" sub="All green" on={4} />
              <Led tone="coral" label="Questions" value={state.done.approve ? '3/3' : '2/3'} sub="Safe defaults" on={state.done.approve ? 4 : 3} />
              <Led tone="sky" label="Risk" value="Low" sub="Reversible" on={1} />
            </div>
            <div className="onb-float-foot">
              <button type="button" className="onb-btn" data-size="xs" onClick={() => dispatch({ type: 'open', view: 'voice' })}>
                Try voice <ArrowRight aria-hidden="true" />
              </button>
              <span className="relative inline-flex">
                <motion.button
                  type="button"
                  className="onb-btn"
                  data-variant={state.done.approve ? 'ok' : 'glow'}
                  data-demo-approve
                  aria-pressed={state.done.approve}
                  onClick={() => dispatch({ type: 'approve' })}
                  animate={state.done.approve && !reduceMotion ? { scale: [1, 1.08, 1] } : { scale: 1 }}
                  transition={{ type: 'spring', duration: 0.45, bounce: 0.5 }}
                >
                  {state.done.approve ? (
                    <>
                      <Check aria-hidden="true" /> Answered
                    </>
                  ) : (
                    <>
                      Take all defaults {!touch && <Cap>↵</Cap>}
                    </>
                  )}
                </motion.button>
                {state.celebrate > 0 && !reduceMotion && <Confetti burst={state.celebrate} />}
              </span>
            </div>
          </motion.div>
        )}

        {state.view === 'voice' && (
          <motion.div key="voice" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <div className="onb-float-head mb-1.5">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                <SignalMeter level="high" /> Mobile Checkout
              </span>
              <BackToQueue dispatch={dispatch} />
            </div>
            <div className="onb-bubble" data-side="in">
              <span className="onb-bubble-meta">QA lead · Slack</span>
              {SAMPLE_INCOMING}
            </div>
            <div className="onb-bubble" data-side="out">
              <span className="onb-bubble-meta">{state.voicePhase === 'queued' ? 'You · queued' : 'Agent draft'}</span>
              {state.voicePhase === 'queued' ? state.transcript : SAMPLE_DRAFT}
            </div>
            <div className="onb-composer">
              <div className="onb-composer-text" data-placeholder={state.voicePhase === 'idle' || undefined} aria-live="polite">
                {state.voicePhase === 'listening' ? (
                  <>
                    <span className="onb-wave" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    Listening
                  </>
                ) : state.voicePhase === 'transcribing' ? (
                  'Transcribing'
                ) : state.voicePhase === 'queued' ? (
                  <>
                    <Check className="size-3.5 text-[var(--ok-ink)]" aria-hidden="true" /> Reply queued. Nothing was sent.
                  </>
                ) : touch ? (
                  'Tap the mic to talk'
                ) : (
                  'Hold Space to talk, or tap the mic'
                )}
              </div>
              <div className="onb-composer-bar">
                <span className="onb-model-pill">
                  <span className="onb-avatar" style={{ background: '#3F5F9A' }} aria-hidden="true">
                    AG
                  </span>
                  Agent · Medium
                </span>
                <span className="flex gap-1.5">
                  <button
                    type="button"
                    className="onb-btn"
                    data-size="xs"
                    data-variant={state.voicePhase === 'listening' ? 'ok' : 'glow'}
                    data-demo-mic
                    aria-pressed={state.voicePhase === 'listening'}
                    disabled={state.voicePhase === 'transcribing'}
                    onClick={() =>
                      state.voicePhase === 'listening'
                        ? dispatch({ type: 'voice-stop' })
                        : dispatch({ type: 'voice-start', source: 'tap' })
                    }
                  >
                    <Mic aria-hidden="true" />
                    {state.voicePhase === 'listening' ? 'Stop' : 'Speak'}
                  </button>
                  <button type="button" className="onb-btn" data-size="xs" onClick={() => dispatch({ type: 'open', view: 'teach' })}>
                    Next <ArrowRight aria-hidden="true" />
                  </button>
                </span>
              </div>
            </div>
          </motion.div>
        )}

        {state.view === 'teach' && (
          <motion.div key="teach" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <div className="onb-float-head mb-1.5">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-secondary)]">
                <SignalMeter level="low" /> Nightly CI digest
              </span>
              <BackToQueue dispatch={dispatch} />
            </div>
            <div className="onb-teach">
              <label htmlFor="onb-demo-rule" className="font-semibold">
                Why didn&apos;t this need you?
              </label>
              <input
                id="onb-demo-rule"
                className="onb-input mt-1.5"
                data-demo-rule
                value={state.rule}
                maxLength={160}
                disabled={state.done.teach}
                onChange={(e) => dispatch({ type: 'rule', text: e.target.value })}
              />
              {state.done.teach && (
                <motion.p
                  className="onb-status mt-2"
                  data-tone="ok"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={spring.moderate}
                >
                  <Check aria-hidden="true" /> Hidden. {SIMILAR_NOISE} similar updates stay quiet from now on.
                </motion.p>
              )}
            </div>
            <div className="onb-dock">
              <button type="button" className="onb-dock-btn" data-demo-dock-back onClick={() => dispatch({ type: 'back' })}>
                <ArrowLeft aria-hidden="true" /> Queue
              </button>
              <button
                type="button"
                className="onb-dock-btn"
                data-demo-teach
                data-active={!state.done.teach || undefined}
                data-ok={state.done.teach || undefined}
                disabled={!state.rule.trim() || state.done.teach}
                onClick={() => dispatch({ type: 'teach' })}
              >
                {state.done.teach ? <Check aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                {state.done.teach ? 'Rule saved' : 'Hide and remember'}
                {!touch && !state.done.teach && <Cap>↵</Cap>}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
