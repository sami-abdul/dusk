import { MAINTENANCE_WORDS_MAX } from '@dusk/shared';
import { forwardRef, useImperativeHandle, useRef } from 'react';
import { X } from 'lucide-react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { toast } from '@/components/liquid-glass/glass-toast';
import { InputMessage } from '@/components/ui/input-message';
import { useFinger } from '@/hooks/useMediaQuery';
import { failedWords } from '@/lib/access-api';
import { aboutNothing, aboutOf, aboutShown, openedSince, say, stopAnswer, useMaintenanceChat, write } from '@/lib/maintenance-chat';
import { notifyNothingSent } from '@/lib/shortcut-guard';
import type { MaintenanceAbout } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ABOUT_ICON, ABOUT_KIND, AGENT, plainName } from './maintenance-words';

const spokenName = ({ name, exact }: MaintenanceAbout) => exact ? name : plainName(name);

/** What the words in the box are about. The cross takes it away. */
function AboutChip({ about, onOff }: { about: MaintenanceAbout; onOff: () => void }) {
  const Icon = ABOUT_ICON[about.kind];
  return (
    <span data-maintenance-about={about.kind} title={spokenName(about)} className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--surface)] pr-0.5 pl-2.5 text-[12px] leading-[16px] text-[var(--ink-secondary)] pointer-coarse:h-9">
      <Icon className="size-3.5 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />
      <span className="sr-only">{`About ${ABOUT_KIND[about.kind]} `}</span>
      <span className="truncate"><InlineMarkdown plainLinks exact={about.exact} text={about.name} /></span>
      <button
        type="button"
        aria-label={`Not about ${spokenName(about)}`}
        data-maintenance-about-off
        className="relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--ink-tertiary)] outline-none after:absolute after:-inset-1 hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:after:-inset-2.5"
        onClick={onOff}
      >
        <X className="size-3" strokeWidth={2.2} aria-hidden />
      </button>
    </span>
  );
}

/** The box at the foot of the chat. It names what the words are about, and what is typed stays when the chat closes. */
export const ChatBox = forwardRef<{ focus: () => void }, { reading: string | null; history: string[] }>(function ChatBox({ reading, history }, ref) {
  const touch = useFinger();
  const box = useRef<HTMLDivElement>(null);
  const text = useMaintenanceChat((chat) => chat.text);
  const about = useMaintenanceChat(aboutOf);
  const other = useMaintenanceChat(openedSince);
  const focus = () => {
    const field = box.current?.querySelector('textarea');
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(field.value.length, field.value.length);
  };
  useImperativeHandle(ref, () => ({ focus }), []);
  /** For a button that goes away with its press: the field has the focus then. A finger would bring up the keyboard with it. */
  const thenField = (press: () => void) => () => {
    press();
    if (!touch) focus();
  };
  const send = (words: string) => {
    if (words.length > MAINTENANCE_WORDS_MAX) {
      notifyNothingSent();
      toast.error('Too long to send', { description: `Shorten it to ${MAINTENANCE_WORDS_MAX.toLocaleString('en')} characters. It is kept in the box.` });
      return;
    }
    say(words);
  };
  const stop = () => {
    if (reading) stopAnswer(reading).catch((err: unknown) => toast.error('Not stopped', { description: failedWords(err) }));
  };
  return (
    <InputMessage
      ref={box}
      data-maintenance-box
      value={text}
      // Arrow up counts on in the messages of the chat before, and finds none there when another one was opened under the box
      onValueChange={(words: string | undefined) => { if (words !== undefined) write(words); }}
      onSend={send}
      // The button stops what is being read only while nothing is typed. Words go out at once, and are read next.
      status={reading && !text.trim() ? 'submitted' : 'ready'}
      onStop={thenField(stop)}
      // A phone's keyboard has no Shift and Return: there Return starts a new line, and the button sends.
      onKeyDownCapture={(event) => {
        if (touch && event.key === 'Enter' && !event.metaKey && !event.ctrlKey && event.target instanceof HTMLTextAreaElement) event.stopPropagation();
      }}
      placeholder="What should change?"
      minRows={1}
      maxRows={7}
      sendLabel="Send"
      history={history}
      textareaProps={{ 'aria-label': `Message to the ${AGENT.toLowerCase()}` }}
      leftSlot={
        <span className="flex min-w-0 items-center gap-1">
          {about && <AboutChip about={about} onOff={thenField(aboutNothing)} />}
          {other && (
            <button
              type="button"
              title={`Make it about ${spokenName(other)}`}
              data-maintenance-about-shown
              className={cn('relative min-w-0 cursor-pointer truncate rounded-full px-2 py-1 text-[12px] leading-[16px] text-[var(--brand-ink)] outline-none hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]', about && 'max-w-[45%]')}
              onClick={thenField(aboutShown)}
            >
              Use <InlineMarkdown plainLinks exact={other.exact} text={other.name} />
            </button>
          )}
        </span>
      }
    />
  );
});
