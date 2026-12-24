import { BRAND } from '@dusk/shared';
import { CommandToRun } from '@/components/restart/StartByHand';
import { ToneBadge } from '@/components/ToneBadge';
import { noRecordingWords, whyNoRecording } from '@/lib/dictation';
import type { DashboardSnapshot } from '@/lib/types';

/** The command in `docs/features.md` under "Dictation". */
export const PREPARE_DICTATION = 'uv run --project voice voice/transcribe.py --prepare';

/** Whether answers can be spoken, and how to set that up when they cannot. */
export function VoiceSection({ available }: Pick<DashboardSnapshot['voiceStatus'], 'available'>) {
  const here = available && whyNoRecording() === null;
  return (
    <section
      aria-labelledby="voice-title"
      data-settings-voice
      className="flex items-start justify-between gap-4 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-4"
    >
      <div className="min-w-0">
        <h2 id="voice-title" className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          Speak your answers
        </h2>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          {available ? (
            <>
              Press the microphone beside an answer and speak. The computer {BRAND.name} runs on writes the words down.
              Your voice goes to no other company.
              {!here && <span data-voice-needs className="mt-1 block text-[var(--ink)]">{noRecordingWords()}</span>}
            </>
          ) : (
            <>
              To set this up, install{' '}
              <a
                href="https://docs.astral.sh/uv/getting-started/installation/" target="_blank" rel="noopener noreferrer"
                className="font-mono text-[12px] text-[var(--ink)] underline underline-offset-2"
              >
                uv
              </a>{' '}
              on the computer {BRAND.name} runs on. Then run this there, in {BRAND.name}'s folder. It says when you can
              speak, and needs no restart.
            </>
          )}
        </p>
        {!available && (
          <div className="mt-2 flex flex-col items-start gap-1 text-[var(--ink)]">
            <CommandToRun command={PREPARE_DICTATION} />
          </div>
        )}
      </div>
      <ToneBadge tone={here ? 'ok' : 'neutral'} className="shrink-0">{here ? 'Ready' : available ? 'Not here' : 'Not set up'}</ToneBadge>
    </section>
  );
}
