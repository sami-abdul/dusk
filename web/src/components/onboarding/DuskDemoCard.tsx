import type { ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, ArrowRight, Check, Circle, EyeOff, Mic, RotateCcw } from 'lucide-react';
import { SignalMeter } from '@/components/SignalMeter';
import { spring } from '@/lib/springs';
import {
  completedCount,
  nextTask,
  SAMPLE_ASKS,
  SAMPLE_CARDS,
  SAMPLE_THREAD_COUNT,
  SAMPLE_TRANSCRIPT,
  type SampleCard,
  type SampleInboxAction,
  type SampleInboxState,
} from './sample-inbox';

const CONFETTI = ['#EE6018', '#F59E0B', '#8B5CF6', '#3F5F9A', '#2E8540', '#EE6018', '#F59E0B', '#8B5CF6', '#1F7A8C', '#D97706'];

const TASK_LABELS = [
  ['approve', 'Answer'],
  ['voice', 'Voice'],
  ['teach', 'Teach'],
] as const;

/** Answer · Voice · Teach, ticking off as the operator tries each one. */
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

/** The top of a card, as in the app: how urgent, which thread, and what kind of card it is. */
function CardHead({ card, pulse, dispatch }: { card: SampleCard; pulse?: boolean; dispatch: (a: SampleInboxAction) => void }) {
  return (
    <div className="onb-float-head">
      <span className="flex min-w-0 items-center gap-2.5">
        <SignalMeter level={card.level} pulse={pulse} />
        <span className="min-w-0">
          <span className="block truncate text-[13.5px] leading-[18px] font-semibold">{card.thread}</span>
          <span className="block text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            {card.kind} · Work · {card.age} ago
          </span>
        </span>
      </span>
      <button type="button" className="onb-link" data-demo-back onClick={() => dispatch({ type: 'back' })}>
        <ArrowLeft className="size-3" aria-hidden="true" />
        Back
      </button>
    </div>
  );
}

/** The agent's message that waits for an answer, marked as the app marks it. */
function Ask({ card, children }: { card: SampleCard; children?: ReactNode }) {
  return (
    <div className="onb-ask" data-tone={card.level}>
      <div className="onb-ask-from">
        <span className="onb-pill" data-tone={card.level}>
          Needs you
        </span>
        Agent
      </div>
      {card.said}
      {children}
    </div>
  );
}

/**
 * The sample inbox card: a list of three asks out of twelve threads, and one card each for
 * taking the defaults, replying by voice and teaching a rule. Each is built as a card in the app is.
 * Presentational: state comes from `useSampleInbox`.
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
  const left = SAMPLE_CARDS.length - completedCount(state);
  const [approve, voice, teach] = SAMPLE_CARDS;

  return (
    <div className="onb-float" data-demo-view={state.view}>
      <AnimatePresence mode="wait" initial={false}>
        {state.view === 'list' && (
          <motion.div key="list" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <span className="onb-float-serif">Needs you</span>
            <div className="onb-distill">
              <span className="onb-distill-dots" aria-hidden="true">
                {Array.from({ length: SAMPLE_THREAD_COUNT }, (_, i) => {
                  const card = SAMPLE_CARDS[[0, 4, 9].indexOf(i)];
                  return <span key={i} data-tone={card && !state.done[card.id] ? card.level : undefined} />;
                })}
              </span>
              <span>{`${left || 'None'} of ${SAMPLE_THREAD_COUNT} threads ${left > 1 ? 'need' : 'needs'} you`}</span>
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
                        <span>{card.thread}</span>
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
              <span className="onb-note">A sample. Nothing here is sent or saved.</span>
              {!left ? (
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
            <CardHead card={approve} pulse={!state.done.approve} dispatch={dispatch} />
            <Ask card={approve}>
              <ol className="onb-ask-list">
                {SAMPLE_ASKS.map(({ ask, safe }, i) => (
                  <li key={ask}>
                    <span className="onb-ask-number" data-done={state.done.approve || undefined} aria-hidden="true">
                      {state.done.approve ? <Check /> : i + 1}
                    </span>
                    <span>
                      <strong>{ask}</strong>
                      <span className="onb-ask-safe">Safe default: {safe}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </Ask>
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
            <CardHead card={voice} dispatch={dispatch} />
            <Ask card={voice} />
            {/* The reply has its room from the start, so nothing jumps when it comes. */}
            <div className="onb-bubble" data-side="out" data-demo-reply style={{ visibility: state.voicePhase === 'queued' ? 'visible' : 'hidden' }}>
              {SAMPLE_TRANSCRIPT}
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
                  'Writing it down'
                ) : state.voicePhase === 'queued' ? (
                  <>
                    <Check className="size-3.5 shrink-0 text-[var(--ok-ink)]" aria-hidden="true" /> This is a sample, so nothing was sent.
                  </>
                ) : touch ? (
                  'Tap the mic to talk'
                ) : (
                  'Hold Space to talk, or tap the mic'
                )}
              </div>
              <div className="onb-composer-bar">
                <button
                  type="button"
                  className="onb-btn"
                  data-size="xs"
                  data-variant={state.voicePhase === 'listening' ? 'ok' : 'glow'}
                  data-demo-mic
                  aria-pressed={state.voicePhase === 'listening'}
                  disabled={state.voicePhase === 'transcribing'}
                  onClick={() =>
                    state.voicePhase === 'listening' ? dispatch({ type: 'voice-stop' }) : dispatch({ type: 'voice-start', source: 'tap' })
                  }
                >
                  <Mic aria-hidden="true" />
                  {state.voicePhase === 'listening' ? 'Stop' : 'Speak'}
                </button>
                <button type="button" className="onb-btn" data-size="xs" onClick={() => dispatch({ type: 'open', view: 'teach' })}>
                  Next <ArrowRight aria-hidden="true" />
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {state.view === 'teach' && (
          <motion.div key="teach" initial={enter} animate={shown} exit={{ opacity: 0 }} transition={spring.moderate}>
            <CardHead card={teach} dispatch={dispatch} />
            <div className="onb-bubble mt-2.5" data-side="in">
              <span className="onb-bubble-meta">Agent</span>
              {teach.said}
            </div>
            <div className="onb-teach">
              {state.done.teach ? (
                <motion.p
                  role="status"
                  initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={spring.moderate}
                >
                  In your own inbox, updates like this stay hidden from now on. This is a sample, so no rule was saved.
                </motion.p>
              ) : (
                <>
                  <label htmlFor="onb-demo-rule" className="font-semibold">
                    Why didn&apos;t this need you?
                  </label>
                  <input
                    id="onb-demo-rule"
                    className="onb-input mt-1.5"
                    data-demo-rule
                    value={state.rule}
                    maxLength={160}
                    onChange={(e) => dispatch({ type: 'rule', text: e.target.value })}
                  />
                </>
              )}
            </div>
            <div className="onb-float-foot">
              <button
                type="button"
                className="onb-btn ml-auto"
                data-variant={state.done.teach ? 'ok' : 'glow'}
                data-demo-teach
                disabled={!state.rule.trim() || state.done.teach}
                onClick={() => dispatch({ type: 'teach' })}
              >
                {state.done.teach ? <Check aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                {state.done.teach ? 'Hidden' : 'Remember and hide'}
                {!touch && !state.done.teach && <Cap>↵</Cap>}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
